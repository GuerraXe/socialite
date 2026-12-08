/**
 * Private messages, group chats and notifications, behind one interface. The
 * real implementation calls the database functions in
 * supabase/migrations/20261209120000_messages_notifications.sql and listens
 * to Supabase Realtime; tests use an in-memory fake.
 *
 * Who can see what is decided by the database (row level security), never by
 * this file: a non-member asking for a conversation simply gets nothing back.
 * Messages are private but NOT end-to-end encrypted.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { AccountError } from '../account/api';
import { toPage, type Cursor, type Page } from '../social/api';

export const CONVERSATION_PAGE = 20;
export const MESSAGE_PAGE = 30;
export const NOTIFICATION_PAGE = 20;

/** A member's public name and picture. `username` is null when the account is gone or hidden. */
export interface Person {
  id: string;
  username: string | null;
  display_name: string | null;
  avatar_path: string | null;
}

/** 'text' is written by people; the rest are group events written by the database. */
export type MessageKind = 'text' | 'created' | 'added' | 'removed' | 'left' | 'renamed';

export interface ChatMessage {
  id: string;
  conversation_id: string;
  kind: MessageKind;
  /** The words of a text message, or the group name for 'created' / 'renamed'. */
  body: string;
  created_at: string;
  sender: Person;
  /** Who was added or removed. */
  target: Person | null;
}

export interface ConversationSummary {
  id: string;
  is_group: boolean;
  /** Groups only. */
  title: string | null;
  last_message_at: string;
  member_count: number;
  /** Messages from others since you last read it (counted up to 100). */
  unread_count: number;
  my_role: 'owner' | 'member';
  /** One-to-one chats: the other person (null if their account is gone). */
  other: Person | null;
  last_message: Omit<ChatMessage, 'conversation_id'> | null;
}

export interface ConversationMember {
  id: string;
  role: 'owner' | 'member';
  joined_at: string;
  person: Person;
}

export interface ConversationDetails {
  id: string;
  is_group: boolean;
  title: string | null;
  created_at: string;
  my_role: 'owner' | 'member';
  /** Owner first, then by when they joined. */
  members: ConversationMember[];
}

export type NotificationType =
  | 'follow'
  | 'like'
  | 'comment_like'
  | 'comment'
  | 'reply'
  | 'repost'
  | 'quote'
  | 'message'
  | 'group_added'
  | 'group_removed'
  | 'follow_request'
  | 'follow_accepted';

export interface AppNotification {
  id: string;
  type: NotificationType;
  created_at: string;
  read_at: string | null;
  /** For 'message': how many new messages this stands for. */
  event_count: number;
  actor: Person;
  post_id: string | null;
  comment_id: string | null;
  conversation_id: string | null;
  /** The group's name, for group notifications. */
  title: string | null;
  /** The start of the post or comment it is about. */
  excerpt: string | null;
}

export interface InboxCounts {
  /** Unread notifications. */
  notifications: number;
  /** Conversations with unread messages. */
  messages: number;
}

/** Something changed for this member: a new message somewhere, or a notification. */
export type LiveEvent =
  | {
      kind: 'message';
      conversation_id: string;
      id: string;
      sender_id: string;
      /** The message's words and type, for the "new message" banner. */
      body?: string;
      message_kind?: MessageKind;
    }
  | { kind: 'notification' };

/** When another member of a chat last read it (for "Seen"). */
export interface ReadMark {
  user_id: string;
  last_read_at: string;
}

/** live = connected to Realtime; offline = not connected (the site checks every so often instead). */
export type LiveStatus = 'connecting' | 'live' | 'offline';

export interface InboxApi {
  /** Your conversations, most recent activity first. */
  conversations(cursor: Cursor | null): Promise<Page<ConversationSummary>>;
  /** A conversation and its members, or null if you aren't in it. */
  conversation(id: string): Promise<ConversationDetails | null>;
  /** Messages, NEWEST first, older than the cursor. */
  messages(conversationId: string, cursor: Cursor | null): Promise<Page<ChatMessage>>;
  /** Messages, oldest first, newer than the cursor (catching up after a live update). */
  messagesAfter(conversationId: string, after: Cursor): Promise<ChatMessage[]>;
  /** Sends a text message (already cleaned with cleanMessageBody). */
  send(conversationId: string, body: string): Promise<ChatMessage>;
  /**
   * Deletes one of your own text messages, for everyone, for good. Others see it
   * disappear the next time they open the conversation.
   */
  deleteMessage(messageId: string): Promise<void>;
  markConversationRead(conversationId: string): Promise<void>;
  /** When the others last read this chat. Empty if you (or they) turned read receipts off. */
  readMarks(conversationId: string): Promise<ReadMark[]>;

