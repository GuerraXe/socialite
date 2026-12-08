/**
 * Profile pictures and header images are re-drawn in the browser before
 * upload: centre-cropped to their shape, shrunk and re-encoded. Re-encoding
 * drops all hidden metadata, including GPS location (EXIF), and keeps files
 * far below the buckets' size limits (avatars 2 MB, headers 3 MB).
 */

export const AVATAR_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const AVATAR_MAX_INPUT_BYTES = 15 * 1024 * 1024;
export const AVATAR_MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const AVATAR_SIZE = 400;
/** Header images are a 3:1 banner. */
export const HEADER_WIDTH = 1500;
export const HEADER_HEIGHT = 500;
export const HEADER_MAX_UPLOAD_BYTES = 3 * 1024 * 1024;

export function avatarFileProblem(file: { type: string; size: number }): string | null {
  if (!AVATAR_INPUT_TYPES.includes(file.type)) return 'Choose a JPEG, PNG, WebP or GIF picture.';
  if (file.size > AVATAR_MAX_INPUT_BYTES) return 'That picture is over 15 MB. Choose a smaller one.';
  return null;
}

export interface PreparedImage {
  blob: Blob;
  ext: 'webp' | 'jpg';
}
export type PreparedAvatar = PreparedImage;

/** The largest centred rectangle of the source with the target's shape. */
export function centreCrop(srcW: number, srcH: number, outW: number, outH: number) {
  const scale = Math.min(srcW / outW, srcH / outH);
  const w = outW * scale;
  const h = outH * scale;
  return { x: (srcW - w) / 2, y: (srcH - h) / 2, w, h };
}

/** Centre-crops to outW×outH, re-encodes (WebP, or JPEG where WebP encoding is unsupported). */
async function prepareImage(file: Blob, outW: number, outH: number, maxBytes: number): Promise<PreparedImage> {
  const bitmap = await createImageBitmap(file);
  const crop = centreCrop(bitmap.width, bitmap.height, outW, outH);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot process pictures.');
  ctx.fillStyle = '#ffffff'; // transparent PNGs become white, not black, as JPEG
  ctx.fillRect(0, 0, outW, outH);
  ctx.drawImage(bitmap, crop.x, crop.y, crop.w, crop.h, 0, 0, outW, outH);
  bitmap.close();

  const encode = (type: string) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), type, 0.85));
  let blob = await encode('image/webp');
  let ext: PreparedImage['ext'] = 'webp';
  if (!blob || blob.type !== 'image/webp') {
    blob = await encode('image/jpeg');
    ext = 'jpg';
  }
  if (!blob) throw new Error('This browser could not convert the picture.');
  if (blob.size > maxBytes) throw new Error('That picture is still too large after shrinking.');
  return { blob, ext };
}

/** A square profile picture. */
export function prepareAvatar(file: Blob): Promise<PreparedImage> {
  return prepareImage(file, AVATAR_SIZE, AVATAR_SIZE, AVATAR_MAX_UPLOAD_BYTES);
}

/** A 3:1 header banner. */
export function prepareHeader(file: Blob): Promise<PreparedImage> {
  return prepareImage(file, HEADER_WIDTH, HEADER_HEIGHT, HEADER_MAX_UPLOAD_BYTES);
}

/** A random, unguessable file name inside the user's own folder. */
export function avatarPath(userId: string, ext: PreparedImage['ext']): string {
  const rand = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${userId}/${rand}.${ext}`;
}
