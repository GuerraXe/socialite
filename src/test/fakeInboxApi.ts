/**
 * In-memory stand-in for the messaging and notification database functions
 * and for Supabase Realtime. It shares the FakeBackend "server" with the fake
 * account and social apis, so one test can have several members talking. It
 * mirrors the rules the website relies on; the rules themselves are proven
 * against the real migration in src/test/db/messages.db.test.ts.
 */
import { AccountError } from '../lib/account/api';
import { toPage, type Cursor } from '../lib/social/api';
import {
  CONVERSATION_PAGE,
  MESSAGE_PAGE,
  NOTIFICATION_PAGE,
  type AppNotification,
  type ChatMessage,
  type ConversationDetails,
  type ConversationSummary,
  type InboxApi,
  type LiveEvent,
  type LiveStatus,
  type MessageKind,
  type NotificationType,
  type Person,
} from '../lib/inbox/api';
import type { FakeApi, FakeBackend } from './fakeAccountApi';

interface FConversation {
  id: string;
  is_group: boolean;
  title: string | null;
  created_by: string;
  created_at: string;
  last_message_at: string;
  direct_key: string | null;
}
interface FMember {
  conversation_id: string;
  user_id: string;
  role: 'owner' | 'member';
  joined_at: string;
  last_read_at: string;
}
interface FMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  kind: MessageKind;
  body: string;
  target_id: string | null;
  created_at: string;
}
interface FNotification {
  id: string;
  recipient_id: string;
  actor_id: string;
  type: NotificationType;
  post_id: string | null;
  comment_id: string | null;
  conversation_id: string | null;
  event_count: number;
  detail: string | null;
  created_at: string;
  read_at: string | null;
}
interface Listener {
  userId: string;
  onEvent: (e: LiveEvent) => void;
  onStatus: (s: LiveStatus) => void;
}

/** The messaging part of the fake server. */
export class FakeInbox {
  conversations: FConversation[] = [];
  members: FMember[] = [];
  messages: FMessage[] = [];
  notifications: FNotification[] = [];
  listeners = new Set<Listener>();
  /** When true, live connections report "offline" (as if Realtime were unreachable). */
  realtimeDown = false;

  constructor(readonly backend: FakeBackend) {}

  isMember(conv: string, user: string) {
    return this.members.some((m) => m.conversation_id === conv && m.user_id === user);
  }
  membersOf(conv: string) {
    return this.members.filter((m) => m.conversation_id === conv);
  }

  /** Like the private.notify() database function: never about your own actions. */
  notify(recipient: string | null | undefined, actor: string, type: NotificationType, extra: Partial<FNotification> = {}) {
    if (!recipient || recipient === actor || !this.backend.accounts.has(recipient)) return;
    if (this.backend.blockedBetween(recipient, actor)) return;
    const n: FNotification = {
      id: this.backend.newId(),
      recipient_id: recipient,
      actor_id: actor,
      type,
      post_id: null,
      comment_id: null,
      conversation_id: null,
      event_count: 1,
      detail: null,
      created_at: this.backend.stamp(),
      read_at: null,
      ...extra,
    };
    this.notifications.push(n);
    this.emitTo(recipient, { kind: 'notification' });
  }

  unnotify(match: (n: FNotification) => boolean) {
    const gone = this.notifications.filter(match);
    this.notifications = this.notifications.filter((n) => !match(n));
    for (const n of gone) this.emitTo(n.recipient_id, { kind: 'notification' });
  }

  emitTo(userId: string, e: LiveEvent) {
    for (const l of [...this.listeners]) if (l.userId === userId && !this.realtimeDown) l.onEvent(e);
  }

