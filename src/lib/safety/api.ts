/**
 * Blocking, reporting, privacy settings, appeals and the moderation tools,
 * behind one interface. The real implementation calls the database functions
 * in supabase/migrations/20261210120000_moderation_privacy.sql; tests use an
 * in-memory fake (src/test/fakeSafetyApi.ts).
 *
 * Every rule lives in the database. Hiding a button here is only a courtesy:
 * a member who calls a moderator function directly gets 'not_allowed' from
 * the server, and the database tests prove it (src/test/db/moderation.db.test.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { AccountError, type MessagePolicy, type StaffRole } from '../account/api';
import { toPage, type Cursor, type Page } from '../social/api';
import type { ReportReason } from '../../../supabase/functions/_shared/rules.ts';

export const SAFETY_PAGE = 20;

export type ReportTarget = 'post' | 'comment' | 'profile';
export type ReportStatus = 'open' | 'actioned' | 'dismissed' | 'closed';
export type AppealStatus = 'open' | 'granted' | 'denied';
export type ProfileField = 'display_name' | 'bio' | 'avatar' | 'header';

export type ModActionKind =
  | 'remove_post'
  | 'restore_post'
  | 'remove_comment'
  | 'restore_comment'
  | 'clear_profile'
  | 'suspend'
  | 'unsuspend'
  | 'suspension_expired'
  | 'ban'
  | 'unban'
  | 'dismiss_report'
  | 'resolve_report'
  | 'grant_appeal'
  | 'deny_appeal'
  | 'add_staff'
  | 'remove_staff';

export interface BlockedMember {
  id: string;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
  blocked_at: string;
}

export interface PrivacySettings {
  /** Signed-out visitors can see your profile and posts. */
  visible_to_guests: boolean;
  /** Anyone can see who you follow and who follows you. */
  show_follow_lists: boolean;
  /** Who can start a new chat with you or add you to a group. */
  message_policy: MessagePolicy;
  /** Private account: people must ask to follow you, and only followers see your posts. */
  is_private: boolean;
  /** Show "Seen" on messages (yours to others, and theirs to you). */
  read_receipts: boolean;
}

/** One of your own reports, and what happened to it (never who decided). */
export interface MyReport {
  id: string;
  created_at: string;
  target_type: ReportTarget;
  reason: ReportReason;
  status: ReportStatus;
  resolved_at: string | null;
  /** "@alice: the first words…", or null if the content's author deleted their account. */
  summary: string | null;
}

/** A decision about you, as you see it on your Account standing page. */
export interface StandingAction {
  id: string;
  action: ModActionKind;
  reason: string | null;
  created_at: string;
  ends_at: string | null;
  post_id: string | null;
  comment_id: string | null;
  /** The first words of the removed post or comment. */
  excerpt: string | null;
  appealable: boolean;
  appeal: { status: AppealStatus; created_at: string; decided_at: string | null; decision_note: string | null } | null;
}

export interface Standing {
  suspended: boolean;
  banned: boolean;
  suspension_ends_at: string | null;
  suspension_reason: string | null;
  actions: StandingAction[];
}

/** A member as the moderation tools show them. username is null once the account is deleted. */
export interface ModPerson {
  id: string;
  username: string | null;
  display_name: string | null;
  avatar_path: string | null;
  suspended: boolean;
  banned: boolean;
  role: StaffRole | null;
}

