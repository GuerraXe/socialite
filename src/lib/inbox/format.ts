/**
 * Plain-words text for conversations, group events and notifications, kept in
 * one place so every page describes things the same way.
 */
import type { AppNotification, ChatMessage, ConversationDetails, ConversationSummary, Person } from './api';

/** "Alice Smith", "@alice", or "Account unavailable" when the account is deleted, suspended or blocked. */
export function personLabel(p: Person | null | undefined): string {
  if (!p || !p.username) return 'Account unavailable';
  return p.display_name ?? `@${p.username}`;
}

/** Like personLabel, but "You" for yourself. */
export function whoLabel(p: Person | null | undefined, myId: string | null): string {
  if (p && myId && p.id === myId) return 'You';
  return personLabel(p);
}

/** A group's name, or the other person's name for a one-to-one chat. */
export function conversationName(c: Pick<ConversationSummary, 'is_group' | 'title' | 'other'>): string {
  if (c.is_group) return c.title ?? 'Group chat';
  return personLabel(c.other);
}

/** The name for a conversation page, from its details. */
export function detailsName(d: ConversationDetails, myId: string | null): string {
  if (d.is_group) return d.title ?? 'Group chat';
  const other = d.members.find((m) => m.id !== myId);
  return personLabel(other?.person);
}

/** A group event as a sentence: "Alice added Bob", "You renamed the group to "Picnic"". */
export function eventText(m: Pick<ChatMessage, 'kind' | 'body' | 'sender' | 'target'>, myId: string | null): string {
  const who = whoLabel(m.sender, myId);
  const target = whoLabel(m.target, myId);
  switch (m.kind) {
    case 'created':
      return `${who} created the group "${m.body}"`;
    case 'added':
      return `${who} added ${target === 'You' ? 'you' : target}`;
    case 'removed':
      return `${who} removed ${target === 'You' ? 'you' : target}`;
    case 'left':
      return `${who} left the group`;
    case 'renamed':
      return `${who} renamed the group to "${m.body}"`;
    default:
      return m.body;
  }
}

/** The one-line preview under a conversation's name in the inbox. */
export function previewText(c: ConversationSummary, myId: string | null): string {
  const m = c.last_message;
  if (!m) return c.is_group ? 'No messages yet' : 'No messages yet. Say hello!';
  if (m.kind !== 'text') return eventText(m, myId);
  const firstLine = m.body.split('\n')[0] ?? '';
  if (m.sender.id === myId) return `You: ${firstLine}`;
  return c.is_group ? `${personLabel(m.sender)}: ${firstLine}` : firstLine;
}

/** What a notification says, and where it leads (null = nowhere left to go). */
export function notificationText(n: AppNotification): { text: string; href: string | null } {
  const who = n.actor.username ? personLabel(n.actor) : 'Someone';
  const group = n.title ? `"${n.title}"` : 'a group';
  switch (n.type) {
    case 'follow':
      return { text: `${who} followed you`, href: n.actor.username ? `/u/${n.actor.username}` : null };
    case 'like':
      return { text: `${who} liked your post`, href: n.post_id ? `/p/${n.post_id}` : null };
    case 'comment':
      return { text: `${who} commented on your post`, href: n.post_id ? `/p/${n.post_id}` : null };
    case 'reply':
      return { text: `${who} replied to your comment`, href: n.post_id ? `/p/${n.post_id}` : null };
    case 'repost':
      return { text: `${who} reposted your post`, href: n.post_id ? `/p/${n.post_id}` : null };
    case 'quote':
      return { text: `${who} quoted your post`, href: n.post_id ? `/p/${n.post_id}` : null };
    case 'message': {
      const what = n.event_count > 1 ? `${n.event_count} new messages` : 'a new message';
      const where = n.title ? ` in ${group}` : '';
      return {
        text: n.title ? `${what[0]!.toUpperCase()}${what.slice(1)}${where}, latest from ${who}` : `${who} sent you ${what}`,
        href: n.conversation_id ? `/messages/${n.conversation_id}` : null,
      };
    }
    case 'group_added':
      return { text: `${who} added you to ${group}`, href: n.conversation_id ? `/messages/${n.conversation_id}` : null };
    case 'group_removed':
      return { text: `${who} removed you from ${group}`, href: null };
    case 'comment_like':
      return { text: `${who} liked your comment`, href: n.post_id ? `/p/${n.post_id}` : null };
    case 'follow_request':
      return { text: `${who} asked to follow you`, href: n.actor.username ? `/u/${n.actor.username}` : null };
    case 'follow_accepted':
      return { text: `${who} accepted your follow request`, href: n.actor.username ? `/u/${n.actor.username}` : null };
    default:
      return { text: 'Something happened', href: null };
  }
}
