/**
 * Uploads one file to Supabase Storage with progress reports.
 *
 * supabase-js's upload() can't report progress, so this sends the same
 * request (POST /storage/v1/object/<bucket>/<path>) with XMLHttpRequest, whose
 * upload.onprogress can. It uses the signed-in member's own login token; the
 * Storage rules decide whether the upload is allowed, exactly as for supabase-js.
 */

export class UploadError extends Error {
  constructor(
    readonly reason: 'network' | 'too_large' | 'type' | 'not_allowed' | 'exists' | 'server' | 'cancelled',
    message: string,
  ) {
    super(message);
    this.name = 'UploadError';
  }
}

export interface UploadRequest {
  /** e.g. https://abc.supabase.co */
  supabaseUrl: string;
  publishableKey: string;
  accessToken: string;
  bucket: string;
  path: string;
  body: Blob;
  contentType: string;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  /** For tests. */
  createXhr?: () => XMLHttpRequest;
}

/** A random, unguessable file name inside the member's own folder, e.g. <id>/3f9c….webp */
export function mediaPath(userId: string, ext: string): string {
  const rand = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${userId}/${rand}.${ext}`;
}

export function storageObjectUrl(supabaseUrl: string, bucket: string, path: string): string {
  const encoded = path.split('/').map(encodeURIComponent).join('/');
  return `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(bucket)}/${encoded}`;
}

/** Turns a Storage error reply into plain words. */
export function uploadFailure(status: number, responseText: string): UploadError {
  let message = '';
  try {
    const body = JSON.parse(responseText) as { message?: string; error?: string; statusCode?: string };
    message = `${body.error ?? ''} ${body.message ?? ''} ${body.statusCode ?? ''}`.toLowerCase();
  } catch {
    message = responseText.toLowerCase();
  }
  if (status === 413 || message.includes('too large') || message.includes('maximum allowed size') || message.includes('413')) {
    return new UploadError('too_large', 'The file is larger than SociaLite allows.');
  }
  if (status === 415 || message.includes('mime type') || message.includes('invalid_mime_type') || message.includes('415')) {
    return new UploadError('type', 'SociaLite does not accept this type of file.');
  }
  if (status === 409 || message.includes('already exists') || message.includes('duplicate')) {
    return new UploadError('exists', 'A file with this name already exists. Please try again.');
  }
  if (status === 401 || status === 403 || message.includes('row-level security') || message.includes('unauthorized')) {
    return new UploadError('not_allowed', 'The upload was refused. Try signing out and in again.');
  }
  return new UploadError('server', 'The server could not store the file. Please try again.');
}

export function uploadWithProgress(req: UploadRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    if (req.signal?.aborted) return reject(new UploadError('cancelled', 'Upload cancelled.'));
    const xhr = req.createXhr ? req.createXhr() : new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    const done = () => req.signal?.removeEventListener('abort', onAbort);

    xhr.open('POST', storageObjectUrl(req.supabaseUrl, req.bucket, req.path));
    xhr.setRequestHeader('Authorization', `Bearer ${req.accessToken}`);
    xhr.setRequestHeader('apikey', req.publishableKey);
    xhr.setRequestHeader('Content-Type', req.contentType);
    // Files never change (every upload gets a new random name), so browsers may keep them for a year.
    xhr.setRequestHeader('cache-control', 'max-age=31536000');
    xhr.setRequestHeader('x-upsert', 'false');

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) req.onProgress?.(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      done();
      if (xhr.status >= 200 && xhr.status < 300) {
        req.onProgress?.(1);
        resolve();
      } else {
        reject(uploadFailure(xhr.status, xhr.responseText));
      }
    };
    xhr.onerror = () => {
      done();
      reject(new UploadError('network', 'The connection was lost during the upload.'));
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => {
      done();
      reject(new UploadError('cancelled', 'Upload cancelled.'));
    };
    req.signal?.addEventListener('abort', onAbort);
    xhr.send(req.body);
  });
}
