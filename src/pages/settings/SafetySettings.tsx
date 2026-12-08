import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Avatar } from '../../components/account/Avatar';
import { Button, ButtonLink } from '../../components/Button';
import { Panel } from '../../components/Panel';
import { LoadingState } from '../../components/States';
import { AccountError, type Account, type MessagePolicy } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { BlockedMember, PrivacySettings as Privacy } from '../../lib/safety/api';
import { useSafety } from '../../lib/safety/SafetyProvider';

const MESSAGE_CHOICES: { value: MessagePolicy; label: string; hint: string }[] = [
  { value: 'everyone', label: 'Everyone', hint: 'Any member can start a chat with you or add you to a group.' },
  { value: 'following', label: 'People I follow', hint: 'Only people you follow can start a chat or add you to a group.' },
  { value: 'nobody', label: 'Nobody', hint: 'Nobody can start a new chat with you. Chats you already have keep working.' },
];

const failText = (err: unknown) => (err instanceof AccountError ? err.message : 'Could not save. Try again.');

/** Who can see your profile and follow lists, and who can message you. Each change saves straight away. */
export function PrivacySettingsPanel({ account }: { account: Account }) {
  const { setAccount } = useAccount();
  const safety = useSafety();
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!safety) return null;

  const save = async (changes: Partial<Privacy>) => {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      await safety.updatePrivacy(account.id, changes);
      setAccount({ ...account, ...changes });
      setStatus('Saved.');
    } catch (err) {
      setError(failText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel title="Privacy">
      <div className="stack" aria-busy={saving}>
        <label className="choice">
          <input
            type="checkbox"
            checked={account.is_private}
            disabled={saving}
            onChange={(e) => {
              const on = e.target.checked;
              if (
                !on &&
                !window.confirm('Make your account public? Anyone will be able to see your posts, and everyone waiting for an answer to a follow request will become a follower.')
              ) {
                return;
              }
              void save({ is_private: on });
            }}
          />
          <span>
            <span className="choice__label">Private account</span>
            <span className="choice__hint">
              Only followers you accept can see your posts and your follow lists. People who want to follow you send a
              request, which you answer on Notifications. Your name, picture, bio and counts stay visible so people can
              find you. People who already follow you stay.
            </span>
          </span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={account.visible_to_guests}
            disabled={saving}
            onChange={(e) => save({ visible_to_guests: e.target.checked })}
          />
          <span>
            <span className="choice__label">Show my profile and posts to people who aren't signed in</span>
            <span className="choice__hint">
              When off, only signed-in members can see your profile, posts and comments. Your posts can still be quoted,
              but guests won't see them.
            </span>
          </span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={account.show_follow_lists}
            disabled={saving}
            onChange={(e) => save({ show_follow_lists: e.target.checked })}
          />
          <span>
            <span className="choice__label">Show who I follow and who follows me</span>
            <span className="choice__hint">
              When off, only you can see the lists. The numbers stay public, and people still see that they themselves
              follow you.
            </span>
          </span>
        </label>
        <label className="choice">
          <input
            type="checkbox"
            checked={account.read_receipts}
            disabled={saving}
            onChange={(e) => save({ read_receipts: e.target.checked })}
          />
          <span>
            <span className="choice__label">Read receipts</span>
            <span className="choice__hint">
              Show people when you've read their messages ("Seen"). When off, they won't know, and you won't see when
              they've read yours either.
            </span>
          </span>
        </label>
        <fieldset className="choice-list">
          <legend className="field__label">Who can message me</legend>
          {MESSAGE_CHOICES.map((c) => (
            <label key={c.value} className="choice">
              <input
                type="radio"
                name="message-policy"
                value={c.value}
                checked={account.message_policy === c.value}
                disabled={saving}
                onChange={() => save({ message_policy: c.value })}
              />
              <span>
                <span className="choice__label">{c.label}</span>
                <span className="choice__hint">{c.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="muted" role="status">
          {saving ? 'Saving…' : status}
        </p>
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}
        <p className="muted">
          Always private, whatever you choose: your messages, your recovery key, who you've blocked and what you've
          reported. Nobody else can see them, including other members.
        </p>
      </div>
    </Panel>
  );
}

/** The people you've blocked, with Unblock. */
export function BlockedSettings() {
  const safety = useSafety();
  const [list, setList] = useState<BlockedMember[] | 'loading' | 'error'>('loading');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!safety) return;
    let live = true;
    setList('loading');
    safety.blocks().then(
      (b) => live && setList(b),
      () => live && setList('error'),
    );
    return () => {
      live = false;
    };
  }, [safety, attempt]);

  if (!safety) return null;

  const unblock = async (b: BlockedMember) => {
    setBusyId(b.id);
    setError(null);
    try {
      await safety.unblock(b.id);
      setList((l) => (Array.isArray(l) ? l.filter((x) => x.id !== b.id) : l));
    } catch (err) {
      setError(failText(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Panel title="Blocked accounts">
      <p>
        People you block can't see your profile, posts or comments, and can't follow, comment on, or message you (and
        you can't see theirs). They aren't told. Block someone from their profile page.
      </p>
      {list === 'loading' ? (
        <LoadingState label="Loading blocked accounts…" />
      ) : list === 'error' ? (
        <p className="field__error" role="alert">
          Could not load the list.{' '}
          <button type="button" className="link-button" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
        </p>
      ) : list.length === 0 ? (
        <p className="muted">You haven't blocked anyone.</p>
      ) : (
        <ul className="plain member-list" aria-label="Blocked accounts">
          {list.map((b) => (
            <li key={b.id} className="member-row">
              <Avatar path={b.avatar_path} name={b.display_name ?? b.username} size={36} />
              <span className="member-row__names">
                <span className="post__name">{b.display_name ?? `@${b.username}`}</span>
                {b.display_name && <span className="post__username"> @{b.username}</span>}
              </span>
              <Button size="small" onClick={() => unblock(b)} disabled={busyId === b.id} aria-label={`Unblock @${b.username}`}>
                {busyId === b.id ? 'Unblocking…' : 'Unblock'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </Panel>
  );
}

/** A link to the account standing page (decisions about you, appeals, your reports). */
export function StandingLink({ account }: { account: Account }) {
  return (
    <Panel title="Account standing">
      <p>
        {account.banned
          ? 'Your account is banned.'
          : account.suspended
            ? 'Your account is suspended.'
            : 'Your account is in good standing.'}{' '}
        See any moderation decisions about you, appeal them, and check on reports you've sent.
      </p>
      <ButtonLink to="/standing" size="small">
        Open account standing
      </ButtonLink>
      {account.staff_role && (
        <p className="muted">
          You're a {account.staff_role} — the tools are on the <Link to="/moderation">Moderation</Link> page.
        </p>
      )}
    </Panel>
  );
}