export interface ModAction {
  id: string;
  action: ModActionKind;
  /** null when done automatically (a suspension running out) or the moderator's account is gone. */
  actor: ModPerson | null;
  target: ModPerson | null;
  /** Kept so the history still reads correctly after the account is deleted. */
  target_username: string | null;
  post_id: string | null;
  comment_id: string | null;
  report_id: string | null;
  appeal_id: string | null;
  reason: string | null;
  ends_at: string | null;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface ModReport {
  id: string;
  target_type: ReportTarget;
  target_id: string;
  reason: ReportReason;
  details: string | null;
  status: ReportStatus;
  created_at: string;
  resolved_at: string | null;
  resolution_note: string | null;
  reporter: ModPerson | null;
  /** Who wrote the reported content (or the reported profile). */
  owner: ModPerson | null;
  resolved_by: ModPerson | null;
  /** A copy of the content when it was reported (null after its author deleted their account). */
  snapshot: Record<string, unknown> | null;
  /** How many open reports there are about the same thing. */
  open_on_target: number;
}

/** The reported content as it is now. */
export interface CurrentContent {
  exists: boolean;
  body?: string;
  deleted?: boolean;
  removed?: boolean;
  removal_reason?: string | null;
  post_id?: string;
  media?: { path: string; kind: 'image' | 'video'; alt_text: string | null }[];
  username?: string;
  display_name?: string | null;
  bio?: string | null;
  avatar_path?: string | null;
  header_path?: string | null;
}

export interface ModReportDetail extends ModReport {
  current: CurrentContent;
  /** The 20 latest decisions about the content's author. */
  owner_history: ModAction[];
}

export interface ModMemberPost {
  id: string;
  body: string;
  created_at: string;
  is_repost: boolean;
  deleted: boolean;
  removed: boolean;
}

export interface ModMember {
  person: ModPerson;
  bio: string | null;
  header_path: string | null;
  created_at: string;
  post_count: number;
  follower_count: number;
  following_count: number;
  suspended_at: string | null;
  suspension_ends_at: string | null;
  suspension_reason: string | null;
  banned_at: string | null;
  new_account: boolean;
  open_reports: number;
  total_reports: number;
  recent_posts: ModMemberPost[];
  history: ModAction[];
}

export interface ModAppeal {
  id: string;
  status: AppealStatus;
  message: string;
  created_at: string;
  decided_at: string | null;
  decision_note: string | null;
  decided_by: ModPerson | null;
  user: ModPerson | null;
  action: ModAction;
  excerpt: string | null;
}

export interface StaffMember {
  person: ModPerson;
  role: StaffRole;
  added_at: string;
}

export interface SafetyApi {
  // ----- Every member -----
  /** Blocks someone: neither of you can see, follow, comment on, or message the other. */
  block(userId: string): Promise<void>;
  unblock(userId: string): Promise<void>;
  /** The people you've blocked, newest first. */
  blocks(): Promise<BlockedMember[]>;
  /** If you've blocked this username, who it is (so their profile can offer "Unblock"); otherwise null. */
  blockedProfile(username: string): Promise<BlockedMember | null>;
  /** Reports a post, comment or profile. Reporting the same thing twice just keeps the first report. */
  report(target: ReportTarget, id: string, reason: ReportReason, details: string | null): Promise<{ id: string; already_reported: boolean }>;
  myReports(cursor: Cursor | null): Promise<Page<MyReport>>;
  /** Saves your privacy settings (only the ones given change). */
  updatePrivacy(userId: string, changes: Partial<PrivacySettings>): Promise<void>;
  standing(): Promise<Standing>;
  appeal(actionId: string, message: string): Promise<void>;

  // ----- Moderators and admins (the database refuses everyone else) -----
  modReports(status: ReportStatus, cursor: Cursor | null): Promise<Page<ModReport>>;
  modReport(id: string): Promise<ModReportDetail | null>;
  modMember(username: string): Promise<ModMember | null>;
  modLog(userId: string | null, cursor: Cursor | null): Promise<Page<ModAction>>;
  modAppeals(status: AppealStatus, cursor: Cursor | null): Promise<Page<ModAppeal>>;
  staff(): Promise<StaffMember[]>;
  /** Removes a post and erases its photos/video for good. */
  removePost(postId: string, reason: string, reportId?: string | null): Promise<void>;
  /** Puts a removed post's words back (its photos/video are gone). */
  restorePost(postId: string, reason: string): Promise<void>;
  removeComment(commentId: string, reason: string, reportId?: string | null): Promise<void>;
  restoreComment(commentId: string, reason: string): Promise<void>;
  /** Clears parts of a profile; cleared pictures are erased. */
  clearProfile(userId: string, fields: ProfileField[], reason: string, reportId?: string | null): Promise<void>;
  suspend(userId: string, days: number, reason: string, reportId?: string | null): Promise<void>;
  unsuspend(userId: string, reason: string): Promise<void>;
  /** Admins only. */
  ban(userId: string, reason: string, reportId?: string | null): Promise<void>;
  /** Admins only. */
  unban(userId: string, reason: string): Promise<void>;
  /** Closes a report without (or after) acting on it. */
  resolveReport(reportId: string, status: 'dismissed' | 'actioned', note: string | null): Promise<void>;
  /** Granting reverses the decision. Ban appeals need an admin. */
  decideAppeal(appealId: string, grant: boolean, note: string): Promise<void>;
  /** Admins only: makes someone a moderator or admin, or (null) takes a moderator off the team. */
  setStaffRole(username: string, role: StaffRole | null): Promise<void>;
}

type Json = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Json) : null);

