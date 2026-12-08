import { Link, useLocation, useSearchParams } from 'react-router';
import { ButtonLink } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { LinkTabs } from '../components/social/LinkTabs';
import { PostList } from '../components/social/PostList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useAccount } from '../lib/account/AccountProvider';
import { useSocial } from '../lib/social/SocialProvider';
import { usePaged } from '../lib/social/usePaged';

/**
 * Home: posts from people you follow plus your own, strictly newest first.
 * "Everyone" shows all public posts instead. Guests see Everyone.
 */
export function HomePage() {
  const { state } = useAccount();
  const social = useSocial();
  const location = useLocation();
  const [params] = useSearchParams();
  const member = state.status === 'ready';
  const view = member && params.get('view') !== 'everyone' ? 'following' : 'everyone';
  const flash = location.state as { posted?: boolean; deleted?: boolean } | null;
  const posted = flash?.posted === true;
  const deleted = flash?.deleted === true;

  const ready = social !== null && state.status !== 'loading';
  const key = ready ? `${view}:${member ? state.userId : 'guest'}` : null;
  const feed = usePaged(key, (cursor) => (view === 'following' ? social!.homeFeed(cursor) : social!.publicFeed(cursor)));

  return (
    <>
      <PageHeader
        title="Home"
        intro={
          view === 'following'
            ? 'Posts from people you follow, and your own. Newest first, nothing else.'
            : "Everyone's posts, newest first. No ranking, no ads."
        }
      >
        {member && (
          <ButtonLink to="/new" variant="primary" size="small" className="page-header__action">
            Write a post
          </ButtonLink>
        )}
      </PageHeader>
      <div className="stack">
        {posted && (
          <p className="notice notice--success" role="status">
            Your post is published.
          </p>
        )}
        {deleted && (
          <p className="notice notice--success" role="status">
            Your post was deleted.
          </p>
        )}
        {!social ? (
          <ErrorState title="Posts are not available">
            This copy of SociaLite is not connected to Supabase yet, so there are no posts to show. See the README,
            section 2.
          </ErrorState>
        ) : state.status === 'loading' ? (
          <LoadingState label="Checking whether you're signed in…" />
        ) : (
          <>
            {member ? (
              <LinkTabs
                label="Which posts"
                current={view}
                tabs={[
                  { id: 'following', to: '/', label: 'Following' },
                  { id: 'everyone', to: '/?view=everyone', label: 'Everyone' },
                ]}
              />
            ) : (
              <p className="notice" role="note">
                <span>
                  You're browsing as a guest, so this shows everyone's posts.{' '}
                  <Link to="/account">Create an account</Link> to follow people and get your own feed.
                </span>
              </p>
            )}
            <PostList
              list={feed}
              label={view === 'following' ? 'Your feed' : 'All posts'}
              empty={
                view === 'following' ? (
                  <EmptyState
                    title="Your feed is empty"
                    action={<ButtonLink to="/explore?tab=people" variant="primary">Find people to follow</ButtonLink>}
                  >
                    It shows posts from people you follow, and your own. Follow someone, or write your first post.
                  </EmptyState>
                ) : (
                  <EmptyState title="No posts yet">Nobody has posted on SociaLite yet.</EmptyState>
                )
              }
            />
          </>
        )}
      </div>
    </>
  );
}
