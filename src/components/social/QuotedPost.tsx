import { Link } from 'react-router';
import type { Post } from '../../lib/social/api';
import { Avatar } from '../account/Avatar';
import { MediaGrid } from './MediaGrid';
import { RichText } from './RichText';
import { TimeStamp } from './TimeStamp';

/** The post being quoted, shown small inside the quoting post. null = it has been deleted. */
export function QuotedPost({ post }: { post: Post | null }) {
  if (!post) {
    return (
      <div className="quoted quoted--gone">
        <p className="muted">The quoted post is no longer available.</p>
      </div>
    );
  }
  const { author } = post;
  return (
    <div className="quoted">
      <div className="quoted__head">
        <Avatar path={author.avatar_path} name={author.display_name ?? author.username} size={24} />
        <span className="post__name">{author.display_name ?? `@${author.username}`}</span>
        {author.display_name && <span className="post__username">@{author.username}</span>}
        <TimeStamp iso={post.created_at} className="post__time" />
      </div>
      {post.body && <RichText text={post.body} className="quoted__body" />}
      <MediaGrid media={post.media} compact />
      <Link to={`/p/${post.id}`} className="quoted__open">
        Open the quoted post
      </Link>
    </div>
  );
}
