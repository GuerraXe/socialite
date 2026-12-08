import { useEffect, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Comments } from '../components/social/Comments';
import { PostCard } from '../components/social/PostCard';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { ButtonLink } from '../components/Button';
import type { Post } from '../lib/social/api';
import { useAccount } from '../lib/account/AccountProvider';
import { useSocial } from '../lib/social/SocialProvider';
import { usePageTitle } from '../lib/usePageTitle';

/**
 * One post and its comments, at #/p/<id>. This is the link people share; it
 * works for everyone, with or without an account.
 */
export function PostPage() {
  const { postId = '' } = useParams();
  const social = useSocial();
  const { state } = useAccount();
  const navigate = useNavigate();
  const [post, setPost] = useState<Post | null | 'loading' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  usePageTitle(post && typeof post === 'object' ? `Post by @${post.author.username}` : 'Post');

  useEffect(() => {
    if (!social) return;
    let live = true;
    setPost('loading');
    social.getPost(postId).then(
      (p) => live && setPost(p),
      () => live && setPost('error'),
    );
    return () => {
      live = false;
    };
  }, [social, postId, attempt]);

  let content;
  if (!social) {
    content = <ErrorState title="Posts are not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>;
  } else if (post === 'loading' || state.status === 'loading') {
    // Also wait for the sign-in check, so a member never sees the guest buttons flash first.
    content = <LoadingState label="Loading the post…" />;
  } else if (post === 'error') {
    content = (
      <ErrorState onRetry={() => setAttempt((a) => a + 1)} title="Could not load this post">
        Check your connection and try again.
      </ErrorState>
    );
  } else if (!post || (post.is_repost && !post.original)) {
    content = (
      <EmptyState title="This post isn't here" action={<ButtonLink to="/">Go to Home</ButtonLink>}>
        It may have been deleted, or the link may be wrong.
      </EmptyState>
    );
  } else if (post.is_repost && post.original) {
    // A plain repost's page is the original post's page.
    return <Navigate to={`/p/${post.original.id}`} replace />;
  } else {
    content = (
      <>
        <PostCard
          key={post.id}
          post={post}
          standalone
          onChange={setPost}
          onDeleted={() => navigate('/', { state: { deleted: true } })}
        />
        <Comments
          key={`c-${post.id}`}
          postId={post.id}
          onCountChange={(delta) =>
            setPost((p) => (p && typeof p === 'object' ? { ...p, comment_count: Math.max(0, p.comment_count + delta) } : p))
          }
        />
      </>
    );
  }

  return (
    <>
      <PageHeader title="Post" />
      <div className="stack">{content}</div>
    </>
  );
}
