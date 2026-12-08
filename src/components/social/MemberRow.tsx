import { Link } from 'react-router';
import type { MemberSummary } from '../../lib/social/api';
import { countLabel } from '../../lib/social/format';
import { Avatar } from '../account/Avatar';

/** One person in a list: picture, names, a line of bio, and their public counts. */
export function MemberRow({ member, note }: { member: MemberSummary; note?: string }) {
  const profile = `/u/${member.username}`;
  return (
    <li className="member">
      <Link to={profile} className="member__avatar" tabIndex={-1} aria-hidden="true">
        <Avatar path={member.avatar_path} name={member.display_name ?? member.username} size={44} />
      </Link>
      <div className="member__text">
        <Link to={profile} className="member__link">
          {member.display_name ? (
            <>
              <span className="member__name">{member.display_name}</span>{' '}
              <span className="member__username">@{member.username}</span>
            </>
          ) : (
            <span className="member__name">@{member.username}</span>
          )}
        </Link>
        {member.bio && <p className="member__bio">{member.bio}</p>}
        <p className="member__counts">
          {countLabel(member.follower_count, 'follower')} · {countLabel(member.post_count, 'post')}
          {note && <> · {note}</>}
        </p>
      </div>
    </li>
  );
}