export function modPersonFrom(v: unknown): ModPerson | null {
  const j = obj(v);
  if (!j) return null;
  return {
    id: String(j.id ?? ''),
    username: str(j.username),
    display_name: str(j.display_name),
    avatar_path: str(j.avatar_path),
    suspended: j.suspended === true,
    banned: j.banned === true,
    role: j.role === 'admin' || j.role === 'moderator' ? j.role : null,
  };
}

export function modActionFrom(j: Json): ModAction {
  return {
    id: String(j.id),
    action: String(j.action) as ModActionKind,
    actor: modPersonFrom(j.actor),
    target: modPersonFrom(j.target),
    target_username: str(j.target_username),
    post_id: str(j.post_id),
    comment_id: str(j.comment_id),
    report_id: str(j.report_id),
    appeal_id: str(j.appeal_id),
    reason: str(j.reason),
    ends_at: str(j.ends_at),
    details: obj(j.details),
    created_at: String(j.created_at),
  };
}

export function modReportFrom(j: Json): ModReport {
  return {
    id: String(j.id),
    target_type: String(j.target_type) as ReportTarget,
    target_id: String(j.target_id),
    reason: String(j.reason) as ReportReason,
    details: str(j.details),
    status: String(j.status) as ReportStatus,
    created_at: String(j.created_at),
    resolved_at: str(j.resolved_at),
    resolution_note: str(j.resolution_note),
    reporter: modPersonFrom(j.reporter),
    owner: modPersonFrom(j.owner),
    resolved_by: modPersonFrom(j.resolved_by),
    snapshot: obj(j.snapshot),
    open_on_target: num(j.open_on_target),
  };
}

export function modAppealFrom(j: Json): ModAppeal {
  return {
    id: String(j.id),
    status: String(j.status) as AppealStatus,
    message: String(j.message ?? ''),
    created_at: String(j.created_at),
    decided_at: str(j.decided_at),
    decision_note: str(j.decision_note),
    decided_by: modPersonFrom(j.decided_by),
    user: modPersonFrom(j.user),
    action: modActionFrom((j.action ?? {}) as Json),
    excerpt: str(j.excerpt),
  };
}

export function standingFrom(j: Json): Standing {
  return {
    suspended: j.suspended === true,
    banned: j.banned === true,
    suspension_ends_at: str(j.suspension_ends_at),
    suspension_reason: str(j.suspension_reason),
    actions: ((j.actions ?? []) as Json[]).map((a) => {
      const ap = obj(a.appeal);
      return {
        id: String(a.id),
        action: String(a.action) as ModActionKind,
        reason: str(a.reason),
        created_at: String(a.created_at),
        ends_at: str(a.ends_at),
        post_id: str(a.post_id),
        comment_id: str(a.comment_id),
        excerpt: str(a.excerpt),
        appealable: a.appealable === true,
        appeal: ap
          ? {
              status: String(ap.status) as AppealStatus,
              created_at: String(ap.created_at),
              decided_at: str(ap.decided_at),
              decision_note: str(ap.decision_note),
            }
          : null,
      };
    }),
  };
}

