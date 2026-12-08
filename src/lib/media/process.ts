/**
 * Getting chosen files ready to upload, in the browser.
 *
 * Photos are re-drawn on a canvas and re-encoded as WebP (or JPEG where the
 * browser can't make WebP). That:
 *   - removes ALL hidden metadata, including GPS location and camera details;
 *   - shrinks them to at most 1600 px on the longest side, usually 150–600 KB,
 *     which keeps storage and download costs low;
 *   - means only plain pixels are ever stored: no PNG/GIF/SVG tricks.
 * Animated GIFs become a still picture (their first frame).
 *
 * Video can't be re-encoded in a browser, so it is uploaded as chosen, after
 * checking that the browser can actually play it and that it is short enough.
 * Its metadata (which may include location) is NOT removed; the composer says so.
 */
import { MEDIA_LIMITS } from './limits';

export interface PreparedImage {
  blob: Blob;
  ext: 'webp' | 'jpg';
  mime: 'image/webp' | 'image/jpeg';
  width: number;
  height: number;
}

export interface VideoInfo {
  durationMs: number;
  width: number;
  height: number;
}

/** The size that fits inside max×max, keeping the shape. Never enlarges. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Quality steps tried in turn until the photo is small enough. */
export const QUALITY_STEPS = [0.82, 0.72, 0.6] as const;
/** Aim well below the hard limit; most photos land far under this at the first step. */
export const IMAGE_TARGET_BYTES = 1.5 * 1024 * 1024;

export async function preparePostImage(file: Blob): Promise<PreparedImage> {
  let bitmap: ImageBitmap;
  try {
    // 'from-image' turns the photo upright using its EXIF orientation before the EXIF is dropped.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error("This picture couldn't be opened. It may be damaged, or a type this browser can't read.");
  }
  const { width, height } = fitWithin(bitmap.width, bitmap.height, MEDIA_LIMITS.imageMaxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot process pictures.');
  ctx.fillStyle = '#ffffff'; // transparent areas become white, not black
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const encode = (type: string, quality: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), type, quality));

  let best: PreparedImage | null = null;
  for (const quality of QUALITY_STEPS) {
    let blob = await encode('image/webp', quality);
    let webp = true;
    if (!blob || blob.type !== 'image/webp') {
      blob = await encode('image/jpeg', quality);
      webp = false;
    }
    if (!blob) break;
    best = { blob, ext: webp ? 'webp' : 'jpg', mime: webp ? 'image/webp' : 'image/jpeg', width, height };
    if (blob.size <= IMAGE_TARGET_BYTES) break;
  }
  if (!best) throw new Error('This browser could not convert the picture.');
  if (best.blob.size > MEDIA_LIMITS.imageMaxUploadBytes) throw new Error('That picture is still too large after shrinking.');
  return best;
}

/**
 * Loads just the start of a video to read its length and size. Fails if the
 * browser can't play it, if it has no picture, or if it is too long.
 */
export function probeVideo(file: Blob, timeoutMs = 20_000): Promise<VideoInfo> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (err: Error | null, info?: VideoInfo) => {
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      if (err) reject(err);
      else resolve(info!);
    };
    video.preload = 'metadata';
    video.muted = true;
    const check = () => {
      const durationMs = Math.round(video.duration * 1000);
      if (!Number.isFinite(durationMs) || durationMs <= 0) {
        return finish(new Error("This video's length couldn't be read. Try saving it again as MP4."));
      }
      if (!video.videoWidth || !video.videoHeight) return finish(new Error('This file has sound but no picture.'));
      // Allow half a second of rounding (the database allows the same).
      if (durationMs > MEDIA_LIMITS.videoMaxSeconds * 1000 + 500) {
        return finish(
          new Error(`This video is ${Math.round(durationMs / 1000)} seconds long. Videos can be up to ${MEDIA_LIMITS.videoMaxSeconds} seconds.`),
        );
      }
      finish(null, { durationMs: Math.max(1, durationMs), width: video.videoWidth, height: video.videoHeight });
    };
    video.onloadedmetadata = () => {
      if (video.duration !== Infinity) return check();
      // Videos recorded in a browser (and by some apps) are WebM files that
      // don't store their length up front, so the browser reports "Infinity".
      // Asking it to jump far past the end makes it read the whole file and
      // work out the real length, which it then announces.
      video.ondurationchange = () => {
        if (video.duration !== Infinity) {
          video.ondurationchange = null;
          check();
        }
      };
      video.currentTime = Number.MAX_SAFE_INTEGER;
    };
    video.onerror = () => finish(new Error("This browser can't play this video, so others may not be able to either. Try MP4 (H.264)."));
    timer = setTimeout(() => finish(new Error('Reading the video took too long. Try again.')), timeoutMs);
    video.src = url;
  });
}
