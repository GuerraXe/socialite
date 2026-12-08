import { useId, useState } from 'react';
import { Link } from 'react-router';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { Post } from '../../lib/social/api';
import { countLabel, postShareUrl } from '../../lib/social/format';
import { useSocial } from '../../lib/social/SocialProvider';
import { Button, ButtonLink } from '../Button';
import { Icon } from '../Icon';
import { JoinPrompt } from './JoinPrompt';

/**
 * Like, comment, repost/quote and copy-link buttons under a post. Likes and
 * reposts change on screen straight away, and change back if the server
 * refuses. Guests are asked to create an account instead.
 */
export function PostActions({
  post,
  onChange,
  onRepostUndone,
}: {
  post: Post;
  onChange: (post: Post) => void;
  /** Called after undoing a repost from the card that IS your repost. */
  onRepostUndone?: () => void;
}) {
  const { state } = useAccount();
  const social = useSocial();
  const member = state.status === 'ready' && !state.account.suspended;
  const [joinFor, setJoinFor] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shareState, setShareState] = useState<'idle' | 'copied' | 'manual'>('idle');
  const menuId = useId();
  const shareUrl = postShareUrl(post.id);

  const fail = (err: unknown, fallback: string) => setError(err instanceof AccountError ? err.message : fallback);
  const suspended = state.status === 'ready' && state.account.suspended;
  /** Guests are invited to join; suspended members are told why nothing happens. */
  const blocked = (action: string) => {
    if (suspended) setError('This account is suspended.');
    else setJoinFor(action);
  };

  const toggleLike = async () => {
    if (!member || !social) return blocked('like posts');
    if (busy) return;
    const before = post;
    const liked = !post.liked_by_me;
    setError(null);
    setBusy(true);
    onChange({ ...post, liked_by_me: liked, like_count: Math.max(0, post.like_count + (liked ? 1 : -1)) });
    try {
      if (liked) await social.like(post.id);
      else await social.unlike(post.id);
    } catch (err) {
      onChange(before);
      fail(err, 'Could not save your like. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const doRepost = async (undo: boolean) => {
    if (!social) return;
    const before = post;
    setMenuOpen(false);
    setError(null);
    setBusy(true);
    onChange({ ...post, reposted_by_me: !undo, repost_count: Math.max(0, post.repost_count + (undo ? -1 : 1)) });
    try {
      if (undo) {
        await social.undoRepost(post.id);
        onRepostUndone?.();
      } else {
        await social.repost(post.id);
      }
    } catch (err) {
      onChange(before);
      fail(err, 'Could not repost. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(shareUrl);
      setShareState('copied');
    } catch {
      // No clipboard access (older browser, or permission refused): show the link to copy by hand.
      setShareState('manual');
    }
  };

  return (
    <div className="post__actions-wrap">
      <div className="post__actions" role="group" aria-label="Post actions">
        <button
          type="button"
          className={post.liked_by_me ? 'action action--on' : 'action'}
          aria-pressed={post.liked_by_me}
          onClick={toggleLike}
          disabled={busy}
          aria-label={`${post.liked_by_me ? 'Unlike' : 'Like'}, ${countLabel(post.like_count, 'like')}`}
        >
          <Icon name="like" /> <span aria-hidden="true">{post.like_count}</span>
        </button>
        <Link className="action" to={`/p/${post.id}`} aria-label={`Comments, ${countLabel(post.comment_count, 'comment')}`}>
          <Icon name="comment" /> <span aria-hidden="true">{post.comment_count}</span>
        </Link>
        <button
          type="button"
          className={post.reposted_by_me ? 'action action--on' : 'action'}
          aria-expanded={menuOpen}
          aria-controls={menuId}
          onClick={() => (member ? setMenuOpen((o) => !o) : blocked('repost'))}
          disabled={busy}
          aria-label={`Repost, ${countLabel(post.repost_count, 'repost')}`}
        >
          <Icon name="repost" /> <span aria-hidden="true">{post.repost_count}</span>
        </button>
        <button type="button" className="action" onClick={copyLink} aria-label="Copy link to this post">
          <Icon name="link" /> <span className="action__text">{shareState === 'copied' ? 'Copied' : 'Link'}</span>
        </button>
      </div>

      {menuOpen && (
        <div className="post__menu" id={menuId}>
          {post.reposted_by_me ? (
            <Button size="small" onClick={() => doRepost(true)}>
              Undo repost
            </Button>
          ) : (
            <>
              <Button size="small" variant="primary" onClick={() => doRepost(false)}>
                Repost
              </Button>
              <ButtonLink size="small" to={`/new?quote=${encodeURIComponent(post.id)}`}>
                Quote with your own words
              </ButtonLink>
            </>
          )}
          <Button size="small" variant="ghost" onClick={() => setMenuOpen(false)}>
            Cancel
          </Button>
        </div>
      )}

      {shareState === 'copied' && (
        <p className="visually-hidden" role="status">
          Link copied.
        </p>
      )}
      {shareState === 'manual' && (
        <div className="post__share">
          <label className="field__hint" htmlFor={`${menuId}-share`}>
            Copy this link to share the post. Anyone can open it, with or without an account.
          </label>
          <input
            id={`${menuId}-share`}
            className="input"
            readOnly
            value={shareUrl}
            onFocus={(e) => e.currentTarget.select()}
            autoFocus
          />
        </div>
      )}

      {joinFor && <JoinPrompt action={joinFor} onClose={() => setJoinFor(null)} />}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