  /** Opens (or creates) the one-to-one chat with a member. Returns its id. */
  startDirect(userId: string): Promise<string>;
  createGroup(title: string, memberIds: string[]): Promise<string>;
  /** Group owner only. Returns how many were added. */
  addMembers(conversationId: string, userIds: string[]): Promise<number>;
  /** Group owner only. */
  removeMember(conversationId: string, userId: string): Promise<void>;
  leaveGroup(conversationId: string): Promise<void>;
  /** Group owner only. Returns the cleaned name. */
  renameGroup(conversationId: string, title: string): Promise<string>;

  notifications(cursor: Cursor | null): Promise<Page<AppNotification>>;
  /** Marks these notifications (or all of them, with null) read. */
  markNotificationsRead(ids: string[] | null): Promise<number>;
  counts(): Promise<InboxCounts>;

  /** Looks a member up by exact username, for starting a chat. */
  findMember(username: string): Promise<Person | null>;

  /** Listens for live changes for this member. Returns a function that stops listening. */
  subscribe(userId: string, onEvent: (e: LiveEvent) => void, onStatus: (s: LiveStatus) => void): () => void;
}

type Json = Record<string, unknown>;
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

export function personFrom(v: unknown): Person {
  const j = (v ?? {}) as Json;
  return {
    id: String(j.id ?? ''),
    username: strOrNull(j.username),
    display_name: strOrNull(j.display_name),
    avatar_path: strOrNull(j.avatar_path),
  };
}

export function messageFrom(r: Json): ChatMessage {
  return {
    id: String(r.id),
    conversation_id: String(r.conversation_id ?? ''),
    kind: String(r.kind) as MessageKind,
    body: String(r.body ?? ''),
    created_at: String(r.created_at),
    sender: personFrom(r.sender),
    target: r.target ? personFrom(r.target) : null,
  };
}

export function conversationFrom(r: Json): ConversationSummary {
  const last = r.last_message as Json | null;
  return {
    id: String(r.id),
    is_group: r.is_group === true,
    title: strOrNull(r.title),
    last_message_at: String(r.last_message_at),
    member_count: num(r.member_count),
    unread_count: num(r.unread_count),
    my_role: r.my_role === 'owner' ? 'owner' : 'member',
    other: r.other_member ? personFrom(r.other_member) : null,
    last_message: last
      ? {
          id: String(last.id),
          kind: String(last.kind) as MessageKind,
          body: String(last.body ?? ''),
          created_at: String(last.created_at),
          sender: personFrom(last.sender),
          target: last.target ? personFrom(last.target) : null,
        }
      : null,
  };
}

export function detailsFrom(j: Json): ConversationDetails {
  return {
    id: String(j.id),
    is_group: j.is_group === true,
    title: strOrNull(j.title),
    created_at: String(j.created_at),
    my_role: j.my_role === 'owner' ? 'owner' : 'member',
    members: ((j.members ?? []) as Json[]).map((m) => ({
      id: String(m.id),
      role: m.role === 'owner' ? 'owner' : 'member',
      joined_at: String(m.joined_at),
      person: m.person ? personFrom(m.person) : { id: String(m.id), username: null, display_name: null, avatar_path: null },
    })),
  };
}

export function notificationFrom(r: Json): AppNotification {
  return {
    id: String(r.id),
    type: String(r.type) as NotificationType,
    created_at: String(r.created_at),
    read_at: strOrNull(r.read_at),
    event_count: num(r.event_count) || 1,
    actor: personFrom(r.actor),
    post_id: strOrNull(r.post_id),
    comment_id: strOrNull(r.comment_id),
    conversation_id: strOrNull(r.conversation_id),
    title: strOrNull(r.title),
    excerpt: strOrNull(r.excerpt),
  };
}

type DbError = { code?: string; message: string } | null;

const CODES = [
  'rate_limited',
  'cannot_message',
  'duplicate_content',
  'too_many_links',
  'message_not_found',
  'conversation_not_found',
  'user_not_found',
  'group_full',
  'group_needs_members',
  'invalid_title',
  'not_signed_in',
  'not_allowed',
] as const;

/** Turns a Postgres/PostgREST error into a plain-words AccountError. */
export function inboxFailure(error: NonNullable<DbError>): AccountError {
  const msg = error.message ?? '';
  for (const code of CODES) if (msg.includes(code)) return new AccountError(code);
  if (error.code === '23514') return new AccountError('invalid_message');
  // 42501: permission denied, or a row rule refused it (not a member, suspended...).
  if (error.code === '42501') return new AccountError('conversation_not_found');
  return new AccountError('server_error');
}

const timeCursor = (r: { created_at: string; id: string }): Cursor => ({ key: r.created_at, id: r.id });

