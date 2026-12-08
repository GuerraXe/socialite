/**
 * An in-memory stand-in for the Stage 10 database functions (blocking,
 * reporting, privacy, appeals, moderation), sharing the fake server with the
 * account, social and inbox fakes. It applies the same permission rules as
 * the real functions, so UI tests can show that a member who reaches a
 * moderator screen still gets refused. The real rules are proven against the
 * real migration in src/test/db/moderation.db.test.ts.
 */
import { AccountError, type StaffRole } from '../lib/account/api';
import type {
  AppealStatus,
  BlockedMember,
  ModAction,
  ModActionKind,
  ModAppeal,
  ModMember,
  ModPerson,
  ModReport,
  MyReport,
  ReportStatus,
  SafetyApi,
  Standing,
} from '../lib/safety/api';
import type { Cursor, Page } from '../lib/social/api';
import { REPORT_REASONS } from '../../supabase/functions/_shared/rules.ts';
import type { FakeAction, FakeApi, FakeBackend, FakeReport } from './fakeAccountApi';
import { fakeInbox } from './fakeInboxApi';

const PAGE = 20;
const DAY = 24 * 60 * 60 * 1000;

export interface FakeSafetyApi extends SafetyApi {
  calls: string[];
  failAll: boolean;
  /** Files the "browser" erased from Storage after a moderation decision. */
  erased: string[];
}

const newestFirst = <T extends { created_at: string; id: string }>(a: T, b: T) =>
  a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : a.id < b.id ? 1 : -1;
const olderThan = (cursor: Cursor | null, r: { created_at: string; id: string }) =>
  !cursor || r.created_at < String(cursor.key) || (r.created_at === cursor.key && r.id < cursor.id);
function page<T extends { created_at: string; id: string }>(rows: T[], cursor: Cursor | null): Page<T> {
  const all = rows.filter((r) => olderThan(cursor, r)).sort(newestFirst);
  const items = all.slice(0, PAGE);
  const last = items[items.length - 1];
  return { items, next: all.length > PAGE && last ? { key: last.created_at, id: last.id } : null };
}

