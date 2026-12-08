import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { cleanGroupTitle, cleanMessageBody, LIMITS } from '../../supabase/functions/_shared/rules.ts';
import { Avatar } from '../components/account/Avatar';
import { Button, ButtonLink } from '../components/Button';
import { TextAreaField, TextField } from '../components/Field';
import { MemberGate } from '../components/inbox/MemberGate';
import { MemberPicker } from '../components/inbox/MemberPicker';
import { PageHeader } from '../components/PageHeader';
import { RichText } from '../components/social/RichText';
import { TimeStamp } from '../components/social/TimeStamp';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { AccountError } from '../lib/account/api';
import { useAccount } from '../lib/account/AccountProvider';
import type { ChatMessage, ConversationDetails, InboxApi, Person, ReadMark } from '../lib/inbox/api';
import { detailsName, eventText, personLabel } from '../lib/inbox/format';
import { POLL_MS, useInbox, useInboxSignal } from '../lib/inbox/InboxProvider';
import type { Cursor } from '../lib/social/api';

const errorMessage = (err: unknown, fallback: string) => (err instanceof AccountError ? err.message : fallback);

/** Before every message: used to catch up on a conversation that had none. */
const START: Cursor = { key: '1970-01-01T00:00:00.000000+00:00', id: '00000000-0000-0000-0000-000000000000' };
const byTime = (a: ChatMessage, b: ChatMessage) =>
  a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const cursorOf = (m: ChatMessage): Cursor => ({ key: m.created_at, id: m.id });

/** #/messages/<id>: one conversation, live. */
export function ConversationPage() {
  const { conversationId = '' } = useParams();
  const { state } = useAccount();
  const { api } = useInbox();
  if (api && state.status === 'ready') {
    return <Conversation key={conversationId} api={api} id={conversationId} userId={state.userId} suspended={state.account.suspended} />;
  }
  return (
    <>
      <PageHeader title="Conversation" />
      <div className="stack">
        <MemberGate action="read your messages">{() => null}</MemberGate>
      </div>
    </>
  );
}