  /** Writes a message as the database does (time, ordering, unread state, notifications, live events). */
  insertMessage(conv: string, sender: string, kind: MessageKind, body = '', target: string | null = null): FMessage {
    const m: FMessage = {
      id: this.backend.newId(),
      conversation_id: conv,
      sender_id: sender,
      kind,
      body,
      target_id: target,
      created_at: this.backend.stamp(),
    };
    this.messages.push(m);
    const c = this.conversations.find((x) => x.id === conv)!;
    if (m.created_at > c.last_message_at) c.last_message_at = m.created_at;
    const own = this.members.find((x) => x.conversation_id === conv && x.user_id === sender);
    if (own && m.created_at > own.last_read_at) own.last_read_at = m.created_at;
    // Messages create no notifications: the Messages tab counts them, and a banner announces them.
    for (const member of this.membersOf(conv)) {
      if (member.user_id !== sender && this.backend.blockedBetween(member.user_id, sender)) continue;
      this.emitTo(member.user_id, { kind: 'message', conversation_id: conv, id: m.id, sender_id: sender, body, message_kind: kind });
    }
    return m;
  }

  /** Like private.accept_follow_request(): the request becomes a follow, and the requester is told. */
  acceptFollowRequest(requester: string, target: string) {
    const b = this.backend;
    const had = b.followRequests.some((r) => r.requester === requester && r.target === target);
    b.followRequests = b.followRequests.filter((r) => !(r.requester === requester && r.target === target));
    this.unnotify((n) => n.type === 'follow_request' && n.recipient_id === target && n.actor_id === requester);
    if (!had || !b.accounts.get(requester) || b.accounts.get(requester)!.suspended || b.blockedBetween(requester, target)) return;
    if (!b.follows.some((f) => f.follower === requester && f.followee === target)) {
      b.seedFollow(requester, target);
      this.notify(target, requester, 'follow');
    }
    this.notify(requester, target, 'follow_accepted');
  }

  removeMembership(conv: string, user: string) {
    const gone = this.members.find((m) => m.conversation_id === conv && m.user_id === user);
    this.members = this.members.filter((m) => m !== gone);
    const left = this.membersOf(conv);
    if (left.length === 0) {
      this.conversations = this.conversations.filter((c) => c.id !== conv);
      this.messages = this.messages.filter((m) => m.conversation_id !== conv);
      this.notifications = this.notifications.filter((n) => n.conversation_id !== conv);
    } else if (gone?.role === 'owner' && !left.some((m) => m.role === 'owner')) {
      const next = [...left].sort((a, b) => (a.joined_at < b.joined_at ? -1 : a.joined_at > b.joined_at ? 1 : a.user_id < b.user_id ? -1 : 1))[0]!;
      next.role = 'owner';
    }
  }

  /** Test helper: a one-to-one chat with messages, as if it happened earlier. */
  seedDirect(a: string, b: string, lines: [from: string, body: string][] = []) {
    const id = this.backend.newId();
    const at = this.backend.stamp();
    this.conversations.push({ id, is_group: false, title: null, created_by: a, created_at: at, last_message_at: at, direct_key: [a, b].sort().join(':') });
    this.members.push(
      { conversation_id: id, user_id: a, role: 'member', joined_at: at, last_read_at: at },
      { conversation_id: id, user_id: b, role: 'member', joined_at: at, last_read_at: at },
    );
    for (const [from, body] of lines) this.insertMessage(id, from, 'text', body);
    return id;
  }

  /** Test helper: a group owned by `owner`. */
  seedGroup(owner: string, title: string, others: string[]) {
    const id = this.backend.newId();
    const at = this.backend.stamp();
    this.conversations.push({ id, is_group: true, title, created_by: owner, created_at: at, last_message_at: at, direct_key: null });
    this.members.push({ conversation_id: id, user_id: owner, role: 'owner', joined_at: at, last_read_at: at });
    this.insertMessage(id, owner, 'created', title);
    for (const o of others) {
      const j = this.backend.stamp();
      this.members.push({ conversation_id: id, user_id: o, role: 'member', joined_at: j, last_read_at: j });
      this.insertMessage(id, owner, 'added', '', o);
    }
    return id;
  }
}

const stores = new WeakMap<FakeBackend, FakeInbox>();
/** The one messaging store for a fake server. */
export function fakeInbox(backend: FakeBackend): FakeInbox {
  let s = stores.get(backend);
  if (!s) {
    s = new FakeInbox(backend);
    stores.set(backend, s);
  }
  return s;
}