export function createFakeSafetyApi(device: FakeApi): FakeSafetyApi {
  const backend: FakeBackend = device.backend;
  const calls: string[] = [];
  const api = { calls, failAll: false, erased: [] as string[] } as unknown as FakeSafetyApi;

  const guard = (name: string) => {
    calls.push(name);
    if (api.failAll) throw new AccountError('server_error');
  };
  const me = () => {
    const id = device.sessionUserId();
    if (!id) throw new AccountError('not_signed_in');
    if (!backend.accounts.has(id)) throw new AccountError('no_profile');
    return id;
  };
  /** private.require_staff */
  const requireStaff = (min: StaffRole) => {
    const uid = me();
    const role = backend.staff.get(uid);
    const acct = backend.accounts.get(uid)!;
    if (!role || acct.suspended || (min === 'admin' && role !== 'admin')) throw new AccountError('not_allowed');
    return { uid, role };
  };
  /** private.require_can_act_on */
  const canActOn = (role: StaffRole, uid: string, target: string | null) => {
    if (!target) return;
    const theirs = backend.staff.get(target);
    if (target === uid || (role === 'moderator' && theirs) || (role === 'admin' && theirs === 'admin')) {
      throw new AccountError('not_allowed');
    }
  };
  const cleanReason = (r: string | null, required: boolean) => {
    const v = (r ?? '').trim();
    if (!v) {
      if (required) throw new AccountError('reason_required');
      return null;
    }
    if ([...v].length > 500) throw new AccountError('reason_required');
    return v;
  };

  const modPerson = (id: string | null): ModPerson | null => {
    const a = id ? backend.accounts.get(id) : undefined;
    if (!a) return null;
    return {
      id: a.id,
      username: a.username,
      display_name: a.display_name,
      avatar_path: a.avatar_path,
      suspended: a.suspended,
      banned: a.banned,
      role: backend.staff.get(a.id) ?? null,
    };
  };
  const toAction = (a: FakeAction): ModAction => ({
    id: a.id,
    action: a.action as ModActionKind,
    actor: modPerson(a.actor_id),
    target: modPerson(a.target_user_id),
    target_username: a.target_username,
    post_id: a.post_id,
    comment_id: a.comment_id,
    report_id: a.report_id,
    appeal_id: a.appeal_id,
    reason: a.reason,
    ends_at: a.ends_at,
    details: a.details,
    created_at: a.created_at,
  });
  const toReport = (r: FakeReport): ModReport => ({
    id: r.id,
    target_type: r.target_type,
    target_id: r.target_id,
    reason: r.reason as ModReport['reason'],
    details: r.details,
    status: r.status,
    created_at: r.created_at,
    resolved_at: r.resolved_at,
    resolution_note: r.resolution_note,
    reporter: modPerson(r.reporter_id),
    owner: modPerson(r.target_owner_id),
    resolved_by: modPerson(r.resolved_by),
    snapshot: r.snapshot,
    open_on_target: backend.reports.filter(
      (o) => o.status === 'open' && o.target_type === r.target_type && o.target_id === r.target_id,
    ).length,
  });

  const log = (
    action: ModActionKind,
    target: string | null,
    reason: string | null,
    extra: Partial<FakeAction> = {},
    actor: string | null = device.sessionUserId(),
  ) => {
    const a: FakeAction = {
      id: backend.newId(),
      actor_id: actor,
      action,
      target_user_id: target,
      target_username: target ? (backend.accounts.get(target)?.username ?? null) : null,
      post_id: null,
      comment_id: null,
      report_id: null,
      appeal_id: null,
      reason,
      ends_at: null,
      details: null,
      created_at: backend.stamp(),
      ...extra,
    };
    backend.actions.push(a);
    return a;
  };
  /** private.close_reports: the given report and every other open report about the same thing. */
  const closeReports = (reportId: string | null | undefined, type: string, id: string, note: string | null) => {
    const uid = device.sessionUserId();
    for (const r of backend.reports) {
      if (r.status !== 'open') continue;
      if (r.id === reportId) Object.assign(r, { status: 'actioned', resolved_by: uid, resolved_at: backend.stamp(), resolution_note: note });
      else if (r.target_type === type && r.target_id === id)
        Object.assign(r, { status: 'closed', resolved_by: uid, resolved_at: backend.stamp(), resolution_note: note });
    }
  };
  /** private.lift_expired_suspension */
  const liftExpired = (id: string) => {
    const a = backend.accounts.get(id);
    if (!a || !a.suspended || a.banned || !a.suspension_ends_at) return;
    if (new Date(a.suspension_ends_at).getTime() > backend.now()) return;
    Object.assign(a, { suspended: false, suspension_ends_at: null, suspension_reason: null });
    log('suspension_expired', id, null, {}, null);
  };
  const appealable = (a: FakeAction) => {
    if (backend.appeals.some((x) => x.action_id === a.id)) return false;
    const target = a.target_user_id ? backend.accounts.get(a.target_user_id) : undefined;
    switch (a.action) {
      case 'suspend':
        return !!target && target.suspended && !target.banned;
      case 'ban':
        return !!target && target.banned;
      case 'remove_post':
        return !!backend.posts.find((p) => p.id === a.post_id)?.removed_at;
      case 'remove_comment':
        return !!backend.comments.find((c) => c.id === a.comment_id)?.removed_at;
      default:
        return false;
    }
  };
  const findByUsername = (username: string) => {
    const n = username.trim().replace(/^@/, '').toLowerCase();
    return [...backend.accounts.values()].find((a) => a.username === n);
  };

  Object.assign(api, {
    async block(userId: string) {
      guard('block');
      const uid = me();
      if (userId === uid) throw new AccountError('not_allowed');
      if (!backend.accounts.has(userId)) throw new AccountError('user_not_found');
      if (backend.blocks.some((b) => b.blocker === uid && b.blocked === userId)) return;
      backend.blocks.push({ blocker: uid, blocked: userId, at: backend.stamp() });
      backend.follows = backend.follows.filter(
        (f) => !((f.follower === uid && f.followee === userId) || (f.follower === userId && f.followee === uid)),
      );
      backend.followRequests = backend.followRequests.filter(
        (r) => !((r.requester === uid && r.target === userId) || (r.requester === userId && r.target === uid)),
      );
      const store = fakeInbox(backend);
      store.notifications = store.notifications.filter(
        (n) => !((n.recipient_id === uid && n.actor_id === userId) || (n.recipient_id === userId && n.actor_id === uid)),
      );
    },
    async unblock(userId: string) {
      guard('unblock');
      const uid = me();
      backend.blocks = backend.blocks.filter((b) => !(b.blocker === uid && b.blocked === userId));
    },
    async blocks(): Promise<BlockedMember[]> {
      guard('blocks');
      const uid = me();
      return backend.blocks
        .filter((b) => b.blocker === uid)
        .sort((a, b) => (a.at < b.at ? 1 : -1))
        .map((b) => {
          const a = backend.accounts.get(b.blocked)!;
          return { id: a.id, username: a.username, display_name: a.display_name, avatar_path: a.avatar_path, blocked_at: b.at };
        });
    },
    async blockedProfile(username: string) {
      guard('blockedProfile');
      const uid = device.sessionUserId();
      const a = findByUsername(username);
      const b = a && backend.blocks.find((x) => x.blocker === uid && x.blocked === a.id);
      return a && b
        ? { id: a.id, username: a.username, display_name: a.display_name, avatar_path: a.avatar_path, blocked_at: b.at }
        : null;
    },
    async report(target: FakeReport['target_type'], id: string, reason: string, details: string | null) {
      guard('report');
      const uid = me();
      if (!REPORT_REASONS.some((r) => r.value === reason) || (details && [...details].length > 1000)) {
        throw new AccountError('invalid_report');
      }
      let owner: string;
      let snapshot: Record<string, unknown>;
      if (target === 'post') {
        const p = backend.posts.find((x) => x.id === id && !x.deleted);
        if (!p || backend.accounts.get(p.author_id)?.suspended) throw new AccountError('post_not_found');
        owner = p.author_id;
        snapshot = { body: p.body, author_username: backend.accounts.get(owner)!.username, created_at: p.created_at, media: [] };
      } else if (target === 'comment') {
        const c = backend.comments.find((x) => x.id === id && !x.deleted);
        if (!c || backend.accounts.get(c.author_id)?.suspended) throw new AccountError('comment_not_found');
        owner = c.author_id;
        snapshot = { body: c.body, author_username: backend.accounts.get(owner)!.username, created_at: c.created_at, post_id: c.post_id };
      } else {
        const a = backend.accounts.get(id);
        if (!a || a.suspended) throw new AccountError('user_not_found');
        owner = a.id;
        snapshot = { username: a.username, display_name: a.display_name, bio: a.bio };
      }
      if (owner === uid) throw new AccountError('not_allowed');
      const open = backend.reports.find(
        (r) => r.reporter_id === uid && r.target_type === target && r.target_id === id && r.status === 'open',
      );
      if (open) return { id: open.id, already_reported: true };
      const r: FakeReport = {
        id: backend.newId(),
        reporter_id: uid,
        target_type: target,
        target_id: id,
        target_owner_id: owner,
        reason,
        details: details?.trim() || null,
        snapshot,
        status: 'open',
        created_at: backend.stamp(),
        resolved_by: null,
        resolved_at: null,
        resolution_note: null,
      };
      backend.reports.push(r);
      return { id: r.id, already_reported: false };
    },
    async myReports(cursor: Cursor | null): Promise<Page<MyReport>> {
      guard('myReports');
      const uid = me();
      return page(
        backend.reports
          .filter((r) => r.reporter_id === uid)
          .map((r) => ({
            id: r.id,
            created_at: r.created_at,
            target_type: r.target_type,
            reason: r.reason as MyReport['reason'],
            status: r.status,
            resolved_at: r.resolved_at,
            summary: !r.snapshot
              ? null
              : r.target_type === 'profile'
                ? `@${String(r.snapshot.username)}`
                : `@${String(r.snapshot.author_username ?? '?')}: ${String(r.snapshot.body ?? '').slice(0, 120)}`,
          })),
        cursor,
      );
    },
    async updatePrivacy(userId: string, changes: Record<string, unknown>) {
      guard('updatePrivacy');
      const uid = me();
      if (uid !== userId) throw new AccountError('server_error', 'Your settings could not be saved.');
      const acct = backend.accounts.get(uid)!;
      const wasPrivate = acct.is_private;
      Object.assign(acct, changes);
      // Like the profiles_went_public trigger: going public accepts everyone who asked.
      if (wasPrivate && !acct.is_private) {
        const store = fakeInbox(backend);
        for (const r of backend.followRequests.filter((x) => x.target === uid)) store.acceptFollowRequest(r.requester, uid);
      }
    },
    async standing(): Promise<Standing> {
      guard('standing');
      const uid = me();
      liftExpired(uid);
      const a = backend.accounts.get(uid)!;
      const shown = new Set([
        'remove_post', 'remove_comment', 'clear_profile', 'suspend', 'ban', 'restore_post', 'restore_comment',
        'unsuspend', 'unban', 'suspension_expired', 'grant_appeal', 'deny_appeal',
      ]);
      return {
        suspended: a.suspended,
        banned: a.banned,
        suspension_ends_at: a.suspension_ends_at,
        suspension_reason: a.suspension_reason,
        actions: backend.actions
          .filter((x) => x.target_user_id === uid && shown.has(x.action))
          .sort(newestFirst)
          .map((x) => {
            const ap = backend.appeals.find((y) => y.action_id === x.id);
            return {
              id: x.id,
              action: x.action as ModActionKind,
              reason: x.reason,
              created_at: x.created_at,
              ends_at: x.ends_at,
              post_id: x.post_id,
              comment_id: x.comment_id,
              excerpt:
                backend.posts.find((p) => p.id === x.post_id)?.body.slice(0, 140) ??
                backend.comments.find((c) => c.id === x.comment_id)?.body.slice(0, 140) ??
                null,
              appealable: appealable(x),
              appeal: ap
                ? { status: ap.status, created_at: ap.created_at, decided_at: ap.decided_at, decision_note: ap.decision_note }
                : null,
            };
          }),
      };
    },
    async appeal(actionId: string, message: string) {
      guard('appeal');
      const uid = me();
      const a = backend.actions.find((x) => x.id === actionId && x.target_user_id === uid);
      if (!a) throw new AccountError('appeal_not_allowed');
      if (backend.appeals.some((x) => x.action_id === actionId)) throw new AccountError('already_appealed');
      if (!appealable(a)) throw new AccountError('appeal_not_allowed');
      const m = message.trim();
      if (!m || [...m].length > 2000) throw new AccountError('invalid_appeal');
      backend.appeals.push({
        id: backend.newId(),
        user_id: uid,
        action_id: actionId,
        message: m,
        status: 'open',
        created_at: backend.stamp(),
        decided_by: null,
        decided_at: null,
        decision_note: null,
      });
    },

    // ----- Staff -----
    async modReports(status: ReportStatus, cursor: Cursor | null) {
      guard('modReports');
      requireStaff('moderator');
      for (const id of backend.accounts.keys()) liftExpired(id);
      const p = page(backend.reports.filter((r) => r.status === status), cursor);
      return { items: p.items.map(toReport), next: p.next };
    },
    async modReport(id: string) {
      guard('modReport');
      requireStaff('moderator');
      const r = backend.reports.find((x) => x.id === id);
      if (!r) return null;
      let current: Record<string, unknown> = { exists: false };
      if (r.target_type === 'post') {
        const p = backend.posts.find((x) => x.id === r.target_id);
        if (p)
          current = {
            exists: true,
            body: p.body,
            deleted: p.deleted && !p.removed_at,
            removed: !!p.removed_at,
            removal_reason: p.removal_reason ?? null,
            post_id: p.id,
            media: p.removed_at ? [] : p.media.map((m) => ({ path: m.path, kind: m.kind, alt_text: m.alt_text })),
          };
      } else if (r.target_type === 'comment') {
        const c = backend.comments.find((x) => x.id === r.target_id);
        if (c)
          current = {
            exists: true,
            body: c.body,
            deleted: c.deleted && !c.removed_at,
            removed: !!c.removed_at,
            removal_reason: c.removal_reason ?? null,
            post_id: c.post_id,
          };
      } else {
        const a = backend.accounts.get(r.target_id);
        if (a)
          current = {
            exists: true,
            username: a.username,
            display_name: a.display_name,
            bio: a.bio,
            avatar_path: a.avatar_path,
            header_path: a.header_path,
          };
      }
      return {
        ...toReport(r),
        current,
        owner_history: backend.actions
          .filter((a) => r.target_owner_id && a.target_user_id === r.target_owner_id)
          .sort(newestFirst)
          .slice(0, 20)
          .map(toAction),
      };
    },
    async modMember(username: string): Promise<ModMember | null> {
      guard('modMember');
      requireStaff('moderator');
      const a = findByUsername(username);
      if (!a) return null;
      liftExpired(a.id);
      const counts = backend.counts(a.id);
      const action = backend.actions.filter((x) => x.target_user_id === a.id && x.action === 'suspend').sort(newestFirst)[0];
      return {
        person: modPerson(a.id)!,
        bio: a.bio,
        header_path: a.header_path,
        created_at: a.created_at,
        ...counts,
        suspended_at: a.suspended ? (action?.created_at ?? a.created_at) : null,
        suspension_ends_at: a.suspension_ends_at,
        suspension_reason: a.suspension_reason,
        banned_at: a.banned ? (action?.created_at ?? a.created_at) : null,
        new_account: new Date(a.created_at).getTime() > backend.now() - DAY,
        open_reports: backend.reports.filter((r) => r.target_owner_id === a.id && r.status === 'open').length,
        total_reports: backend.reports.filter((r) => r.target_owner_id === a.id).length,
        recent_posts: backend.posts
          .filter((p) => p.author_id === a.id)
          .sort(newestFirst)
          .slice(0, 10)
          .map((p) => ({
            id: p.id,
            body: p.body.slice(0, 280),
            created_at: p.created_at,
            is_repost: p.is_repost,
            deleted: p.deleted && !p.removed_at,
            removed: !!p.removed_at,
          })),
        history: backend.actions.filter((x) => x.target_user_id === a.id).sort(newestFirst).slice(0, 50).map(toAction),
      };
    },
    async modLog(userId: string | null, cursor: Cursor | null) {
      guard('modLog');
      requireStaff('moderator');
      const p = page(backend.actions.filter((a) => !userId || a.target_user_id === userId), cursor);
      return { items: p.items.map(toAction), next: p.next };
    },
    async modAppeals(status: AppealStatus, cursor: Cursor | null): Promise<Page<ModAppeal>> {
      guard('modAppeals');
      requireStaff('moderator');
      const p = page(backend.appeals.filter((a) => a.status === status), cursor);
      return {
        items: p.items.map((ap) => {
          const a = backend.actions.find((x) => x.id === ap.action_id)!;
          return {
            id: ap.id,
            status: ap.status,
            message: ap.message,
            created_at: ap.created_at,
            decided_at: ap.decided_at,
            decision_note: ap.decision_note,
            decided_by: modPerson(ap.decided_by),
            user: modPerson(ap.user_id),
            action: toAction(a),
            excerpt:
              backend.posts.find((x) => x.id === a.post_id)?.body.slice(0, 280) ??
              backend.comments.find((x) => x.id === a.comment_id)?.body.slice(0, 280) ??
              null,
          };
        }),
        next: p.next,
      };
    },
    async staff() {
      guard('staff');
      requireStaff('moderator');
      return [...backend.staff.entries()]
        .sort((a, b) => (a[1] === 'admin' ? 0 : 1) - (b[1] === 'admin' ? 0 : 1))
        .map(([id, role]) => ({ person: modPerson(id)!, role, added_at: backend.accounts.get(id)!.created_at }));
    },

    async removePost(postId: string, reason: string, reportId: string | null = null) {
      guard('removePost');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      const p = backend.posts.find((x) => x.id === postId);
      if (!p || p.deleted) throw new AccountError('post_not_found');
      canActOn(role, uid, p.author_id);
      Object.assign(p, { deleted: true, removed_at: backend.stamp(), removal_reason: why });
      closeReports(reportId, 'post', postId, why);
      log('remove_post', p.author_id, why, { post_id: postId, report_id: reportId });
      for (const m of p.media) {
        backend.mediaFiles.delete(m.path);
        api.erased.push(m.path);
      }
    },
    async restorePost(postId: string, reason: string) {
      guard('restorePost');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      const p = backend.posts.find((x) => x.id === postId && x.removed_at);
      if (!p) throw new AccountError('post_not_found');
      canActOn(role, uid, p.author_id);
      Object.assign(p, { deleted: false, removed_at: null, removal_reason: null, media: [] });
      log('restore_post', p.author_id, why, { post_id: postId });
    },
    async removeComment(commentId: string, reason: string, reportId: string | null = null) {
      guard('removeComment');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      const c = backend.comments.find((x) => x.id === commentId);
      if (!c || c.deleted) throw new AccountError('comment_not_found');
      canActOn(role, uid, c.author_id);
      Object.assign(c, { deleted: true, removed_at: backend.stamp(), removal_reason: why });
      closeReports(reportId, 'comment', commentId, why);
      log('remove_comment', c.author_id, why, { comment_id: commentId, report_id: reportId });
    },
    async restoreComment(commentId: string, reason: string) {
      guard('restoreComment');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      const c = backend.comments.find((x) => x.id === commentId && x.removed_at);
      if (!c) throw new AccountError('comment_not_found');
      canActOn(role, uid, c.author_id);
      Object.assign(c, { deleted: false, removed_at: null, removal_reason: null });
      log('restore_comment', c.author_id, why, { comment_id: commentId });
    },
    async clearProfile(userId: string, fields: string[], reason: string, reportId: string | null = null) {
      guard('clearProfile');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      if (!fields.length) throw new AccountError('bad_request');
      const a = backend.accounts.get(userId);
      if (!a) throw new AccountError('user_not_found');
      canActOn(role, uid, userId);
      if (fields.includes('display_name')) a.display_name = null;
      if (fields.includes('bio')) a.bio = null;
      if (fields.includes('avatar') && a.avatar_path) {
        api.erased.push(a.avatar_path);
        backend.avatarFiles.delete(a.avatar_path);
        a.avatar_path = null;
      }
      if (fields.includes('header') && a.header_path) {
        api.erased.push(a.header_path);
        backend.headerFiles.delete(a.header_path);
        a.header_path = null;
      }
      closeReports(reportId, 'profile', userId, why);
      log('clear_profile', userId, why, { report_id: reportId, details: { fields: [...fields].sort() } });
    },
    async suspend(userId: string, days: number, reason: string, reportId: string | null = null) {
      guard('suspend');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new AccountError('invalid_duration');
      const a = backend.accounts.get(userId);
      if (!a) throw new AccountError('user_not_found');
      canActOn(role, uid, userId);
      if (a.banned) throw new AccountError('is_banned');
      const ends = new Date(backend.now() + days * DAY).toISOString();
      Object.assign(a, { suspended: true, suspension_ends_at: ends, suspension_reason: why });
      closeReports(reportId, 'profile', userId, why);
      log('suspend', userId, why, { ends_at: ends, report_id: reportId });
    },
    async unsuspend(userId: string, reason: string) {
      guard('unsuspend');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(reason, true);
      const a = backend.accounts.get(userId);
      if (!a) throw new AccountError('user_not_found');
      canActOn(role, uid, userId);
      if (a.banned) throw new AccountError('is_banned');
      if (!a.suspended) return;
      Object.assign(a, { suspended: false, suspension_ends_at: null, suspension_reason: null });
      log('unsuspend', userId, why);
    },
    async ban(userId: string, reason: string, reportId: string | null = null) {
      guard('ban');
      const { uid, role } = requireStaff('admin');
      const why = cleanReason(reason, true);
      const a = backend.accounts.get(userId);
      if (!a) throw new AccountError('user_not_found');
      canActOn(role, uid, userId);
      Object.assign(a, { suspended: true, banned: true, suspension_ends_at: null, suspension_reason: why, staff_role: null });
      backend.staff.delete(userId);
      closeReports(reportId, 'profile', userId, why);
      log('ban', userId, why, { report_id: reportId });
    },
    async unban(userId: string, reason: string) {
      guard('unban');
      const { uid, role } = requireStaff('admin');
      const why = cleanReason(reason, true);
      const a = backend.accounts.get(userId);
      if (!a) throw new AccountError('user_not_found');
      canActOn(role, uid, userId);
      if (!a.banned) return;
      Object.assign(a, { suspended: false, banned: false, suspension_ends_at: null, suspension_reason: null });
      log('unban', userId, why);
    },
    async resolveReport(reportId: string, status: 'dismissed' | 'actioned', note: string | null) {
      guard('resolveReport');
      const { uid } = requireStaff('moderator');
      const why = cleanReason(note, false);
      const r = backend.reports.find((x) => x.id === reportId && x.status === 'open');
      if (!r) throw new AccountError('report_not_found');
      if (r.target_owner_id === uid) throw new AccountError('not_allowed');
      Object.assign(r, { status, resolved_by: uid, resolved_at: backend.stamp(), resolution_note: why });
      log(status === 'dismissed' ? 'dismiss_report' : 'resolve_report', r.target_owner_id, why, { report_id: reportId });
    },
    async decideAppeal(appealId: string, grant: boolean, note: string) {
      guard('decideAppeal');
      const { uid, role } = requireStaff('moderator');
      const why = cleanReason(note, true);
      const ap = backend.appeals.find((x) => x.id === appealId && x.status === 'open');
      if (!ap) throw new AccountError('appeal_not_found');
      const a = backend.actions.find((x) => x.id === ap.action_id)!;
      canActOn(role, uid, ap.user_id);
      if (a.action === 'ban' && role !== 'admin') throw new AccountError('not_allowed');
      if (grant) {
        const acct = backend.accounts.get(ap.user_id);
        if ((a.action === 'suspend' || a.action === 'ban') && acct && (a.action === 'ban' || !acct.banned)) {
          Object.assign(acct, { suspended: false, banned: false, suspension_ends_at: null, suspension_reason: null });
        } else if (a.action === 'remove_post') {
          const p = backend.posts.find((x) => x.id === a.post_id && x.removed_at);
          if (p) Object.assign(p, { deleted: false, removed_at: null, removal_reason: null, media: [] });
        } else if (a.action === 'remove_comment') {
          const c = backend.comments.find((x) => x.id === a.comment_id && x.removed_at);
          if (c) Object.assign(c, { deleted: false, removed_at: null, removal_reason: null });
        }
      }
      Object.assign(ap, { status: grant ? 'granted' : 'denied', decided_by: uid, decided_at: backend.stamp(), decision_note: why });
      log(grant ? 'grant_appeal' : 'deny_appeal', ap.user_id, why, { post_id: a.post_id, comment_id: a.comment_id, appeal_id: ap.id });
    },
    async setStaffRole(username: string, role: StaffRole | null) {
      guard('setStaffRole');
      const { uid } = requireStaff('admin');
      const a = findByUsername(username);
      if (!a || a.suspended) throw new AccountError('user_not_found');
      if (a.id === uid) throw new AccountError('not_allowed');
      const current = backend.staff.get(a.id) ?? null;
      if (current === 'admin') throw new AccountError('not_allowed');
      if (current === role) return;
      if (role) backend.staff.set(a.id, role);
      else backend.staff.delete(a.id);
      a.staff_role = role;
      log(role ? 'add_staff' : 'remove_staff', a.id, null, { details: { role: role ?? current } });
    },
  });
  return api;
}
