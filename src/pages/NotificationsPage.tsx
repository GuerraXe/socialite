import { useState } from 'react';
import { Link } from 'react-router';
import { Avatar } from '../components/account/Avatar';
import { Button } from '../components/Button';
import { MemberGate } from '../components/inbox/MemberGate';
import { PageHeader } from '../components/PageHeader';
import { PagedList } from '../components/social/PagedList';
import { TimeStamp } from '../components/social/TimeStamp';
import { EmptyState } from '../components/States';
import { AccountError } from '../lib/account/api';
import type { AppNotification, InboxApi } from '../lib/inbox/api';
import type { FollowRequest } from '../lib/social/api';
import { useSocial } from '../lib/social/SocialProvider';
import { notificationText, personLabel } from '../lib/inbox/format';
import { useInbox, useInboxSignal } from '../lib/inbox/InboxProvider';
import { usePaged } from '../lib/social/usePaged';

/** #/notifications: one plain list, newest first. No streaks, no nudges, no emails. */
export function NotificationsPage() {
  return (
    <>
      <PageHeader
        title="Notifications"
        intro="Follow requests, new followers, likes, comments, reposts and group activity. New messages are counted on the Messages tab."
      />
      <div className="stack">
        <MemberGate action="get notifications">
          {(api, userId) => (
            <>
              <FollowRequests userId={userId} />
              <NotificationList api={api} userId={userId} />
            </>
          )}
        </MemberGate>
      </div>
    </>
  );
}

/** People asking to follow your private account, with Accept and Decline. Hidden when there are none. */
function FollowRequests({ userId }: { userId: string }) {
  const social = useSocial();
  const { refreshCounts } = useInbox();
  const list = usePaged(social ? `follow-requests:${userId}` : null, (cursor) => social!.followRequests(cursor));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useInboxSignal((s) => {
    if (s.kind !== 'message') list.reload();
  });

  if (!social || list.status !== 'ready' || list.items.length === 0) return null;

  const answer = async (r: FollowRequest, accept: boolean) => {
    setBusy(r.requester.id);
    setError(null);
    try {
      await social.answerFollowRequest(r.requester.id, accept);
      list.remove((x) => x.requester.id === r.requester.id);
      refreshCounts();
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="panel follow-requests" aria-labelledby="follow-requests-title">
      <h2 className="panel__title" id="follow-requests-title">
        Follow requests ({list.items.length}
        {list.hasMore ? '+' : ''})
      </h2>
      <ul className="plain follow-requests__list">
        {list.items.map((r) => {
          const who = personLabel(r.requester);
          return (
            <li key={r.requester.id} className="follow-request">
              <Avatar path={r.requester.avatar_path} name={who} size={40} />
              <span className="follow-request__who">
                {r.requester.username ? <Link to={`/u/${r.requester.username}`}>{who}</Link> : who}
                <TimeStamp iso={r.created_at} className="note__time" />
              </span>
              <span className="follow-request__actions">
                <Button
                  size="small"
                  variant="primary"
                  disabled={busy === r.requester.id}
                  onClick={() => answer(r, true)}
                  aria-label={`Accept ${who}`}
                >
                  Accept
                </Button>
                <Button size="small" disabled={busy === r.requester.id} onClick={() => answer(r, false)} aria-label={`Decline ${who}`}>
                  Decline
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
      {list.hasMore && (
        <Button size="small" onClick={list.loadMore} disabled={list.loadingMore}>
          Show more requests
        </Button>
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function NotificationList({ api, userId }: { api: InboxApi; userId: string }) {
  const { counts, refreshCounts } = useInbox();
  const list = usePaged(`notifications:${userId}`, (cursor) => api.notifications(cursor));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // New notifications appear at the top as they arrive.
  useInboxSignal((s) => {
    if (s.kind !== 'message') list.refreshNewest((n) => n.created_at);
  });

  const markRead = async (ids: string[] | null) => {
    setError(null);
    const now = new Date().toISOString();
    const match = (n: AppNotification) => !n.read_at && (ids === null || ids.includes(n.id));
    list.update(match, (n) => ({ ...n, read_at: now }));
    try {
      await api.markNotificationsRead(ids);
    } catch {
      setError('Could not mark them as read. Check your connection and try again.');
      list.refreshNewest((n) => n.created_at);
    }
    refreshCounts();
  };

  const anyUnread = counts.notifications > 0 || list.items.some((n) => !n.read_at);

  return (
    <>
      {list.status === 'ready' && list.items.length > 0 && (
        <div className="notes-toolbar">
          <p className="muted">
            {counts.notifications > 0 ? `${counts.notifications} unread` : 'All caught up.'}
          </p>
          <Button
            size="small"
            disabled={!anyUnread || busy}
            onClick={async () => {
              setBusy(true);
              await markRead(null);
              setBusy(false);
            }}
          >
            Mark all as read
          </Button>
        </div>
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
      <PagedList
        list={list}
        label="Notifications"
        loadingLabel="Loading your notifications…"
        moreLabel="Load older notifications"
        empty={
          <EmptyState title="Nothing yet">
            When someone follows you, asks to follow you, or likes, comments on or reposts your posts, it shows up here.
            New messages are counted on the Messages tab.
          </EmptyState>
        }
      >
        {(n) => (n.type === 'message' ? null : <NotificationItem key={n.id} n={n} onRead={(id) => void markRead([id])} />)}
      </PagedList>
    </>
  );
}

function NotificationItem({ n, onRead }: { n: AppNotification; onRead: (id: string) => void }) {
  const { text, href } = notificationText(n);
  const unread = !n.read_at;
  const body = (
    <>
      <span className="note__text">
        {text}
        {unread && <span className="visually-hidden"> (unread)</span>}
      </span>
      {n.excerpt && <span className="note__excerpt">"{n.excerpt}"</span>}
      <TimeStamp iso={n.created_at} className="note__time" />
    </>
  );
  return (
    <li className={unread ? 'note note--unread' : 'note'}>
      {unread && <span className="note__dot" aria-hidden="true" />}
      <Avatar path={n.actor.avatar_path} name={personLabel(n.actor)} size={40} />
      {href ? (
        <Link to={href} className="note__main" onClick={() => unread && onRead(n.id)}>
          {body}
        </Link>
      ) : (
        <span className="note__main">{body}</span>
      )}
      {unread && (
        <Button size="small" variant="ghost" className="note__mark" onClick={() => onRead(n.id)} aria-label={`Mark read: ${text}`}>
          Mark read
        </Button>
      )}
    </li>
  );
}
