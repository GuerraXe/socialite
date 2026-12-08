import type { PostMedia } from '../../lib/social/api';
import { formatDuration } from '../../lib/media/limits';
import { useSocial } from '../../lib/social/SocialProvider';

/**
 * A post's photos (1–4, in a tidy grid) or its video. Photos keep their
 * width/height so the page doesn't jump while they load, load lazily, and
 * open full size in a new tab. Video never autoplays.
 */
export function MediaGrid({ media, compact = false }: { media: PostMedia[]; compact?: boolean }) {
  const social = useSocial();
  if (!social || media.length === 0) return null;

  const video = media.find((m) => m.kind === 'video');
  if (video) {
    return (
      <div className={compact ? 'media media--compact' : 'media'}>
        <video
          className="media__video"
          src={social.mediaUrl(video.path)}
          width={video.width}
          height={video.height}
          controls
          preload="metadata"
          playsInline
          aria-label={video.duration_ms ? `Video, ${formatDuration(video.duration_ms)}` : 'Video'}
        />
      </div>
    );
  }

  const images = media.filter((m) => m.kind === 'image');
  return (
    <div className={`media media-grid media-grid--${images.length}${compact ? ' media--compact' : ''}`}>
      {images.map((m, i) => {
        const url = social.mediaUrl(m.path);
        const alt = m.alt_text ?? (images.length > 1 ? `Photo ${i + 1} of ${images.length}` : 'Photo');
        return (
          <a key={m.id} className="media-grid__item" href={url} target="_blank" rel="noopener noreferrer">
            <img
              src={url}
              alt={alt}
              width={m.width}
              height={m.height}
              loading="lazy"
              decoding="async"
            />
            <span className="visually-hidden"> (opens the full-size photo)</span>
          </a>
        );
      })}
    </div>
  );
}
