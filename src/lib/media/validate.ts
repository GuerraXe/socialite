/**
 * Decides which chosen files can go into a post, before anything is processed
 * or uploaded, with a plain-words reason for every refusal.
 */
import { formatBytes, MEDIA_LIMITS } from './limits';
import type { SniffedType } from './sniff';

export type MediaKind = 'image' | 'video';

export interface Candidate {
  name: string;
  size: number;
  /** What the file really is, from its first bytes (sniffType). */
  sniffed: SniffedType | null;
}

export type Classified = { ok: true; kind: MediaKind; type: SniffedType } | { ok: false; error: string };

const IMAGE_TYPES: readonly string[] = MEDIA_LIMITS.imageInputTypes;
const VIDEO_TYPES: readonly string[] = MEDIA_LIMITS.videoTypes;

/** Checks one file on its own: a type we can use, and not too large. */
export function classifyFile(c: Candidate): Classified {
  const name = `"${c.name}"`;
  if (c.sniffed === 'image/heic') {
    return {
      ok: false,
      error: `${name} is an HEIC photo, which most browsers can't open. On an iPhone, choose Settings → Camera → Formats → Most Compatible, or share the photo as a JPEG.`,
    };
  }
  if (c.sniffed === 'video/quicktime') {
    return { ok: false, error: `${name} is a QuickTime (.mov) video, which many browsers can't play. Save or export it as MP4 first.` };
  }
  if (c.sniffed && IMAGE_TYPES.includes(c.sniffed)) {
    if (c.size > MEDIA_LIMITS.imageMaxInputBytes) {
      return { ok: false, error: `${name} is ${formatBytes(c.size)}. Photos can be up to ${formatBytes(MEDIA_LIMITS.imageMaxInputBytes)}.` };
    }
    return { ok: true, kind: 'image', type: c.sniffed };
  }
  if (c.sniffed && VIDEO_TYPES.includes(c.sniffed)) {
    if (c.size > MEDIA_LIMITS.videoMaxBytes) {
      return {
        ok: false,
        error: `${name} is ${formatBytes(c.size)}. Videos can be up to ${formatBytes(MEDIA_LIMITS.videoMaxBytes)} (about 20 seconds of 1080p phone video). Trim it or record at a lower quality.`,
      };
    }
    return { ok: true, kind: 'video', type: c.sniffed };
  }
  return {
    ok: false,
    error: `${name} isn't a photo or video SociaLite can use. Choose JPEG, PNG, WebP or GIF photos, or one MP4 or WebM video.`,
  };
}

export interface SelectionPlan {
  /** Indexes (into `incoming`) of the files to add, with what they are. */
  accepted: { index: number; kind: MediaKind; type: SniffedType }[];
  errors: string[];
}

/**
 * Adds newly chosen files to what the post already has, keeping the rules:
 * up to 4 photos, or 1 video, never both. Files that don't fit are refused
 * with a reason; the rest are still accepted.
 */
export function planSelection(current: readonly { kind: MediaKind }[], incoming: readonly Candidate[]): SelectionPlan {
  let images = current.filter((m) => m.kind === 'image').length;
  let videos = current.filter((m) => m.kind === 'video').length;
  const accepted: SelectionPlan['accepted'] = [];
  const errors: string[] = [];
  let mixRefused = false;
  let imagesRefused = 0;

  incoming.forEach((c, index) => {
    const result = classifyFile(c);
    if (!result.ok) return errors.push(result.error);
    if ((result.kind === 'image' && videos > 0) || (result.kind === 'video' && (images > 0 || videos > 0))) {
      mixRefused = true;
      return;
    }
    if (result.kind === 'image' && images >= MEDIA_LIMITS.maxImages) {
      imagesRefused++;
      return;
    }
    if (result.kind === 'image') images++;
    else videos++;
    accepted.push({ index, kind: result.kind, type: result.type });
  });

  if (imagesRefused) {
    errors.push(
      `A post can have up to ${MEDIA_LIMITS.maxImages} photos, so ${imagesRefused === 1 ? '1 photo was' : `${imagesRefused} photos were`} left out.`,
    );
  }
  if (mixRefused) errors.push('A post can have up to 4 photos or 1 video, not both.');
  return { accepted, errors };
}
