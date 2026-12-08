import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { cleanCommentBody, LIMITS } from '../../../supabase/functions/_shared/rules.ts';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { Comment } from '../../lib/social/api';
import { countLabel } from '../../lib/social/format';
import { useSocial } from '../../lib/social/SocialProvider';
import { usePaged, type Paged } from '../../lib/social/usePaged';
import { Avatar } from '../account/Avatar';
import { Button } from '../Button';
import { Icon } from '../Icon';
import { ReportButton } from '../safety/ReportButton';
import { TextAreaField } from '../Field';
import { EmptyState } from '../States';
import { JoinPrompt } from './JoinPrompt';
import { PagedList } from './PagedList';
import { RichText } from './RichText';
import { TimeStamp } from './TimeStamp';

const message = (err: unknown, fallback: string) => (err instanceof AccountError ? err.message : fallback);

/**
 * A post's comments, oldest first like an old forum thread, with one level of
 * replies under each. `onCountChange` keeps the post's comment count in step.
 */
export function Comments({ postId, onCountChange }: { postId: string; onCountChange: (delta: number) => void }) {
  const social = useSocial()!;
  const { state } = useAccount();
  const member = state.status === 'ready' && !state.account.suspended;
  const list = usePaged(`comments:${postId}`, (cursor) => social.comments(postId, null, cursor));

  return (
    <section className="comments" aria-labelledby="comments-title">
      <h2 className="comments__title" id="comments-title">
        Comments
      </h2>
      <PagedList
        list={list}
        label="Comments"
        loadingLabel="Loading comments…"
        moreLabel="Show more comments"
        empty={<EmptyState title="No comments yet">{member ? 'Start the conversation below.' : undefined}</EmptyState>}
      >
        {(c) => (
          <CommentItem
            key={c.id}
            comment={c}
            list={list}
            onCountChange={onCountChange}
            canReply={member}
          />
        )}
      </PagedList>
      {member ? (
        <CommentForm
          label="Add a comment"
          submitLabel="Comment"
          onSubmit={async (body) => {
            const created = await social.addComment(postId, body, null);
            list.append(created);
            onCountChange(1);
          }}
        />
      ) : state.status === 'ready' ? (
        <p className="muted">This account is suspended, so it can't comment.</p>
      ) : (
        <JoinPrompt action="comment" />
      )}
    </section>
  );
}

