/**
 * An in-memory stand-in for Supabase, for testing the website's account flows.
 * One FakeBackend is "the server"; each createFakeApi() is one device/browser
 * with its own saved session. The real database rules are tested separately
 * against the real migration (src/test/db).
 */
import { normalizeUsername, usernameFormatError, type UsernameStatus } from '../../supabase/functions/_shared/rules.ts';
import { AccountError, type Account, type AccountApi, type PublicProfile, type StaffRole } from '../lib/account/api';
import { parseRecoveryInput } from '../lib/identity/recovery';

export interface FakeMedia {
  id: string;
  path: string;
  kind: 'image' | 'video';
  mime_type: string;
  width: number;
  height: number;
  duration_ms: number | null;
  alt_text: string | null;
}

export interface FakePost {
  id: string;
  author_id: string;
  body: string;
  created_at: string;
  deleted: boolean;
  edited_at: string | null;
  repost_of_id: string | null;
  is_repost: boolean;
  media: FakeMedia[];
  /** Set when a moderator removed it (deleted is then true as well). */
  removed_at?: string | null;
  removal_reason?: string | null;
}

export interface FakeComment {
  id: string;
  post_id: string;
  parent_id: string | null;
  author_id: string;
  body: string;
  created_at: string;
  edited_at: string | null;
  deleted: boolean;
  removed_at?: string | null;
  removal_reason?: string | null;
}

/** Stage 10: a report, a moderation decision and an appeal, as the database keeps them. */
export interface FakeReport {
  id: string;
  reporter_id: string | null;
  target_type: 'post' | 'comment' | 'profile';
  target_id: string;
  target_owner_id: string | null;
  reason: string;
  details: string | null;
  snapshot: Record<string, unknown> | null;
  status: 'open' | 'actioned' | 'dismissed' | 'closed';
  created_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
}

export interface FakeAction {
  id: string;
  actor_id: string | null;
  action: string;
  target_user_id: string | null;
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

export interface FakeAppeal {
  id: string;
  user_id: string;
  action_id: string;
  message: string;
  status: 'open' | 'granted' | 'denied';
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
}

/** Defaults for the Stage 10 account fields. */
export const ACCOUNT_DEFAULTS = {
  suspension_ends_at: null,
  suspension_reason: null,
  banned: false,
  visible_to_guests: true,
  show_follow_lists: true,
  message_policy: 'everyone',
  is_private: false,
  read_receipts: true,
  staff_role: null,
} satisfies Partial<Account>;

const RESERVED = new Set(['admin', 'support', 'socialite']);
const DAY = 24 * 60 * 60 * 1000;

export class FakeBackend {
  /** Auth users, keyed by recovery phrase (the real server only knows the derived public address). */
  users = new Map<string, { id: string; createdAt: string }>();
  accounts = new Map<string, Account>();
  holds = new Map<string, { userId: string | null; until: number }>();
  avatarFiles = new Set<string>();
  headerFiles = new Set<string>();
  posts: FakePost[] = [];
  follows: { follower: string; followee: string; at: string }[] = [];
  /** Requests to follow private accounts, waiting for an answer. */
  followRequests: { requester: string; target: string; at: string }[] = [];
  likes: { user: string; post: string }[] = [];
  commentLikes: { user: string; comment: string }[] = [];
  comments: FakeComment[] = [];
  /** Files in the post-media bucket: path → content type. */
  mediaFiles = new Map<string, string>();
  blocks: { blocker: string; blocked: string; at: string }[] = [];
  reports: FakeReport[] = [];
  actions: FakeAction[] = [];
  appeals: FakeAppeal[] = [];
  /** Moderators and admins (account.staff_role mirrors this). */
  staff = new Map<string, StaffRole>();
  calls: string[] = [];
  private seq = 0;
  now = () => Date.now();

  newId() {
    return `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`;
  }

