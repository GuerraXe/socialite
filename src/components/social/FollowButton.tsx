import { useEffect, useState } from 'react';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { FollowStatus } from '../../lib/social/api';
import { useSocial } from '../../lib/social/SocialProvider';
import { Button } from '../Button';
import { JoinPrompt } from './JoinPrompt';

/**
 * Follow / Requested / Unfollow for one member. A private account gets a
 * follow request instead of a follow; pressing "Requested" takes it back.
 * Guests see the button too; pressing it asks them to create an account.
 * `onChange(+1 | -1)` lets the page adjust the follower count it shows, and
 * `onStatus` tells it where you stand (to show or hide a private account's posts).
 */
export function FollowButton({
  userId,
  username,
  isPrivate = false,
  onChange,
  onStatus,
}: {
  userId: string;
  username: string;
  isPrivate?: boolean;
  onChange?: (delta: 1 | -1) => void;
  onStatus?: (status: FollowStatus) => void;
}) {
  const { state } = useAccount();
  const social = useSocial();
  const me = state.status === 'ready' ? state.userId : null;
  // undefined = still checking
  const [status, setStatusState] = useState<FollowStatus | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(false);

  const setStatus = (s: FollowStatus | undefined) => {
    setStatusState(s);
    if (s) onStatus?.(s);
  };

  useEffect(() => {
    if (!social || !me || me === userId) return;
    let live = true;
    setStatusState(undefined);
    social.followStatus(me, userId).then(
      (s) => {
        if (!live) return;
        setStatusState(s);
        onStatus?.(s);
      },
      () => live && setStatusState('none'),
    );
    return () => {
      live = false;
    };
    // onStatus is a callback from the page; re-checking only when who's involved changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [social, me, userId]);

  if (!social || me === userId) return null;

  if (!me) {
    return (
      <div className="follow">
        <Button
          variant="primary"
          size="small"
          disabled={state.status === 'loading'}
          aria-expanded={prompt}
          onClick={() => setPrompt((p) => !p)}
        >
          Follow
        </Button>
        {prompt && <JoinPrompt action={`follow @${username}`} onClose={() => setPrompt(false)} />}
      </div>
    );
  }

  const act = async () => {
    if (status === undefined) return;
    if (
      status === 'following' &&
      isPrivate &&
      !window.confirm(`Unfollow @${username}? Their account is private, so you'd have to ask again to see their posts.`)
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (status === 'following') {
        await social.unfollow(me, userId);
        setStatus('none');
        onChange?.(-1);
      } else if (status === 'requested') {
        await social.cancelFollowRequest(userId);
        setStatus('none');
      } else {
        const result = await social.follow(userId);
        setStatus(result);
        if (result === 'following') onChange?.(1);
      }
    } catch (err) {
      setError(err instanceof AccountError ? err.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const label =
    status === 'following' ? 'Unfollow' : status === 'requested' ? 'Requested' : 'Follow';
  const name =
    status === 'following'
      ? `Unfollow @${username}`
      : status === 'requested'
        ? `Requested: cancel your request to follow @${username}`
        : `Follow @${username}`;

  return (
    <div className="follow">
      <Button
        variant={status === 'none' || status === undefined ? 'primary' : 'secondary'}
        size="small"
        onClick={act}
        disabled={busy || status === undefined}
        aria-label={name}
      >
        {label}
      </Button>
      {status === 'following' && <span className="follow__status">You follow @{username}</span>}
      {status === 'requested' && <span className="follow__status">Waiting for @{username} to accept</span>}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