function Conversation({ api, id, userId, suspended }: { api: InboxApi; id: string; userId: string; suspended: boolean }) {
  const { live, refreshCounts } = useInbox();
  const navigate = useNavigate();
  const [details, setDetails] = useState<ConversationDetails | null | 'loading' | 'error'>('loading');
  const [items, setItems] = useState<ChatMessage[]>([]);
  const [older, setOlder] = useState<Cursor | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [showInfo, setShowInfo] = useState(false);
  const [marks, setMarks] = useState<ReadMark[]>([]);

  const ready = useRef(false);
  /** The newest message fetched from the server; live updates fetch what came after it. */
  const synced = useRef<Cursor>(START);
  const syncing = useRef(false);
  const again = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const keepFrom = useRef<number | null>(null);

  const merge = useCallback((incoming: ChatMessage[]) => {
    if (!incoming.length) return;
    setItems((old) => {
      const byId = new Map(old.map((m) => [m.id, m]));
      for (const m of incoming) byId.set(m.id, m);
      return [...byId.values()].sort(byTime);
    });
  }, []);

  const markRead = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    api.markConversationRead(id).then(refreshCounts, () => undefined);
  }, [api, id, refreshCounts]);

  /** When the others last read the chat, for "Seen". Quietly keeps the old answer if it fails. */
  const loadMarks = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    api.readMarks(id).then(setMarks, () => undefined);
  }, [api, id]);

  const reloadDetails = useCallback(() => {
    api.conversation(id).then(
      (d) => setDetails((old) => (old === 'loading' ? old : d)),
      () => undefined,
    );
  }, [api, id]);

  /** Fetches messages newer than the last one seen. Calls made while one runs are folded into one more pass. */
  const catchUp = useCallback(async () => {
    if (!ready.current) return;
    if (syncing.current) {
      again.current = true;
      return;
    }
    syncing.current = true;
    try {
      do {
        again.current = false;
        const fresh = await api.messagesAfter(id, synced.current);
        if (!fresh.length) continue;
        synced.current = cursorOf(fresh[fresh.length - 1]!);
        merge(fresh);
        if (fresh.some((m) => m.kind !== 'text')) reloadDetails();
        if (fresh.some((m) => m.sender.id !== userId)) markRead();
      } while (again.current);
    } catch {
      // The next live update or check will try again.
    } finally {
      syncing.current = false;
    }
  }, [api, id, merge, markRead, reloadDetails, userId]);

  useEffect(() => {
    let alive = true;
    ready.current = false;
    setDetails('loading');
    Promise.all([api.conversation(id), api.messages(id, null)]).then(
      ([d, page]) => {
        if (!alive) return;
        setDetails(d);
        if (!d) return;
        const asc = [...page.items].reverse();
        setItems(asc);
        setOlder(page.next);
        synced.current = asc.length ? cursorOf(asc[asc.length - 1]!) : START;
        stickToBottom.current = true;
        ready.current = true;
        markRead();
        loadMarks();
        // Anything sent while the page was loading.
        void catchUp();
      },
      () => alive && setDetails('error'),
    );
    return () => {
      alive = false;
    };
  }, [api, id, attempt, markRead, catchUp, loadMarks]);

  // Nobody is told live when someone reads a chat, so "Seen" is checked every few seconds while it's open.
  useEffect(() => {
    const timer = window.setInterval(loadMarks, SEEN_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [loadMarks]);

  useInboxSignal((s) => {
    if (s.kind === 'message') {
      if (s.conversation_id === id) {
        void catchUp();
        loadMarks();
      }
    } else {
      // A reconnect, a check, or a notification (perhaps "you were removed"): look again.
      void catchUp();
      reloadDetails();
    }
  });

  // Keep the newest message in view, unless the reader has scrolled up to read older ones.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (keepFrom.current !== null) {
      el.scrollTop += el.scrollHeight - keepFrom.current;
      keepFrom.current = null;
    } else if (stickToBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items]);

  const loadOlder = () => {
    if (!older || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(false);
    api.messages(id, older).then(
      (page) => {
        keepFrom.current = listRef.current?.scrollHeight ?? null;
        merge(page.items);
        setOlder(page.next);
        setLoadingOlder(false);
      },
      () => {
        setOlderError(true);
        setLoadingOlder(false);
      },
    );
  };

  if (details === 'loading') {
    return (
      <>
        <PageHeader title="Conversation" />
        <LoadingState label="Loading the conversation…" />
      </>
    );
  }
  if (details === 'error') {
    return (
      <>
        <PageHeader title="Conversation" />
        <ErrorState onRetry={() => setAttempt((a) => a + 1)} title="Could not load this conversation">
          Check your connection and try again.
        </ErrorState>
      </>
    );
  }
  if (!details) {
    return (
      <>
        <PageHeader title="Conversation" />
        <EmptyState title="This conversation isn't available" action={<ButtonLink to="/messages">All messages</ButtonLink>}>
          You may have left it or been removed, or the link may be wrong.
        </EmptyState>
      </>
    );
  }

  const name = detailsName(details, userId);
  const status = sendStatus(items, userId, details, marks);
  const other = details.is_group ? null : details.members.find((m) => m.id !== userId)?.person;
  const otherGone = !details.is_group && !other?.username;

  return (
    <>
      <PageHeader
        title={name}
        intro={
          details.is_group ? (
            `${details.members.length} members`
          ) : other?.username ? (
            <Link to={`/u/${other.username}`}>View @{other.username}'s profile</Link>
          ) : undefined
        }
      >
        <div className="convo-actions">
          <ButtonLink to="/messages" variant="ghost" size="small">
            All messages
          </ButtonLink>
          {details.is_group && (
            <Button size="small" aria-expanded={showInfo} aria-controls="group-info" onClick={() => setShowInfo((v) => !v)}>
              {showInfo ? 'Hide group info' : 'Group info'}
            </Button>
          )}
        </div>
      </PageHeader>

      <div className="stack">
        {details.is_group && showInfo && (
          <GroupInfo
            api={api}
            details={details}
            userId={userId}
            onChanged={reloadDetails}
            onLeft={() => {
              refreshCounts();
              navigate('/messages', { replace: true });
            }}
          />
        )}

        {live === 'offline' && (
          <p className="notice" role="status">
            Live updates aren't connected right now. New messages are checked every {POLL_MS / 1000} seconds.
          </p>
        )}

        <section className="chat panel" aria-label={`Conversation with ${name}`}>
          <div
            className="chat__scroll"
            ref={listRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
          >
            {older && (
              <div className="chat__older">
                <Button size="small" onClick={loadOlder} disabled={loadingOlder}>
                  {loadingOlder ? 'Loading…' : 'Load older messages'}
                </Button>
                {olderError && (
                  <p className="field__error" role="alert">
                    Could not load older messages. Try again.
                  </p>
                )}
              </div>
            )}
            {items.length === 0 ? (
              <p className="chat__empty muted">No messages yet. Say hello!</p>
            ) : (
              // The live region wraps the list: a list keeps its own role, so its items stay list items.
              <div role="log" aria-label="Messages" aria-live="polite">
                <ol className="chat__list">
                  {items.map((m, i) => (
                    <MessageItem
                      key={m.id}
                      m={m}
                      prev={items[i - 1]}
                      userId={userId}
                      group={details.is_group}
                      status={status && status.messageId === m.id ? status.text : null}
                      onDelete={async () => {
                        await api.deleteMessage(m.id);
                        setItems((old) => old.filter((x) => x.id !== m.id));
                      }}
                    />
                  ))}
                </ol>
              </div>
            )}
          </div>
          {otherGone ? (
            <p className="chat__closed muted">
              This account isn't available (it was deleted or suspended, or one of you blocked the other), so it can't
              receive messages.
            </p>
          ) : suspended ? (
            <p className="chat__closed muted">This account is suspended, so it can't send messages.</p>
          ) : (
            <MessageComposer
              onSend={async (body) => {
                const sent = await api.send(id, body);
                stickToBottom.current = true;
                merge([sent]);
                loadMarks();
              }}
            />
          )}
        </section>

        <p className="muted privacy-note">
          Only the people in this conversation can read it. It is <strong>not end-to-end encrypted</strong>, so whoever
          runs this SociaLite server could technically read it.
        </p>
      </div>
    </>
  );
}

/** How often "Seen" is checked while a chat is open. */
export const SEEN_CHECK_MS = 8000;

/** "3:42 PM": days are shown as dividers, so each message only needs its clock time. */
const clockTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * "Sent" / "Seen" / "Seen by Ann and Bob", shown under your message when it's
 * the latest one in the chat. Read receipts that someone turned off simply
 * don't arrive, so their messages stay "Sent".
 */
export function sendStatus(
  items: ChatMessage[],
  userId: string,
  details: ConversationDetails,
  marks: ReadMark[],
): { messageId: string; text: string } | null {
  const last = [...items].reverse().find((m) => m.kind === 'text');
  if (!last || last.sender.id !== userId) return null;
  const sentAt = Date.parse(last.created_at);
  const seen = marks.filter((r) => Date.parse(r.last_read_at) >= sentAt).map((r) => r.user_id);
  if (!seen.length) return { messageId: last.id, text: 'Sent' };
  if (!details.is_group) return { messageId: last.id, text: 'Seen' };
  const others = details.members.filter((m) => m.id !== userId);
  if (seen.length >= others.length) return { messageId: last.id, text: 'Seen by everyone' };
  const names = others.filter((m) => seen.includes(m.id)).map((m) => personLabel(m.person));
  const text = names.length <= 3 ? names.join(', ').replace(/, ([^,]*)$/, ' and $1') : `${names.length} people`;
  return { messageId: last.id, text: `Seen by ${text}` };
}

const dayLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  });
};