  status(name: string, callerId: string | null): UsernameStatus {
    if (usernameFormatError(name)) return 'invalid';
    if (RESERVED.has(name)) return 'reserved';
    for (const a of this.accounts.values()) if (a.username === name && a.id !== callerId) return 'taken';
    const hold = this.holds.get(name);
    if (hold && hold.until > this.now() && (hold.userId === null || hold.userId !== callerId)) return 'held';
    return 'available';
  }

  /** Adds a finished member directly (as if they signed up earlier). */
  seedMember(phrase: string, username: string, extra: Partial<Account> = {}): Account {
    const id = this.newId();
    this.users.set(phrase, { id, createdAt: new Date(this.now() - 30 * DAY).toISOString() });
    const account: Account = {
      id,
      username,
      display_name: null,
      bio: null,
      avatar_path: null,
      header_path: null,
      created_at: new Date(this.now() - 30 * DAY).toISOString(),
      username_changed_at: null,
      next_username_change_at: null,
      recovery_confirmed_at: new Date(this.now() - 30 * DAY).toISOString(),
      suspended: false,
      ...ACCOUNT_DEFAULTS,
      ...extra,
    };
    this.accounts.set(id, account);
    if (account.staff_role) this.staff.set(id, account.staff_role);
    return account;
  }

  /** True when either has blocked the other (public.blocked_with_me / private.blocked_between). */
  blockedBetween(a: string | null, b: string | null): boolean {
    if (!a || !b) return false;
    return this.blocks.some((x) => (x.blocker === a && x.blocked === b) || (x.blocker === b && x.blocked === a));
  }

  /**
   * Whether `viewer` (null = a signed-out visitor) may see this member's
   * profile and content: the profiles row rules.
   */
  canSee(viewer: string | null, memberId: string): boolean {
    const a = this.accounts.get(memberId);
    if (!a) return false;
    if (viewer === memberId) return true;
    if (a.suspended) return false;
    if (viewer === null) return a.visible_to_guests;
    return !this.blockedBetween(viewer, memberId);
  }

  /** Like public.can_see_posts_of(): yourself, a public account, or one you follow. */
  canSeePosts(viewer: string | null, authorId: string): boolean {
    if (viewer === authorId) return true;
    if (!this.accounts.get(authorId)?.is_private) return true;
    return viewer !== null && this.follows.some((f) => f.follower === viewer && f.followee === authorId);
  }

  userCount() {
    return this.users.size;
  }

  /** A strictly increasing timestamp, so items created in a test have a clear order. */
  private clock = 0;
  stamp(): string {
    this.clock = Math.max(this.clock + 1, this.now());
    return new Date(this.clock).toISOString();
  }

  /** Counts as the database triggers keep them. */
  counts(id: string) {
    return {
      post_count: this.posts.filter((p) => p.author_id === id && !p.deleted && !p.is_repost).length,
      follower_count: this.follows.filter((f) => f.followee === id).length,
      following_count: this.follows.filter((f) => f.follower === id).length,
    };
  }

  /** Adds a post directly (as if written earlier). */
  seedPost(authorId: string, body: string, at = this.stamp(), extra: Partial<FakePost> = {}): FakePost {
    const p: FakePost = {
      id: this.newId(),
      author_id: authorId,
      body,
      created_at: at,
      deleted: false,
      edited_at: null,
      repost_of_id: null,
      is_repost: false,
      media: [],
      ...extra,
    };
    this.posts.push(p);
    return p;
  }

  /** Adds a comment directly (as if written earlier). */
  seedComment(postId: string, authorId: string, body: string, parentId: string | null = null, at = this.stamp()): FakeComment {
    const c = { id: this.newId(), post_id: postId, parent_id: parentId, author_id: authorId, body, created_at: at, edited_at: null, deleted: false };
    this.comments.push(c);
    return c;
  }

