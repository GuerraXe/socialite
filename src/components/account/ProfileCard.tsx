import type { PublicProfile } from '../../lib/account/api';
import { Avatar } from './Avatar';

export function joinedText(iso: string): string {
  return `Joined ${new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}`;
}

/** The top of a profile page: picture, names, bio, join date. Bio text is shown as plain text, never HTML. */
export function ProfileCard({ profile }: { profile: PublicProfile }) {
  return (
    <section className="panel profile" aria-label={`Profile of @${profile.username}`}>
      <div className="panel__body profile-card">
        <Avatar path={profile.avatar_path} name={profile.display_name ?? profile.username} size={88} />
        <div className="profile-card__text">
          {profile.display_name && <p className="profile-card__name">{profile.display_name}</p>}
          <p className={profile.display_name ? 'muted' : 'profile-card__name'}>@{profile.username}</p>
          {profile.bio && <p className="profile-card__bio">{profile.bio}</p>}
          <p className="muted profile-card__meta">{joinedText(profile.created_at)}</p>
        </div>
      </div>
    </section>
  );
}
