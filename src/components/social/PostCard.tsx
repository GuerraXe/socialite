import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { cleanPostBody, LIMITS } from '../../../supabase/functions/_shared/rules.ts';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { Post } from '../../lib/social/api';
import { useSocial } from '../../lib/social/SocialProvider';
import { Avatar } from '../account/Avatar';
import { Button } from '../Button';
import { TextAreaField } from '../Field';
import { Icon } from '../Icon';
import { ReportButton } from '../safety/ReportButton';
import { MediaGrid } from './MediaGrid';
import { PostActions } from './PostActions';
import { QuotedPost } from './QuotedPost';
import { RichText } from './RichText';
import { TimeStamp } from './TimeStamp';

const errorMessage = (err: unknown, fallback: string) => (err instanceof AccountError ? err.message : fallback);

/**
 * One post: author, time, words, photos or video, a quoted post, and the
 * actions (like, comment, repost, share; edit and delete for the author;
 * report for other signed-in members).
 *
 * A plain repost shows the original post with a "… reposted" line above it,
 * and its buttons act on the original.
 *
 * In a feed the card keeps its own state; on a post's own page the page owns
 * it (pass `onChange`) so the comment count stays in step.
 */
export function PostCard({
  post,
  onDeleted,
  onChange,
  standalone = false,
}: {
  post: Post;
  /** Called with this card's post id after it is deleted (or, for your plain repost, undone). */
  onDeleted?: (id: string) => void;
  onChange?: (post: Post) => void;
  /** On the post's own page: bigger text, no "open" link on the time. */
  standalone?: boolean;
}) {
  const { state } = useAccount();
  const [own, setOwn] = useState(post);
  const outer = onChange ? post : own;
  const setOuter = (p: Post) => (onChange ? onChange(p) : setOwn(p));

  const repostedBy = outer.is_repost ? outer.author : null;
  const shown = outer.is_repost ? outer.original : outer;
  const setShown = (p: Post) => setOuter(outer.is_repost ? { ...outer, original: p } : p);

  const myId = state.status === 'ready' ? state.userId : null;
  const Tag = standalone ? 'div' : 'li';

  if (!shown) {
    return (
      <Tag className="post">
        <p className="muted">This post is no longer available.</p>
      </Tag>
    );
  }

  return (
    <Tag className={standalone ? 'post post--standalone' : 'post'}>
      <article aria-label={`Post by @${shown.author.username}`}>
        {repostedBy && (
          <p className="post__context">
            <Icon name="repost" />{' '}
            {repostedBy.id === myId ? (
              'You reposted'
            ) : (
              <>
                <Link to={`/u/${repostedBy.username}`}>{repostedBy.display_name ?? `@${repostedBy.username}`}</Link> reposted
              </>
            )}
          </p>
        )}
        <PostBody
          post={shown}
          mine={shown.author.id === myId}
          standalone={standalone}
          onChange={setShown}
          onDeleted={() => onDeleted?.(outer.id)}
          onRepostUndone={repostedBy && repostedBy.id === myId ? () => onDeleted?.(outer.id) : undefined}
        />
      </article>
    </Tag>
  );
}

function PostBody({
  post,
  mine,
  standalone,
  onChange,
  onDeleted,
  onRepostUndone,
}: {
  post: Post;
  mine: boolean;
  standalone: boolean;
  onChange: (post: Post) => void;
  onDeleted: () => void;
  onRepostUndone?: () => void;
}) {
  const social = useSocial();
  const { state } = useAccount();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { author } = post;
  const profile = `/u/${author.username}`;

  const remove = async () => {
    if (!social) return;
    setBusy(true);
    setError(null);
    try {
      await social.deletePost(post.id);
      onDeleted();
    } catch (err) {
      setError(errorMessage(err, 'Could not delete the post.'));
      setBusy(false);
    }
  };

  return (
    <>
      <div className="post__head">
        <Link to={profile} className="post__avatar" tabIndex={-1} aria-hidden="true">
          <Avatar path={author.avatar_path} name={author.display_name ?? author.username} size={44} />
        </Link>
        <div className="post__who">
          <Link to={profile} className="post__author">
            {author.display_name ? (
              <>
                <span className="post__name">{author.display_name}</span>{' '}
                <span className="post__username">@{author.username}</span>
              </>
            ) : (
              <span className="post__name">@{author.username}</span>
            )}
          </Link>
          {standalone ? (
            <TimeStamp iso={post.created_at} className="post__time" />
          ) : (
            <Link to={`/p/${post.id}`} className="post__time-link">
              <TimeStamp iso={post.created_at} className="post__time" />
              <span className="visually-hidden"> (open this post)</span>
            </Link>
          )}
          {post.edited_at && (
            <span className="post__edited" title={`Edited`}>
              · edited
            </span>
          )}
        </div>
      </div>

      {editing ? (
        <EditPostForm
          post={post}
          onCancel={() => setEditing(false)}
          onSaved={(body, edited_at) => {
            onChange({ ...post, body, edited_at });
            setEditing(false);
          }}
        />
      ) : (
        post.body && <RichText text={post.body} className={standalone ? 'post__body post__body--large' : 'post__body'} />
      )}

      <MediaGrid media={post.media} />

      {post.repost_of_id && <QuotedPost post={post.original} />}

      <PostActions post={post} onChange={onChange} onRepostUndone={onRepostUndone} />

      {mine && !editing && (
        <div className="post__owner">
          {confirming ? (
            <>
              <span className="muted">Delete this post for good?</span>
              <Button size="small" className="button--danger" onClick={remove} disabled={busy}>
                {busy ? 'Deleting…' : 'Yes, delete'}
              </Button>
              <Button size="small" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button size="small" variant="ghost" onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button size="small" variant="ghost" onClick={() => setConfirming(true)}>
                Delete
              </Button>
            </>
          )}
        </div>
      )}
      {!mine && state.status === 'ready' && (
        <div className="post__owner">
          <ReportButton target="post" id={post.id} ownerId={author.id} look="button" />
        </div>
      )}
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function EditPostForm({
  post,
  onCancel,
  onSaved,
}: {
  post: Post;
  onCancel: () => void;
  onSaved: (body: string, editedAt: string | null) => void;
}) {
  const social = useSocial();
  const [body, setBody] = useState(post.body);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const hasMedia = post.media.length > 0;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!social) return;
    let next = '';
    if (body.trim() !== '' || !hasMedia) {
      const clean = cleanPostBody(body);
      if (!clean.ok) return setError(clean.error);
      next = clean.value!;
    }
    setBusy(true);
    setError(undefined);
    try {
      const { edited_at } = await social.editPost(post.id, next);
      onSaved(next, edited_at);
    } catch (err) {
      setError(errorMessage(err, 'Could not save your changes. Try again.'));
      setBusy(false);
    }
  };

  return (
    <form className="post__edit" onSubmit={onSubmit} noValidate aria-busy={busy}>
      <TextAreaField
        label="Edit your post"
        hint={hasMedia ? 'Photos and video stay as they are. Posts show that they were edited.' : 'Posts show that they were edited.'}
        maxChars={LIMITS.post}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        error={error}
        rows={4}
        disabled={busy}
        autoFocus
      />
      <div className="form-actions">
        <Button type="submit" variant="primary" size="small" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button size="small" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