export function modMemberFrom(j: Json): ModMember {
  return {
    person: modPersonFrom(j.person)!,
    bio: str(j.bio),
    header_path: str(j.header_path),
    created_at: String(j.created_at),
    post_count: num(j.post_count),
    follower_count: num(j.follower_count),
    following_count: num(j.following_count),
    suspended_at: str(j.suspended_at),
    suspension_ends_at: str(j.suspension_ends_at),
    suspension_reason: str(j.suspension_reason),
    banned_at: str(j.banned_at),
    new_account: j.new_account === true,
    open_reports: num(j.open_reports),
    total_reports: num(j.total_reports),
    recent_posts: ((j.recent_posts ?? []) as Json[]).map((p) => ({
      id: String(p.id),
      body: String(p.body ?? ''),
      created_at: String(p.created_at),
      is_repost: p.is_repost === true,
      deleted: p.deleted === true,
      removed: p.removed === true,
    })),
    history: ((j.history ?? []) as Json[]).map(modActionFrom),
  };
}

type DbError = { code?: string; message: string } | null;

const CODES = [
  'rate_limited',
  'not_signed_in',
  'no_profile',
  'invalid_report',
  'report_not_found',
  'reason_required',
  'invalid_duration',
  'is_banned',
  'already_appealed',
  'appeal_not_allowed',
  'invalid_appeal',
  'appeal_not_found',
  'post_not_found',
  'comment_not_found',
  'user_not_found',
  'bad_request',
  'not_allowed',
] as const;

/** Turns a Postgres/PostgREST error into a plain-words AccountError. */
export function safetyFailure(error: NonNullable<DbError>): AccountError {
  const msg = error.message ?? '';
  for (const code of CODES) if (msg.includes(code)) return new AccountError(code);
  // 42501: permission denied (signed out, or a function this role can't call).
  if (error.code === '42501') return new AccountError('not_allowed');
  return new AccountError('server_error');
}

const timeCursor = (r: { created_at: string; id: string }): Cursor => ({ key: r.created_at, id: r.id });