export interface FakeInboxApi extends InboxApi {
  store: FakeInbox;
  calls: string[];
  failAll: boolean;
}

const withoutConversation = ({ conversation_id: _, ...rest }: ChatMessage) => rest;
const desc = (ka: string, ia: string, kb: string, ib: string) => (ka < kb ? 1 : ka > kb ? -1 : ia < ib ? 1 : ia > ib ? -1 : 0);
const olderThan = (cursor: Cursor | null, k: string, id: string) =>
  !cursor || k < String(cursor.key) || (k === cursor.key && id < cursor.id);

export function createFakeInboxApi(device: FakeApi): FakeInboxApi {
  const backend = device.backend;
  const store = fakeInbox(backend);
  const calls: string[] = [];
  const api = { store, calls, failAll: false } as unknown as FakeInboxApi;

  const guard = (name: string) => {
    calls.push(name);
    if (api.failAll) throw new AccountError('server_error');
  };
  const me = () => {
    const id = device.sessionUserId();
    if (!id) throw new AccountError('not_signed_in');
    return id;
  };
  const active = () => {
    const id = me();
    const a = backend.accounts.get(id);
    if (!a || a.suspended) throw new AccountError('not_allowed');
    return id;
  };
  const person = (id: string | null): Person => {
    const a = id ? backend.accounts.get(id) : undefined;
    return a && backend.canSee(device.sessionUserId(), a.id)
      ? { id: a.id, username: a.username, display_name: a.display_name, avatar_path: a.avatar_path }
      : { id: id ?? '', username: null, display_name: null, avatar_path: null };
  };
  /** The member's "who can message me" setting (private.accepts_messages_from). */
  const accepts = (recipient: string, sender: string) => {
    const policy = backend.accounts.get(recipient)?.message_policy ?? 'everyone';
    if (policy === 'everyone') return true;
    if (policy === 'nobody') return false;
    return backend.follows.some((f) => f.follower === recipient && f.followee === sender);
  };
  const visibleUser = (id: string) => {
    const a = backend.accounts.get(id);
    return !!a && !a.suspended;
  };
  const myMembership = (conv: string) => store.members.find((m) => m.conversation_id === conv && m.user_id === device.sessionUserId());
  const canRead = (m: FMessage) => {
    const mine = myMembership(m.conversation_id);
    const uid = device.sessionUserId();
    return !!mine && m.created_at >= mine.joined_at && (m.sender_id === uid || !backend.blockedBetween(uid, m.sender_id));
  };
  const toMessage = (m: FMessage): ChatMessage => ({
    id: m.id,
    conversation_id: m.conversation_id,
    kind: m.kind,
    body: m.body,
    created_at: m.created_at,
    sender: person(m.sender_id),
    target: m.target_id ? person(m.target_id) : null,
  });
  const requireOwner = (conv: string) => {
    me();
    const c = store.conversations.find((x) => x.id === conv);
    const mine = myMembership(conv);
    if (!c || !c.is_group || !mine) throw new AccountError('conversation_not_found');
    active();
    if (mine.role !== 'owner') throw new AccountError('not_allowed');
    return c;
  };
  const cleanTitle = (t: string) => {
    const v = t.trim();
    if (!v || [...v].length > 80 || /[\n\r]/.test(v)) throw new AccountError('invalid_title');
    return v;
  };
  const addMembers = (conv: FConversation, actor: string, ids: string[]) => {
    const fresh = [...new Set(ids)].filter((u) => u !== actor && !store.isMember(conv.id, u));
    if (fresh.some((u) => !visibleUser(u))) throw new AccountError('user_not_found');
    if (fresh.some((u) => backend.blockedBetween(actor, u) || !accepts(u, actor))) throw new AccountError('cannot_message');
    if (store.membersOf(conv.id).length + fresh.length > 50) throw new AccountError('group_full');
    for (const u of fresh) {
      const at = backend.stamp();
      store.members.push({ conversation_id: conv.id, user_id: u, role: 'member', joined_at: at, last_read_at: at });
      store.insertMessage(conv.id, actor, 'added', '', u);
      store.notify(u, actor, 'group_added', { conversation_id: conv.id, detail: conv.title });
    }
    return fresh.length;
  };
  const live = (n: FNotification) => {
    if (!visibleUser(n.actor_id)) return false;
    if (n.post_id) {
      const p = backend.posts.find((x) => x.id === n.post_id);
      if (!p || p.deleted || !visibleUser(p.author_id)) return false;
    }
    if (n.comment_id) {
      const c = backend.comments.find((x) => x.id === n.comment_id);
      if (!c || c.deleted) return false;
    }
    if ((n.type === 'message' || n.type === 'group_added') && !(n.conversation_id && myMembership(n.conversation_id))) return false;
    return true;
  };
  const unreadIn = (conv: string, uid: string) => {
    const mine = store.members.find((m) => m.conversation_id === conv && m.user_id === uid);
    if (!mine) return 0;
    return store.messages.filter((m) => m.conversation_id === conv && m.sender_id !== uid && m.created_at > mine.last_read_at).length;
  };

  Object.assign(api, {
    async conversations(cursor: Cursor | null) {
      guard('conversations');
      const uid = me();
      const rows = store.conversations
        .filter((c) => store.isMember(c.id, uid))
        .filter((c) => c.is_group || c.created_by === uid || store.messages.some((m) => m.conversation_id === c.id))
        .filter((c) => olderThan(cursor, c.last_message_at, c.id))
        .sort((a, b) => desc(a.last_message_at, a.id, b.last_message_at, b.id))
        .slice(0, CONVERSATION_PAGE + 1)
        .map((c): ConversationSummary => {
          const last = store.messages
            .filter((m) => m.conversation_id === c.id && canRead(m))
            .sort((a, b) => desc(a.created_at, a.id, b.created_at, b.id))[0];
          const other = c.is_group ? null : store.membersOf(c.id).find((m) => m.user_id !== uid);
          return {
            id: c.id,
            is_group: c.is_group,
            title: c.title,
            last_message_at: c.last_message_at,
            member_count: store.membersOf(c.id).length,
            unread_count: Math.min(unreadIn(c.id, uid), 100),
            my_role: myMembership(c.id)!.role,
            other: c.is_group ? null : other ? person(other.user_id) : null,
            last_message: last ? withoutConversation(toMessage(last)) : null,
          };
        });
      return toPage(rows, (c) => ({ key: c.last_message_at, id: c.id }), CONVERSATION_PAGE);
    },

    async conversation(id: string) {
      guard('conversation');
      me();
      const c = store.conversations.find((x) => x.id === id);
      const mine = myMembership(id);
      if (!c || !mine) return null;
      const members = store
        .membersOf(id)
        .sort((a, b) =>
          a.role !== b.role ? (a.role === 'owner' ? -1 : 1) : a.joined_at < b.joined_at ? -1 : a.joined_at > b.joined_at ? 1 : a.user_id < b.user_id ? -1 : 1,
        )
        .map((m) => ({ id: m.user_id, role: m.role, joined_at: m.joined_at, person: person(m.user_id) }));
      return { id, is_group: c.is_group, title: c.title, created_at: c.created_at, my_role: mine.role, members } satisfies ConversationDetails;
    },

    async messages(conv: string, cursor: Cursor | null) {
      guard('messages');
      me();
      const rows = store.messages
        .filter((m) => m.conversation_id === conv && canRead(m) && olderThan(cursor, m.created_at, m.id))
        .sort((a, b) => desc(a.created_at, a.id, b.created_at, b.id))
        .slice(0, MESSAGE_PAGE + 1)
        .map(toMessage);
      return toPage(rows, (m) => ({ key: m.created_at, id: m.id }), MESSAGE_PAGE);
    },

    async messagesAfter(conv: string, after: Cursor) {
      guard('messagesAfter');
      me();
      return store.messages
        .filter((m) => m.conversation_id === conv && canRead(m))
        .filter((m) => m.created_at > String(after.key) || (m.created_at === after.key && m.id > after.id))
        .sort((a, b) => -desc(a.created_at, a.id, b.created_at, b.id))
        .map(toMessage);
    },

    async send(conv: string, body: string) {
      guard('send');
      const uid = active();
      if (!store.isMember(conv, uid)) throw new AccountError('conversation_not_found');
      if (!body || [...body].length > 4000 || body !== body.trim()) throw new AccountError('invalid_message');
      const c = store.conversations.find((x) => x.id === conv)!;
      if (!c.is_group && store.membersOf(conv).some((m) => m.user_id !== uid && backend.blockedBetween(uid, m.user_id))) {
        throw new AccountError('cannot_message');
      }
      return toMessage(store.insertMessage(conv, uid, 'text', body));
    },

    async deleteMessage(id: string) {
      guard('deleteMessage');
      const uid = me();
      const m = store.messages.find((x) => x.id === id && x.sender_id === uid && x.kind === 'text');
      if (!m) throw new AccountError('message_not_found');
      store.messages = store.messages.filter((x) => x !== m);
    },

    async markConversationRead(conv: string) {
      guard('markConversationRead');
      const uid = me();
      const mine = myMembership(conv);
      const now = backend.stamp();
      if (mine && now > mine.last_read_at) mine.last_read_at = now;
      for (const n of store.notifications) {
        if (n.recipient_id === uid && n.conversation_id === conv && n.type === 'message' && !n.read_at) n.read_at = now;
      }
    },

    async readMarks(conv: string) {
      guard('readMarks');
      const uid = me();
      if (!myMembership(conv) || !backend.accounts.get(uid)?.read_receipts) return [];
      return store
        .membersOf(conv)
        .filter((m) => m.user_id !== uid && backend.accounts.get(m.user_id)?.read_receipts && !backend.blockedBetween(m.user_id, uid))
        .map((m) => ({ user_id: m.user_id, last_read_at: m.last_read_at }));
    },

    async startDirect(userId: string) {
      guard('startDirect');
      const uid = active();
      if (userId === uid) throw new AccountError('not_allowed');
      if (!visibleUser(userId)) throw new AccountError('user_not_found');
      if (backend.blockedBetween(uid, userId)) throw new AccountError('cannot_message');
      const key = [uid, userId].sort().join(':');
      const existing = store.conversations.find((c) => c.direct_key === key);
      if (existing) return existing.id;
      if (!accepts(userId, uid)) throw new AccountError('cannot_message');
      const id = backend.newId();
      const at = backend.stamp();
      store.conversations.push({ id, is_group: false, title: null, created_by: uid, created_at: at, last_message_at: at, direct_key: key });
      store.members.push(
        { conversation_id: id, user_id: uid, role: 'member', joined_at: at, last_read_at: at },
        { conversation_id: id, user_id: userId, role: 'member', joined_at: at, last_read_at: at },
      );
      return id;
    },

    async createGroup(title: string, memberIds: string[]) {
      guard('createGroup');
      const uid = active();
      const clean = cleanTitle(title);
      if (!memberIds.some((m) => m !== uid)) throw new AccountError('group_needs_members');
      const id = backend.newId();
      const at = backend.stamp();
      const conv: FConversation = { id, is_group: true, title: clean, created_by: uid, created_at: at, last_message_at: at, direct_key: null };
      store.conversations.push(conv);
      store.members.push({ conversation_id: id, user_id: uid, role: 'owner', joined_at: at, last_read_at: at });
      store.insertMessage(id, uid, 'created', clean);
      addMembers(conv, uid, memberIds);
      return id;
    },

    async addMembers(conv: string, ids: string[]) {
      guard('addMembers');
      const c = requireOwner(conv);
      return addMembers(c, me(), ids);
    },

    async removeMember(conv: string, userId: string) {
      guard('removeMember');
      const c = requireOwner(conv);
      const uid = me();
      if (userId === uid) throw new AccountError('not_allowed');
      if (!store.isMember(conv, userId)) throw new AccountError('user_not_found');
      store.removeMembership(conv, userId);
      store.insertMessage(conv, uid, 'removed', '', userId);
      store.notifications = store.notifications.filter(
        (n) => !(n.recipient_id === userId && n.conversation_id === conv && (n.type === 'message' || n.type === 'group_added')),
      );
      store.notify(userId, uid, 'group_removed', { detail: c.title });
    },

    async leaveGroup(conv: string) {
      guard('leaveGroup');
      const uid = me();
      const c = store.conversations.find((x) => x.id === conv);
      if (!c || !c.is_group || !store.isMember(conv, uid)) throw new AccountError('conversation_not_found');
      store.insertMessage(conv, uid, 'left');
      store.notifications = store.notifications.filter((n) => !(n.recipient_id === uid && n.conversation_id === conv));
      store.removeMembership(conv, uid);
    },

    async renameGroup(conv: string, title: string) {
      guard('renameGroup');
      const c = requireOwner(conv);
      const clean = cleanTitle(title);
      if (c.title === clean) return clean;
      c.title = clean;
      store.insertMessage(conv, me(), 'renamed', clean);
      return clean;
    },

    async notifications(cursor: Cursor | null) {
      guard('notifications');
      const uid = me();
      const rows = store.notifications
        .filter((n) => n.recipient_id === uid && live(n) && olderThan(cursor, n.created_at, n.id))
        .sort((a, b) => desc(a.created_at, a.id, b.created_at, b.id))
        .slice(0, NOTIFICATION_PAGE + 1)
        .map((n): AppNotification => {
          const conv = n.conversation_id ? store.conversations.find((c) => c.id === n.conversation_id) : undefined;
          const comment = n.comment_id ? backend.comments.find((c) => c.id === n.comment_id) : undefined;
          const post = n.post_id ? backend.posts.find((p) => p.id === n.post_id) : undefined;
          return {
            id: n.id,
            type: n.type,
            created_at: n.created_at,
            read_at: n.read_at,
            event_count: n.event_count,
            actor: person(n.actor_id),
            post_id: n.post_id,
            comment_id: n.comment_id,
            conversation_id: n.conversation_id,
            title: (conv && myMembership(conv.id) ? conv.title : null) ?? n.detail,
            excerpt: comment ? comment.body.slice(0, 140) : post ? post.body.slice(0, 140) : null,
          };
        });
      return toPage(rows, (n) => ({ key: n.created_at, id: n.id }), NOTIFICATION_PAGE);
    },

    async markNotificationsRead(ids: string[] | null) {
      guard('markNotificationsRead');
      const uid = me();
      let count = 0;
      const now = backend.stamp();
      for (const n of store.notifications) {
        if (n.recipient_id === uid && !n.read_at && (ids === null || ids.includes(n.id))) {
          n.read_at = now;
          count++;
        }
      }
      return count;
    },

    async counts() {
      guard('counts');
      const uid = me();
      return {
        notifications: store.notifications.filter((n) => n.recipient_id === uid && !n.read_at && live(n)).length,
        messages: store.members.filter((m) => m.user_id === uid && unreadIn(m.conversation_id, uid) > 0).length,
      };
    },

    async findMember(username: string) {
      guard('findMember');
      for (const a of backend.accounts.values()) if (a.username === username && !a.suspended) return person(a.id);
      return null;
    },

    subscribe(userId: string, onEvent: (e: LiveEvent) => void, onStatus: (s: LiveStatus) => void) {
      calls.push('subscribe');
      const l: Listener = { userId, onEvent, onStatus };
      store.listeners.add(l);
      onStatus('connecting');
      queueMicrotask(() => store.listeners.has(l) && onStatus(store.realtimeDown ? 'offline' : 'live'));
      return () => {
        store.listeners.delete(l);
      };
    },
  } satisfies InboxApi);

  return api;
}
