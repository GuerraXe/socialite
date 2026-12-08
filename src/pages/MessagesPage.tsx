import { Link } from 'react-router';
import { Avatar } from '../components/account/Avatar';
import { ButtonLink } from '../components/Button';
import { MemberGate } from '../components/inbox/MemberGate';
import { PageHeader } from '../components/PageHeader';
import { PagedList } from '../components/social/PagedList';
import { TimeStamp } from '../components/social/TimeStamp';
import { EmptyState } from '../components/States';
import type { ConversationSummary, InboxApi } from '../lib/inbox/api';
import { conversationName, previewText } from '../lib/inbox/format';
import { useInboxSignal } from '../lib/inbox/InboxProvider';
import { usePaged } from '../lib/social/usePaged';

/** #/messages: your conversations, most recent first, with unread markers. */
export function MessagesPage() {
  return (
    <>
      <PageHeader title="Messages" intro="Private conversations and group chats.">
        <ButtonLink to="/messages/new" variant="primary" size="small">
          New message
        </ButtonLink>
      </PageHeader>
      <div className="stack">
        <MemberGate action="send and receive messages">{(api, userId) => <Inbox api={api} userId={userId} />}</MemberGate>
        <p className="muted privacy-note">
          Messages are private to the people in each conversation, but they are <strong>not end-to-end encrypted</strong>:
          whoever runs this SociaLite server could technically read them.
        </p>
      </div>
    </>
  );
}

function Inbox({ api, userId }: { api: InboxApi; userId: string }) {
  const list = usePaged(`inbox:${userId}`, (cursor) => api.conversations(cursor));
  // New messages (and reconnects) re-sort the list in place, without a reload.
  useInboxSignal((s) => {
    if (s.kind !== 'notification') list.refreshNewest((c) => c.last_message_at);
  });

  return (
    <PagedList
      list={list}
      label="Conversations"
      loadingLabel="Loading your conversations…"
      empty={
        <EmptyState title="No conversations yet" action={<ButtonLink to="/messages/new">Start one</ButtonLink>}>
          Message someone from their profile, or start a chat or group here.
        </EmptyState>
      }
    >
      {(c) => <ConversationRow key={c.id} c={c} userId={userId} />}
    </PagedList>
  );
}

function ConversationRow({ c, userId }: { c: ConversationSummary; userId: string }) {
  const name = conversationName(c);
  const unread = c.unread_count > 0;
  const unreadText = c.unread_count >= 100 ? '99+' : String(c.unread_count);
  return (
    <li className={unread ? 'convo convo--unread' : 'convo'}>
      <Link to={`/messages/${c.id}`} className="convo__link">
        <span className="convo__avatar">
          {c.is_group ? (
            <span className="avatar avatar--initial avatar--group" style={{ width: 44, height: 44 }} aria-hidden="true">
              {c.member_count}
            </span>
          ) : (
            <Avatar path={c.other?.avatar_path ?? null} name={name} size={44} />
          )}
        </span>
        <span className="convo__text">
          <span className="convo__top">
            <span className="convo__name">{name}</span>
            {c.is_group && <span className="convo__meta">· {c.member_count} members</span>}
            {c.last_message && <TimeStamp iso={c.last_message.created_at} className="convo__time" />}
          </span>
          <span className="convo__preview">{previewText(c, userId)}</span>
        </span>
        {unread && (
          <span className="count-badge">
            <span aria-hidden="true">{unreadText}</span>
            <span className="visually-hidden">, {unreadText} unread</span>
          </span>
        )}
      </Link>
    </li>
  );
}
