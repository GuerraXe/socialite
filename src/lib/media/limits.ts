/**
 * Limits for photos and video in posts. The database enforces the same
 * numbers (supabase/migrations/20261208120000_media_interactions.sql), and
 * src/test/db/media-parity.db.test.ts fails if the two drift apart.
 *
 * They exist to keep SociaLite inside the Supabase Free plan: 1 GB of file
 * storage and 5 GB of downloads a month (ARCHITECTURE.md §6).
 */
const MB = 1024 * 1024;

export const MEDIA_LIMITS = {
  /** Photos per post. A post has photos OR one video, never both. */
  maxImages: 4,
  maxVideos: 1,

  /** Photo files people may choose. They are always re-encoded before upload. */
  imageInputTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
  /** Largest photo file accepted for processing (phone photos are 2–15 MB). */
  imageMaxInputBytes: 25 * MB,
  /** Photos are shrunk to fit inside this many pixels on their longest side. */
  imageMaxEdge: 1600,
  /** The re-encoded photo must end up under this. In practice it is 150–600 KB. */
  imageMaxUploadBytes: 5 * MB,

  /** Video is uploaded as-is (browsers can't re-encode it), so only these playable types. */
  videoTypes: ['video/mp4', 'video/webm'],
  videoMaxBytes: 45 * MB,
  videoMaxSeconds: 60,

  /** Storage-cost limits per member, over any 24 hours. */
  imagesPerDay: 60,
  videosPerDay: 3,

  /** What the post-media bucket accepts: only what the website produces. */
  bucketTypes: ['image/webp', 'image/jpeg', 'video/mp4', 'video/webm'],
  bucketMaxBytes: 45 * MB,
} as const;

/** "4.5 MB", "820 KB". */
export function formatBytes(bytes: number): string {
  if (bytes >= MB) return `${(bytes / MB).toFixed(bytes >= 10 * MB ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** "0:07", "1:00". */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
