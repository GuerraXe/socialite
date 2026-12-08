import { useEffect, useState } from 'react';
import { ButtonLink, Button } from '../../components/Button';
import { FollowButton } from '../../components/social/FollowButton';
import { MessageButton } from '../../components/inbox/MessageButton';
import { PostList } from '../../components/social/PostList';
import { ProfileHeader } from '../../components/social/ProfileHeader';
import { BlockButton } from '../../components/safety/BlockButton';
import { ReportButton } from '../../components/safety/ReportButton';
import { EmptyState, ErrorState, LoadingState } from '../../components/States';
import { AccountError } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import type { BlockedMember } from '../../lib/safety/api';
import { useSafety } from '../../lib/safety/SafetyProvider';
import { useSocial } from '../../lib/social/SocialProvider';
import { usePaged } from '../../lib/social/usePaged';
import { useProfileLookup } from './useProfileLookup';
import type { PublicProfile } from '../../lib/account/api';
import type { FollowStatus } from '../../lib/social/api';
import { Icon } from '../../components/Icon';

/** A member's whole profile: header, follow or edit button, and their posts. Works without an account. */
export function ProfileView({ username }: { username: string }) {
  const { lookup, retry, adjust } = useProfileLookup(username);

  if (lookup.state === 'unavailable') {
    return <ErrorState title="Profiles are not available">This copy of SociaLite is not connected to Supabase yet.</ErrorState>;
  }
  if (lookup.state === 'loading') return <LoadingState label={`Looking up @${username}…`} />;
  if (lookup.state === 'error') return <ErrorState onRetry={retry}>Could not load this profile.</ErrorState>;
  if (lookup.state === 'missing') return <MissingProfile username={username} onUnblocked={retry} />;
  const { profile } = lookup;
  return (
    <FoundProfile
      profile={profile}
      onFollowChange={(d) => adjust({ follower_count: Math.max(0, profile.follower_count + d) })}
      onBlocked={retry}
    />
  );
}

/**
 * Nobody by that name is visible. If it's someone YOU blocked, say so and
 * offer Unblock. Nothing tells you whether someone has blocked you: that
 * looks the same as an account that doesn't exist.
 */
function MissingProfile({ username, onUnblocked }: { username: string; onUnblocked: () => void }) {
  const { state } = useAccount();
  const safety = useSafety();
  const signedIn = state.status === 'ready';
  const [blocked, setBlocked] = useState<BlockedMember | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!safety || !signedIn) return;
    let live = true;
    safety.blockedProfile(username).then(
      (b) => live && setBlocked(b),
      () => undefined, // Fall back to the ordinary "nobody" message.
    );
    return () => {
      live = false;
    };
  }, [safety, signedIn, username]);

  if (blocked && safety) {
    const unblock = async () => {
      setBusy(true);
      setError(null);
      try {
        await safety.unblock(blocked.id);
        onUnblocked();
      } catch (err) {
        setError(err instanceof AccountError ? err.message : 'Could not unblock. Try again.');
        setBusy(false);
      }
    };
    return (
      <EmptyState
        title={`You blocked @${blocked.username}`}
        action={
          <>
            <Button size="small" onClick={unblock} disabled={busy}>
              {busy ? 'Unblocking…' : `Unblock @${blocked.username}`}
            </Button>
            {error && (
              <p className="field__error" role="alert">
                {error}
              </p>
            )}
          </>
        }
      >
        You can't see each other's posts, and neither of you can follow or message the other. Unblocking doesn't bring
        back follows the block removed.
      </EmptyState>
    );
  }
  return (
    <EmptyState title={`Nobody is called @${username}`}>
      They may have changed their username or deleted their account, or the profile isn't available to you.
    </EmptyState>
  );
}

function FoundProfile({
  profile,
  onFollowChange,
  onBlocked,
}: {
  profile: PublicProfile;
  onFollowChange: (d: 1 | -1) => void;
  onBlocked: () => void;
}) {
  const { state } = useAccount();
  const social = useSocial();
  const own = state.status === 'ready' && state.userId === profile.id;
  const [follow, setFollow] = useState<FollowStatus | null>(null);
  // A private account's posts are for its approved followers. (The database
  // enforces this; the page just explains it instead of showing an empty list.)
  const locked = profile.is_private && !own && follow !== 'following';
  const posts = usePaged(social && !locked ? `profile:${profile.id}:${follow ?? ''}` : null, (cursor) =>
    social!.profilePosts(profile.id, cursor),
  );

  return (
    <div className="stack">
      <ProfileHeader
        profile={profile}
        canSeeContent={!locked}
        actions={
          own ? (
            <ButtonLink to="/settings" size="small">
              Edit profile
            </ButtonLink>
          ) : (
            <div className="profile-actions">
              <MessageButton userId={profile.id} username={profile.username} />
              <FollowButton
                userId={profile.id}
                username={profile.username}
                isPrivate={profile.is_private}
                onChange={onFollowChange}
                onStatus={setFollow}
              />
            </div>
          )
        }
      />
      {!own && state.status === 'ready' && (
        <div className="profile-safety">
          <ReportButton target="profile" id={profile.id} ownerId={profile.id} look="button" />
          <BlockButton userId={profile.id} username={profile.username} onBlocked={onBlocked} />
        </div>
      )}
      <section aria-labelledby="profile-posts-title" className="stack">
        <h2 id="profile-posts-title" className="section-title">
          Posts
        </h2>
        {locked ? (
          <div className="state private-lock" role="note">
            <Icon name="lock" className="state__icon" />
            <p className="state__title">This account is private</p>
            <p className="state__body">
              {follow === 'requested'
                ? `You asked to follow @${profile.username}. You'll see their posts once they accept.`
                : state.status === 'ready'
                  ? `Follow @${profile.username} to see their posts. They'll get a request to accept.`
                  : `Only people @${profile.username} has accepted as followers can see their posts.`}
            </p>
          </div>
        ) : social ? (
          <PostList
            list={posts}
            label={`Posts by @${profile.username}`}
            empty={
              <EmptyState
                title={own ? "You haven't posted yet" : `@${profile.username} hasn't posted yet`}
                action={own ? <ButtonLink to="/new" variant="primary">Write your first post</ButtonLink> : undefined}
              />
            }
          />
        ) : null}
      </section>
    </div>
  );
}