export function createSupabaseInboxApi(client: SupabaseClient): InboxApi {
  async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw inboxFailure(error);
    return data as T;
  }
  const before = (cursor: Cursor | null, limit: number) => ({
    p_before_time: cursor ? String(cursor.key) : null,
    p_before_id: cursor?.id ?? null,
    p_limit: limit + 1,
  });

  return {
    async conversations(cursor) {
      const rows = (await rpc<Json[] | null>('my_conversations', before(cursor, CONVERSATION_PAGE))) ?? [];
      const page = toPage(rows.map(conversationFrom), (c) => ({ key: c.last_message_at, id: c.id }), CONVERSATION_PAGE);
      return page;
    },

    async conversation(id) {
      const j = await rpc<Json | null>('conversation_details', { p_conversation_id: id });
      return j ? detailsFrom(j) : null;
    },

    async messages(conversationId, cursor) {
      const rows = (await rpc<Json[] | null>('conversation_messages', {
        p_conversation_id: conversationId,
        ...before(cursor, MESSAGE_PAGE),
      })) ?? [];
      return toPage(rows.map(messageFrom), timeCursor, MESSAGE_PAGE);
    },

    async messagesAfter(conversationId, after) {
      const rows = (await rpc<Json[] | null>('conversation_messages_after', {
        p_conversation_id: conversationId,
        p_after_time: String(after.key),
        p_after_id: after.id,
        p_limit: 100,
      })) ?? [];
      return rows.map(messageFrom);
    },

    async send(conversationId, body) {
      // The sender, id and time are filled in by the database; the row rules check membership.
      const { data, error } = await client
        .from('messages')
        .insert({ conversation_id: conversationId, body })
        .select('id, conversation_id, kind, body, created_at, sender:profiles!messages_sender_id_fkey(id, username, display_name, avatar_path)')
        .single();
      if (error) throw inboxFailure(error);
      return messageFrom({ ...(data as Json), target: null });
    },

    async deleteMessage(messageId) {
      await rpc('delete_message', { p_message_id: messageId });
    },

    async markConversationRead(conversationId) {
      await rpc('mark_conversation_read', { p_conversation_id: conversationId });
    },

    async readMarks(conversationId) {
      const rows = await rpc<{ user_id: string; last_read_at: string }[] | null>('conversation_read_marks', {
        p_conversation: conversationId,
      });
      return (rows ?? []).map((r) => ({ user_id: String(r.user_id), last_read_at: String(r.last_read_at) }));
    },

    startDirect: (userId) => rpc<string>('start_direct_conversation', { p_user_id: userId }),
    createGroup: (title, memberIds) => rpc<string>('create_group', { p_title: title, p_member_ids: memberIds }),
    addMembers: async (conversationId, userIds) =>
      num(await rpc('add_group_members', { p_conversation_id: conversationId, p_user_ids: userIds })),
    async removeMember(conversationId, userId) {
      await rpc('remove_group_member', { p_conversation_id: conversationId, p_user_id: userId });
    },
    async leaveGroup(conversationId) {
      await rpc('leave_group', { p_conversation_id: conversationId });
    },
    renameGroup: (conversationId, title) => rpc<string>('rename_group', { p_conversation_id: conversationId, p_title: title }),

    async notifications(cursor) {
      const rows = (await rpc<Json[] | null>('my_notifications', before(cursor, NOTIFICATION_PAGE))) ?? [];
      return toPage(rows.map(notificationFrom), timeCursor, NOTIFICATION_PAGE);
    },

    markNotificationsRead: async (ids) => num(await rpc('mark_notifications_read', { p_ids: ids })),

    async counts() {
      const j = (await rpc<Json | null>('inbox_counts')) ?? {};
      return { notifications: num(j.notifications), messages: num(j.messages) };
    },

    async findMember(username) {
      const { data, error } = await client
        .from('profiles')
        .select('id, username, display_name, avatar_path')
        .eq('username', username)
        .maybeSingle();
      if (error) throw inboxFailure(error);
      return data ? personFrom(data) : null;
    },

    subscribe(userId, onEvent, onStatus) {
      onStatus('connecting');
      // Realtime checks the row rules for this member before sending each row,
      // so the messages listener only ever receives this member's conversations.
      const channel = client
        .channel(`inbox:${userId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (payload) => {
          const row = payload.new as Json;
          onEvent({
            kind: 'message',
            conversation_id: String(row.conversation_id),
            id: String(row.id),
            sender_id: String(row.sender_id),
            body: typeof row.body === 'string' ? row.body : undefined,
            message_kind: typeof row.kind === 'string' ? (row.kind as MessageKind) : undefined,
          });
        })
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${userId}` },
          () => onEvent({ kind: 'notification' }),
        )
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') onStatus('live');
          else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') onStatus('offline');
        });
      return () => {
        void client.removeChannel(channel);
      };
    },
  };
}
