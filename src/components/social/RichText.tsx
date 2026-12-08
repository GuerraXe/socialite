import { Link } from 'react-router';
import { splitText } from '../../lib/social/format';

/** The Explore page searching posts for a hashtag. */
export const tagSearchPath = (tag: string) => `/explore?tab=search&q=${encodeURIComponent(`#${tag}`)}`;

/**
 * Plain text with web addresses, @mentions and #hashtags turned into links. Nothing is
 * ever rendered as HTML: every piece is a React text node or a plain <a>.
 */
export function RichText({ text, className }: { text: string; className?: string }) {
  return (
    <p className={className}>
      {splitText(text).map((piece, i) =>
        piece.kind === 'link' ? (
          <a key={i} href={piece.href} target="_blank" rel="noopener noreferrer nofollow ugc">
            {piece.text}
          </a>
        ) : piece.kind === 'mention' ? (
          <Link key={i} to={`/u/${piece.username}`}>
            {piece.text}
          </Link>
        ) : piece.kind === 'tag' ? (
          <Link key={i} to={tagSearchPath(piece.tag)}>
            {piece.text}
          </Link>
        ) : (
          piece.text
        ),
      )}
    </p>
  );
}