function CommentItem({
  comment,
  list,
  onCountChange,
  canReply,
  isReply = false,
  onReplyTo,
}: {
  comment: Comment;
  /** The list this comment is in (top-level comments, or one comment's replies). */
  list: Paged<Comment>;
  onCountChange: (delta: number) => void;
  canReply: boolean;
  isReply?: boolean;
  /** For a reply: answer it in its thread, starting with "@name ". */
  onReplyTo?: (username: string) => void;
}) {
  const social = useSocial()!;
  const { state } = useAccount();
  const mine = state.status === 'ready' && state.userId === comment.author.id;
  const [mode, setMode] = useState<'view' | 'edit' | 'confirm-delete'>('view');
  const [showReplies, setShowReplies] = useState(false);
  const [replyDraft, setReplyDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hearting, setHearting] = useState(false);
  const [joinPrompt, setJoinPrompt] = useState(false);
  const { author } = comment;

  /** Hearts or un-hearts straight away, and puts it back if saving fails. */
  const toggleHeart = async () => {
    if (!canReply) {
      if (state.status === 'ready') setError('This account is suspended.');
      else setJoinPrompt((open) => !open);
      return;
    }
    if (hearting) return;
    const on = !comment.liked_by_me;
    const show = (liked: boolean, delta: number) =>
      list.update(
        (c) => c.id === comment.id,
        (c) => ({ ...c, liked_by_me: liked, like_count: Math.max(0, c.like_count + delta) }),
      );
    setError(null);
    setHearting(true);
    show(on, on ? 1 : -1);
    try {
      if (on) await social.likeComment(comment.id);
      else await social.unlikeComment(comment.id);
    } catch (err) {
      show(!on, on ? -1 : 1);
      setError(message(err, 'Could not save your like. Try again.'));
    } finally {
      setHearting(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await social.deleteComment(comment.id);
      list.remove((c) => c.id === comment.id);
      onCountChange(-(1 + comment.reply_count));
    } catch (err) {
      setError(message(err, 'Could not delete the comment.'));
      setBusy(false);
    }
  };

  const startReply = (prefill = '') => {
    setShowReplies(true);
    setReplyDraft(prefill);
  };

  return (
    <li className={isReply ? 'comment comment--reply' : 'comment'}>
      <article aria-label={`Comment by @${author.username}`}>
        <div className="comment__head">
          <Avatar path={author.avatar_path} name={author.display_name ?? author.username} size={isReply ? 28 : 32} />
          <Link to={`/u/${author.username}`} className="post__author">
            <span className="post__name">{author.display_name ?? `@${author.username}`}</span>
            {author.display_name && <span className="post__username"> @{author.username}</span>}
          </Link>
          <TimeStamp iso={comment.created_at} className="post__time" />
          {comment.edited_at && <span className="post__edited">· edited</span>}
          <button
            type="button"
            className={comment.liked_by_me ? 'action comment__heart action--on' : 'action comment__heart'}
            aria-pressed={comment.liked_by_me}
            aria-expanded={canReply ? undefined : joinPrompt}
            onClick={toggleHeart}
            disabled={hearting}
            aria-label={`${comment.liked_by_me ? 'Unlike' : 'Like'} comment by @${author.username}, ${countLabel(comment.like_count, 'like')}`}
          >
            <Icon name="like" />
            {comment.like_count > 0 && <span aria-hidden="true">{comment.like_count}</span>}
          </button>
        </div>
        {joinPrompt && <JoinPrompt action="like comments" onClose={() => setJoinPrompt(false)} />}

        {mode === 'edit' ? (
          <CommentForm
            label="Edit your comment"
            submitLabel="Save"
            initial={comment.body}
            onCancel={() => setMode('view')}
            onSubmit={async (body) => {
              const { edited_at } = await social.editComment(comment.id, body);
              list.update(
                (c) => c.id === comment.id,
                (c) => ({ ...c, body, edited_at }),
              );
              setMode('view');
            }}
          />
        ) : (
          <RichText text={comment.body} className="comment__body" />
        )}

        {mode !== 'edit' && (
          <div className="comment__actions">
            {canReply && (
              <button
                type="button"
                className="link-button"
                onClick={() => (isReply ? onReplyTo?.(author.username) : startReply())}
              >
                Reply
              </button>
            )}
            {!mine && <ReportButton target="comment" id={comment.id} ownerId={author.id} />}
            {mine &&
              (mode === 'confirm-delete' ? (
                <>
                  <span className="muted">
                    {comment.reply_count > 0
                      ? `Delete this comment and its ${countLabel(comment.reply_count, 'reply', 'replies')}?`
                      : 'Delete this comment?'}
                  </span>
                  <Button size="small" className="button--danger" onClick={remove} disabled={busy}>
                    {busy ? 'Deleting…' : 'Yes, delete'}
                  </Button>
                  <Button size="small" variant="ghost" onClick={() => setMode('view')} disabled={busy}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <button type="button" className="link-button" onClick={() => setMode('edit')}>
                    Edit
                  </button>
                  <button type="button" className="link-button" onClick={() => setMode('confirm-delete')}>
                    Delete
                  </button>
                </>
              ))}
          </div>
        )}
        {error && (
          <p className="field__error" role="alert">
            {error}
          </p>
        )}

        {!isReply && comment.reply_count > 0 && !showReplies && (
          <button type="button" className="link-button comment__toggle" onClick={() => setShowReplies(true)}>
            View {countLabel(comment.reply_count, 'reply', 'replies')}
          </button>
        )}
        {!isReply && showReplies && (
          <Replies
            parent={comment}
            canReply={canReply}
            draft={replyDraft}
            onReplyTo={(username) => setReplyDraft(`@${username} `)}
            onCloseForm={() => setReplyDraft(null)}
            onCountChange={(delta) => {
              list.update(
                (c) => c.id === comment.id,
                (c) => ({ ...c, reply_count: Math.max(0, c.reply_count + delta) }),
              );
              onCountChange(delta);
            }}
          />
        )}
      </article>
    </li>
  );
}

function Replies({
  parent,
  canReply,
  draft,
  onReplyTo,
  onCloseForm,
  onCountChange,
}: {
  parent: Comment;
  canReply: boolean;
  /** null = no reply form open; otherwise its starting text. */
  draft: string | null;
  onReplyTo: (username: string) => void;
  onCloseForm: () => void;
  onCountChange: (delta: number) => void;
}) {
  const social = useSocial()!;
  const list = usePaged(`replies:${parent.id}`, (cursor) => social.comments(parent.post_id, parent.id, cursor));

  return (
    <div className="replies">
      {parent.reply_count > 0 || list.items.length > 0 ? (
        <PagedList list={list} label={`Replies to @${parent.author.username}`} loadingLabel="Loading replies…" moreLabel="Show more replies" empty={null}>
          {(r) => (
            <CommentItem
              key={r.id}
              comment={r}
              list={list}
              onCountChange={onCountChange}
              canReply={canReply}
              isReply
              onReplyTo={onReplyTo}
            />
          )}
        </PagedList>
      ) : null}
      {draft !== null && (
        <CommentForm
          key={draft}
          label={`Reply to @${parent.author.username}`}
          submitLabel="Reply"
          initial={draft}
          autoFocus
          onCancel={onCloseForm}
          onSubmit={async (body) => {
            const created = await social.addComment(parent.post_id, body, parent.id);
            list.append(created);
            onCountChange(1);
            onCloseForm();
          }}
        />
      )}
    </div>
  );
}

function CommentForm({
  label,
  submitLabel,
  initial = '',
  autoFocus,
  onSubmit,
  onCancel,
}: {
  label: string;
  submitLabel: string;
  initial?: string;
  autoFocus?: boolean;
  onSubmit: (body: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState(initial);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = cleanCommentBody(body);
    if (!clean.ok) return setError(clean.error);
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(clean.value!);
      setBody('');
    } catch (err) {
      setError(message(err, 'Could not save the comment. Try again.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="comment-form" onSubmit={submit} noValidate aria-busy={busy}>
      <TextAreaField
        label={label}
        maxChars={LIMITS.comment}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        error={error}
        rows={3}
        disabled={busy}
        autoFocus={autoFocus}
      />
      <div className="form-actions">
        <Button type="submit" variant="primary" size="small" disabled={busy || body.trim() === ''}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
        {onCancel && (
          <Button size="small" variant="ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