  seedFollow(follower: string, followee: string, at = this.stamp()) {
    this.follows.push({ follower, followee, at });
  }
}

export interface FakeApi extends AccountApi {
  backend: FakeBackend;
  /** The user id this device is signed in as. */
  sessionUserId(): string | null;
  /** Lets a test sign this device in directly. */
  setSession(id: string | null): void;
  /** Makes the next createProfile fail with this code (e.g. a race lost to another sign-up). */
  failNextCreate(code: string): void;
}

export function createFakeApi(backend: FakeBackend = new FakeBackend(), initialSession: string | null = null): FakeApi {
  let session: string | null = initialSession;
  const listeners = new Set<(id: string | null) => void>();
  let nextCreateFailure: string | null = null;
  const setSession = (id: string | null) => {
    session = id;
    for (const l of listeners) l(id);
  };
  const me = () => {
    if (!session) throw new AccountError('not_signed_in');
    const acct = backend.accounts.get(session);
    if (!acct) throw new AccountError('no_profile');
    return acct;
  };
  const log = (name: string) => backend.calls.push(name);

  return {
    backend,
    sessionUserId: () => session,
    setSession,
    failNextCreate: (code) => {
      nextCreateFailure = code;
    },

    async currentUserId() {
      return session;
    },
    onUserChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async usernameStatus(name) {
      log('usernameStatus');
      return backend.status(normalizeUsername(name), session);
    },
    async signInWithPhrase(phrase) {
      log('signIn');
      const parsed = parseRecoveryInput(phrase);
      if (!parsed.ok) throw new AccountError('sign_in_failed', 'bad signature');
      let user = backend.users.get(parsed.phrase);
      if (!user) {
        user = { id: backend.newId(), createdAt: new Date(backend.now()).toISOString() };
        backend.users.set(parsed.phrase, user);
      }
      setSession(user.id);
      return { userId: user.id, createdAt: user.createdAt };
    },
    async createProfile(input) {
      log('createProfile');
      if (!session) throw new AccountError('not_signed_in');
      if (nextCreateFailure) {
        const code = nextCreateFailure;
        nextCreateFailure = null;
        throw new AccountError(code);
      }
      if (backend.accounts.has(session)) throw new AccountError('already_has_profile');
      const name = normalizeUsername(input.username);
      const status = backend.status(name, session);
      if (status !== 'available') throw new AccountError(`username_${status}`);
      const account: Account = {
        id: session,
        username: name,
        display_name: input.displayName,
        bio: input.bio,
        avatar_path: null,
        header_path: null,
        created_at: new Date(backend.now()).toISOString(),
        username_changed_at: null,
        next_username_change_at: null,
        recovery_confirmed_at: null,
        suspended: false,
        ...ACCOUNT_DEFAULTS,
      };
      backend.accounts.set(session, account);
      return { ...account };
    },
    async myAccount() {
      log('myAccount');
      if (!session) throw new AccountError('not_signed_in');
      const acct = backend.accounts.get(session);
      return acct ? { ...acct } : null;
    },
    async updateProfile(userId, patch) {
      log('updateProfile');
      const acct = me();
      if (acct.id !== userId) throw new AccountError('suspended', 'Your profile could not be changed.');
      Object.assign(acct, patch);
    },
    async setAvatar(userId, oldPath, picture) {
      log('setAvatar');
      const acct = me();
      if (acct.id !== userId) throw new AccountError('server_error');
      const path = picture ? `${userId}/${backend.newId().slice(-6)}.${picture.ext}` : null;
      if (path) backend.avatarFiles.add(path);
      if (oldPath) backend.avatarFiles.delete(oldPath);
      acct.avatar_path = path;
      return path;
    },
    async changeUsername(name) {
      log('changeUsername');
      const acct = me();
      const next = normalizeUsername(name);
      if (next === acct.username) return { ...acct };
      if (acct.next_username_change_at && Date.parse(acct.next_username_change_at) > backend.now()) {
        throw new AccountError('username_rate_limited');
      }
      const status = backend.status(next, acct.id);
      if (status !== 'available') throw new AccountError(`username_${status}`);
      backend.holds.set(acct.username, { userId: acct.id, until: backend.now() + 30 * DAY });
      acct.username = next;
      acct.username_changed_at = new Date(backend.now()).toISOString();
      acct.next_username_change_at = new Date(backend.now() + 30 * DAY).toISOString();
      return { ...acct };
    },
    async confirmRecoverySaved() {
      log('confirmRecoverySaved');
      const acct = me();
      acct.recovery_confirmed_at ??= new Date(backend.now()).toISOString();
      return { ...acct };
    },
    async publicProfile(name) {
      log('publicProfile');
      const n = normalizeUsername(name);
      for (const a of backend.accounts.values()) {
        if (a.username === n && backend.canSee(session, a.id)) {
          const { id, username, display_name, bio, avatar_path, header_path, created_at, show_follow_lists, is_private } = a;
          return {
            id,
            username,
            display_name,
            bio,
            avatar_path,
            header_path,
            created_at,
            show_follow_lists,
            is_private,
            ...backend.counts(id),
          } satisfies PublicProfile;
        }
      }
      return null;
    },
    avatarUrl(path) {
      return `https://storage.test/avatars/${path}`;
    },
    async setHeader(userId, oldPath, picture) {
      log('setHeader');
      const acct = me();
      if (acct.id !== userId) throw new AccountError('server_error');
      const path = picture ? `${userId}/${backend.newId().slice(-6)}.${picture.ext}` : null;
      if (path) backend.headerFiles.add(path);
      if (oldPath) backend.headerFiles.delete(oldPath);
      acct.header_path = path;
      return path;
    },
    headerUrl(path) {
      return `https://storage.test/headers/${path}`;
    },
    async deleteAccount(confirmUsername) {
      log('deleteAccount');
      if (!session) throw new AccountError('not_signed_in');
      const acct = backend.accounts.get(session);
      if (acct && normalizeUsername(confirmUsername ?? '') !== acct.username) throw new AccountError('confirmation_mismatch');
      if (acct) {
        backend.holds.set(acct.username, { userId: null, until: backend.now() + 30 * DAY });
        backend.accounts.delete(acct.id);
        backend.posts = backend.posts.filter((p) => p.author_id !== acct.id);
        backend.likes = backend.likes.filter((l) => l.user !== acct.id);
        backend.commentLikes = backend.commentLikes.filter((l) => l.user !== acct.id);
        backend.comments = backend.comments.filter((c) => c.author_id !== acct.id);
        for (const f of [...backend.mediaFiles.keys()]) if (f.startsWith(`${acct.id}/`)) backend.mediaFiles.delete(f);
        backend.follows = backend.follows.filter((f) => f.follower !== acct.id && f.followee !== acct.id);
        backend.followRequests = backend.followRequests.filter((r) => r.requester !== acct.id && r.target !== acct.id);
        backend.blocks = backend.blocks.filter((b) => b.blocker !== acct.id && b.blocked !== acct.id);
        backend.staff.delete(acct.id);
        backend.appeals = backend.appeals.filter((a) => a.user_id !== acct.id);
        for (const r of backend.reports) {
          if (r.reporter_id === acct.id) r.reporter_id = null;
          if (r.target_owner_id === acct.id) {
            r.target_owner_id = null;
            r.snapshot = null;
            if (r.status === 'open') r.status = 'closed';
          }
        }
        for (const x of backend.actions) {
          if (x.target_user_id === acct.id) x.target_user_id = null;
          if (x.actor_id === acct.id) x.actor_id = null;
        }
        for (const f of [...backend.avatarFiles]) if (f.startsWith(`${acct.id}/`)) backend.avatarFiles.delete(f);
      }
      for (const [phrase, user] of backend.users) if (user.id === session) backend.users.delete(phrase);
      setSession(null);
    },
    async signOut() {
      log('signOut');
      setSession(null);
    },
  };
}