export function createSupabaseSafetyApi(client: SupabaseClient): SafetyApi {
  async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw safetyFailure(error);
    return data as T;
  }
  const before = (cursor: Cursor | null) => ({
    p_before_time: cursor ? String(cursor.key) : null,
    p_before_id: cursor?.id ?? null,
    p_limit: SAFETY_PAGE + 1,
  });
  /** Pages of rows shaped (id, created_at, <json column>). */
  async function paged<T>(fn: string, args: Record<string, unknown>, column: string, parse: (j: Json) => T): Promise<Page<T>> {
    const rows = (await rpc<Json[] | null>(fn, args)) ?? [];
    const page = toPage(rows as { id: string; created_at: string }[], timeCursor, SAFETY_PAGE);
    return { items: page.items.map((r) => parse((r as Json)[column] as Json)), next: page.next };
  }
  /** Erases files the database said were moderated. Best effort: Storage rules allow only those. */
  async function erase(bucket: string, paths: unknown) {
    const list = Array.isArray(paths) ? paths.map(String) : [];
    if (!list.length) return;
    await client.storage
      .from(bucket)
      .remove(list)
      .catch(() => undefined);
  }

  return {
    async block(userId) {
      await rpc('block_user', { p_user_id: userId });
    },
    async unblock(userId) {
      await rpc('unblock_user', { p_user_id: userId });
    },
    async blocks() {
      return ((await rpc<BlockedMember[] | null>('my_blocks')) ?? []).map((b) => ({ ...b }));
    },
    async blockedProfile(username) {
      const j = await rpc<Json | null>('blocked_profile', { p_username: username });
      return j ? (j as unknown as BlockedMember) : null;
    },
    async report(target, id, reason, details) {
      const j = await rpc<Json>('report_content', {
        p_target_type: target,
        p_target_id: id,
        p_reason: reason,
        p_details: details,
      });
      return { id: String(j.id), already_reported: j.already_reported === true };
    },
    async myReports(cursor) {
      const rows = (await rpc<MyReport[] | null>('my_reports', before(cursor))) ?? [];
      return toPage(rows, timeCursor, SAFETY_PAGE);
    },
    async updatePrivacy(userId, changes) {
      const { data, error } = await client.from('profiles').update(changes).eq('id', userId).select('id');
      if (error) throw safetyFailure(error);
      if (!data?.length) throw new AccountError('server_error', 'Your settings could not be saved.');
    },
    async standing() {
      return standingFrom((await rpc<Json | null>('my_standing')) ?? {});
    },
    async appeal(actionId, message) {
      await rpc('submit_appeal', { p_action_id: actionId, p_message: message });
    },

    modReports: (status, cursor) => paged('mod_reports', { p_status: status, ...before(cursor) }, 'report', modReportFrom),
    async modReport(id) {
      const j = await rpc<Json | null>('mod_report', { p_report_id: id });
      if (!j) return null;
      return {
        ...modReportFrom(j),
        current: (obj(j.current) ?? { exists: false }) as unknown as CurrentContent,
        owner_history: ((j.owner_history ?? []) as Json[]).map(modActionFrom),
      };
    },
    async modMember(username) {
      const j = await rpc<Json | null>('mod_member', { p_username: username });
      return j ? modMemberFrom(j) : null;
    },
    modLog: (userId, cursor) => paged('mod_log', { p_user_id: userId, ...before(cursor) }, 'entry', modActionFrom),
    modAppeals: (status, cursor) => paged('mod_appeals', { p_status: status, ...before(cursor) }, 'appeal', modAppealFrom),
    async staff() {
      const rows = (await rpc<Json[] | null>('mod_staff')) ?? [];
      return rows.map((r) => ({
        person: modPersonFrom(r.person)!,
        role: r.role === 'admin' ? 'admin' : 'moderator',
        added_at: String(r.added_at),
      }));
    },

    async removePost(postId, reason, reportId = null) {
      const paths = await rpc<string[] | null>('mod_remove_post', { p_post_id: postId, p_reason: reason, p_report_id: reportId });
      await erase('post-media', paths);
    },
    async restorePost(postId, reason) {
      await rpc('mod_restore_post', { p_post_id: postId, p_reason: reason });
    },
    async removeComment(commentId, reason, reportId = null) {
      await rpc('mod_remove_comment', { p_comment_id: commentId, p_reason: reason, p_report_id: reportId });
    },
    async restoreComment(commentId, reason) {
      await rpc('mod_restore_comment', { p_comment_id: commentId, p_reason: reason });
    },
    async clearProfile(userId, fields, reason, reportId = null) {
      const j = await rpc<Json | null>('mod_clear_profile', {
        p_user_id: userId,
        p_fields: fields,
        p_reason: reason,
        p_report_id: reportId,
      });
      await erase('avatars', j?.avatars);
      await erase('headers', j?.headers);
    },
    async suspend(userId, days, reason, reportId = null) {
      await rpc('mod_suspend', { p_user_id: userId, p_days: days, p_reason: reason, p_report_id: reportId });
    },
    async unsuspend(userId, reason) {
      await rpc('mod_unsuspend', { p_user_id: userId, p_reason: reason });
    },
    async ban(userId, reason, reportId = null) {
      await rpc('mod_ban', { p_user_id: userId, p_reason: reason, p_report_id: reportId });
    },
    async unban(userId, reason) {
      await rpc('mod_unban', { p_user_id: userId, p_reason: reason });
    },
    async resolveReport(reportId, status, note) {
      await rpc('mod_resolve_report', { p_report_id: reportId, p_status: status, p_note: note });
    },
    async decideAppeal(appealId, grant, note) {
      await rpc('mod_decide_appeal', { p_appeal_id: appealId, p_grant: grant, p_note: note });
    },
    async setStaffRole(username, role) {
      await rpc('admin_set_staff_role', { p_username: username, p_role: role });
    },
  };
}