function MessageItem({
  m,
  prev,
  userId,
  group,
  status,
  onDelete,
}: {
  m: ChatMessage;
  prev?: ChatMessage;
  userId: string;
  group: boolean;
  /** "Sent" or "Seen…", under your latest message only. */
  status: string | null;
  /** Deletes your own message for everyone. */
  onDelete: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const newDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
  const day = newDay ? (
    <li className="chat__day" aria-hidden="true">
      {dayLabel(m.created_at)}
    </li>
  ) : null;

  if (m.kind !== 'text') {
    return (
      <>
        {day}
        <li className="chat__event">
          {eventText(m, userId)} · <TimeStamp iso={m.created_at} />
        </li>
      </>
    );
  }
  const mine = m.sender.id === userId;
  const showName = group && !mine && (prev?.sender.id !== m.sender.id || prev?.kind !== 'text' || newDay);
  return (
    <>
      {day}
      <li className={mine ? 'bubble-row bubble-row--mine' : 'bubble-row'}>
        {!mine && group && (
          <span className="bubble-row__avatar">
            {showName && <Avatar path={m.sender.avatar_path} name={personLabel(m.sender)} size={28} />}
          </span>
        )}
        <div className="bubble-col">
          {showName && <p className="bubble__name">{personLabel(m.sender)}</p>}
          <div className={mine ? 'bubble bubble--mine' : 'bubble'}>
            <span className="visually-hidden">{mine ? 'You' : personLabel(m.sender)}: </span>
            <RichText text={m.body} className="bubble__body" />
          </div>
          <div className="bubble-meta">
            <time dateTime={m.created_at} title={new Date(m.created_at).toLocaleString()}>
              {clockTime(m.created_at)}
            </time>
          {mine &&
            (confirming ? (
              <span className="bubble__confirm">
                <span>Delete for everyone?</span>
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await onDelete();
                    } catch (err) {
                      setError(errorMessage(err, 'Could not delete the message. Try again.'));
                      setBusy(false);
                    }
                  }}
                >
                  {busy ? 'Deleting…' : 'Delete'}
                </button>
                <button type="button" className="link-button" disabled={busy} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                className="link-button bubble__delete"
                onClick={() => setConfirming(true)}
                aria-label="Delete this message"
              >
                Delete
              </button>
            ))}
          </div>
          {error && (
            <span className="field__error" role="alert">
              {error}
            </span>
          )}
          {status && <p className="bubble-status">{status}</p>}
        </div>
      </li>
    </>
  );
}

