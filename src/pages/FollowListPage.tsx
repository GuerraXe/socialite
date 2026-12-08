import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { normalizeUsername, usernameFormatError } from '../../supabase/functions/_shared/rules.ts';
import { PageHeader } from '../components/PageHeader';
import { LinkTabs } from '../components/social/LinkTabs';
import { MemberRow } from '../components/social/MemberRow';
import { PagedList } from '../components/social/PagedList';
import { EmptyState, ErrorState, LoadingState } from '../components/States';
import { useAccount } from '../lib/account/AccountProvider';
import { useSocial } from '../lib/social/SocialProvider';
import { usePaged } from '../lib/social/usePaged';
import { useProfileLookup } from './profile/useProfileLookup';

/** #/u/<username>/followers and #/u/<username>/following. Public, newest follow first. */
export function FollowListPage({ kind }: { kind: 'followers' | 'following' }) {
  const { username: raw = '' } = useParams();
  const username = normalizeUsername(raw);
  const valid = !usernameFormatError(username);
  const social = useSocial();
  const { state } = useAccount();
  const { lookup, retry } = useProfileLookup(username, valid);
  const own = lookup.state === 'found' && state.status === 'ready' && state.userId === lookup.profile.id;
  const userId = lookup.state === 'found' ? lookup.profile.id : null;
  const isPrivate = lookup.state === 'found' && lookup.profile.is_private && !own;
  const me = state.status === 'ready' ? state.userId : null;
  // A private account's lists are for its approved followers: check before loading.
  const [approved, setApproved] = useState<boolean | null>(null);
  useEffect(() => {
    if (!isPrivate || !social || !userId) return;
    if (!me) {
      setApproved(false);
      return;
    }
    let live = true;
    social.followStatus(me, userId).then(
      (s) => live && setApproved(s === 'following'),
      () => live && setApproved(false),
    );
    return () => {
      live = false;
    };
  }, [isPrivate, social, userId, me]);
  const locked = isPrivate && approved !== true;
  const list = usePaged(social && userId && !locked ? `${kind}:${userId}` : null, (cursor) =>
    kind === 'followers' ? social!.followers(userId!, cursor) : social!.following(userId!, cursor),
  );
  const title = kind === 'followers' ? `People following @${username}` : `People @${username} follows`;

  return (
    <>
      <PageHeader title={title} intro="Most recent first." />
      {!valid ? (
        <ErrorState title="That isn't a valid username" />
      ) : lookup.state === 'unavailable' || !social ? (
        <ErrorState title="Not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>
      ) : lookup.state === 'loading' ? (
        <LoadingState label={`Looking up @${username}…`} />
      ) : lookup.state === 'error' ? (
        <ErrorState onRetry={retry}>Could not load this list.</ErrorState>
      ) : lookup.state === 'missing' ? (
        <EmptyState title={`Nobody is called @${username}`} />
      ) : locked ? (
        approved === null ? (
          <LoadingState label={`Looking up @${username}…`} />
        ) : (
          <EmptyState title={`@${username} is a private account`}>
            Only people they've accepted as followers can see who they follow and who follows them. Their counts stay
            public.
          </EmptyState>
        )
      ) : lookup.profile.show_follow_lists === false && !own ? (
        <EmptyState title={`@${username} keeps their follow lists private`}>
          Only they can see who they follow and who follows them. Their counts stay public.
        </EmptyState>
      ) : (
        <div className="stack">
          <LinkTabs
            label="Followers or following"
            current={kind}
            tabs={[
              { id: 'followers', to: `/u/${username}/followers`, label: 'Followers' },
              { id: 'following', to: `/u/${username}/following`, label: 'Following' },
            ]}
          />
          <PagedList
            list={list}
            label={title}
            loadingLabel="Loading people…"
            moreLabel="Show more"
            empty={
              <EmptyState title={kind === 'followers' ? 'No followers yet' : `@${username} isn't following anyone yet`} />
            }
          >
            {(m) => <MemberRow key={m.id} member={m} />}
          </PagedList>
        </div>
      )}
    </>
  );
}
