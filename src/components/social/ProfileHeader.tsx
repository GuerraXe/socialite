import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { PublicProfile } from '../../lib/account/api';
import { useAccount } from '../../lib/account/AccountProvider';
import { countLabel } from '../../lib/social/format';
import { Avatar } from '../account/Avatar';
import { Icon } from '../Icon';
import { joinedText } from '../account/ProfileCard';
import { RichText } from './RichText';

/**
 * The top of a profile page: header image, picture, names, bio, join date,
 * and the public counts. `actions` holds Follow or Edit profile.
 */
export function ProfileHeader({
  profile,
  actions,
  canSeeContent = true,
}: {
  profile: PublicProfile;
  actions?: ReactNode;
  /** false for a private account you don't follow: its follow lists stay closed too. */
  canSeeContent?: boolean;
}) {
  const { api, state } = useAccount();
  const own = state.status === 'ready' && state.userId === profile.id;
  // Follow lists can be private (a privacy setting). The counts stay public.
  const listsShown = own || (profile.show_follow_lists !== false && canSeeContent);
  const headerUrl = profile.header_path && api ? api.headerUrl(profile.header_path) : null;
  const base = `/u/${profile.username}`;
  return (
    <section className="panel profile-header" aria-label={`Profile of @${profile.username}`}>
      <div className="profile-header__banner">
        {headerUrl && <img src={headerUrl} alt="" className="profile-header__image" />}
      </div>
      <div className="profile-header__body">
        <div className="profile-header__top">
          <span className="profile-header__avatar">
            <Avatar path={profile.avatar_path} name={profile.display_name ?? profile.username} size={96} />
          </span>
          {actions && <div className="profile-header__actions">{actions}</div>}
        </div>
        {profile.display_name && <p className="profile-header__name">{profile.display_name}</p>}
        <p className={profile.display_name ? 'profile-header__username' : 'profile-header__name'}>
          @{profile.username}
          {profile.is_private && (
            <span className="private-badge">
              <Icon name="lock" />
              Private
            </span>
          )}
        </p>
        {profile.bio && <RichText text={profile.bio} className="profile-header__bio" />}
        <p className="profile-header__meta">{joinedText(profile.created_at)}</p>
        <ul className="profile-header__stats" aria-label="Counts">
          <li>
            <strong>{profile.post_count.toLocaleString('en-US')}</strong> {profile.post_count === 1 ? 'post' : 'posts'}
          </li>
          <li>
            {listsShown ? (
              <Link to={`${base}/followers`}>{countLabel(profile.follower_count, 'follower')}</Link>
            ) : (
              countLabel(profile.follower_count, 'follower')
            )}
          </li>
          <li>
            {listsShown ? (
              <Link to={`${base}/following`}>{profile.following_count.toLocaleString('en-US')} following</Link>
            ) : (
              `${profile.following_count.toLocaleString('en-US')} following`
            )}
          </li>
        </ul>
        {!listsShown && canSeeContent && (
          <p className="profile-header__meta">@{profile.username} keeps their follow lists private.</p>
        )}
      </div>
    </section>
  );
}