function MessageComposer({ onSend }: { onSend: (body: string) => Promise<void> }) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    const clean = cleanMessageBody(text);
    if (!clean.ok) return setError(clean.error);
    setBusy(true);
    setError(null);
    try {
      await onSend(clean.value!);
      setText('');
    } catch (err) {
      // The draft stays, so nothing is lost.
      setError(errorMessage(err, 'Your message was not sent. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter starts a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <form className="chat__composer" onSubmit={submit}>
      <TextAreaField
        label="Write a message"
        hint="Enter sends. Shift+Enter starts a new line."
        value={text}
        rows={2}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={onKeyDown}
        error={error ?? undefined}
        maxChars={text.length > LIMITS.message - 500 ? LIMITS.message : undefined}
      />
      <div className="form-actions">
        <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
          {busy ? 'Sending…' : 'Send'}
        </Button>
      </div>
    </form>
  );
}

function GroupInfo({
  api,
  details,
  userId,
  onChanged,
  onLeft,
}: {
  api: InboxApi;
  details: ConversationDetails;
  userId: string;
  onChanged: () => void;
  onLeft: () => void;
}) {
  const owner = details.my_role === 'owner';
  const ownerMember = details.members.find((m) => m.role === 'owner');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState(details.title ?? '');
  const [picked, setPicked] = useState<Person[]>([]);
  const exclude = useMemo(
    () => new Map(details.members.map((m) => [m.id, m.id === userId ? "That's you." : 'They are already in the group.'])),
    [details.members, userId],
  );

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      setConfirm(null);
      after?.();
      onChanged();
    } catch (err) {
      setError(errorMessage(err, 'That did not work. Check your connection and try again.'));
    } finally {
      setBusy(false);
    }
  };

  const rename = (e: FormEvent) => {
    e.preventDefault();
    const t = cleanGroupTitle(title);
    if (!t.ok) return setError(t.error);
    void run(() => api.renameGroup(details.id, t.value!));
  };

  return (
    <section className="panel" id="group-info" aria-labelledby="group-info-title">
      <h2 className="panel__title" id="group-info-title">
        Group info
      </h2>
      <div className="panel__body stack">
        {owner ? (
          <form className="group-info__rename" onSubmit={rename}>
            <TextField label="Group name" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={LIMITS.groupTitle * 2} />
            <Button type="submit" size="small" disabled={busy || title.trim() === details.title}>
              Rename
            </Button>
          </form>
        ) : (
          <p className="muted">
            Only the group's owner ({personLabel(ownerMember?.person)}) can add or remove people or rename the group.
          </p>
        )}

        <div>
          <h3 className="section-title">Members ({details.members.length})</h3>
          <ul className="plain group-info__members" aria-label="Members">
            {details.members.map((m) => {
              const label = personLabel(m.person);
              return (
                <li key={m.id} className="group-info__member">
                  <Avatar path={m.person.avatar_path} name={label} size={32} />
                  <span className="group-info__name">
                    {m.person.username ? <Link to={`/u/${m.person.username}`}>{label}</Link> : label}
                    {m.id === userId && <span className="badge badge--neutral">You</span>}
                    {m.role === 'owner' && <span className="badge badge--success">Owner</span>}
                  </span>
                  {owner && m.id !== userId && (
                    confirm === m.id ? (
                      <span className="group-info__confirm">
                        <Button size="small" className="button--danger" disabled={busy} onClick={() => run(() => api.removeMember(details.id, m.id))}>
                          {busy ? 'Removing…' : `Yes, remove`}
                        </Button>
                        <Button size="small" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>
                          Cancel
                        </Button>
                      </span>
                    ) : (
                      <Button size="small" variant="ghost" aria-label={`Remove ${label}`} onClick={() => setConfirm(m.id)}>
                        Remove
                      </Button>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        {owner && details.members.length < LIMITS.groupMembers && (
          <div className="stack">
            <MemberPicker
              picked={picked}
              onChange={setPicked}
              exclude={exclude}
              label="Add people by username"
              max={LIMITS.groupMembers - details.members.length}
            />
            {picked.length > 0 && (
              <div>
                <Button
                  variant="primary"
                  size="small"
                  disabled={busy}
                  onClick={() => run(() => api.addMembers(details.id, picked.map((p) => p.id)), () => setPicked([]))}
                >
                  {busy ? 'Adding…' : `Add ${picked.length === 1 ? personLabel(picked[0]) : `${picked.length} people`} to the group`}
                </Button>
              </div>
            )}
          </div>
        )}

        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}

        <div className="group-info__leave">
          {confirm === 'leave' ? (
            <>
              <p>
                Leave "{details.title}"? You'll stop getting its messages and lose access to its history.
                {owner && details.members.length > 1 && ' Someone else will become the owner.'}
              </p>
              <div className="form-actions">
                <Button className="button--danger" size="small" disabled={busy} onClick={() => run(() => api.leaveGroup(details.id), onLeft)}>
                  {busy ? 'Leaving…' : 'Yes, leave the group'}
                </Button>
                <Button variant="ghost" size="small" disabled={busy} onClick={() => setConfirm(null)}>
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <Button size="small" variant="ghost" className="button--danger-text" onClick={() => setConfirm('leave')}>
              Leave group
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
