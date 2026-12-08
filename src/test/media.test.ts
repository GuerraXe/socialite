/**
 * The media pipeline's pure parts: recognising files by their bytes, the
 * post rules for choosing files, resize maths, upload requests (progress,
 * failures, cancelling) and share links.
 */
import { vi } from 'vitest';
import { cleanAltText, cleanCommentBody } from '../../supabase/functions/_shared/rules.ts';
import { formatBytes, formatDuration, MEDIA_LIMITS } from '../lib/media/limits';
import { fitWithin, probeVideo } from '../lib/media/process';
import { sniffFile, sniffType } from '../lib/media/sniff';
import { mediaPath, storageObjectUrl, uploadFailure, uploadWithProgress, UploadError } from '../lib/media/upload';
import { classifyFile, planSelection } from '../lib/media/validate';
import { postShareUrl } from '../lib/social/format';
import { MAGIC } from './mediaFixtures';

const MB = 1024 * 1024;
const bytes = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

describe('sniffType', () => {
  it('recognises the photo and video types SociaLite accepts by their first bytes', () => {
    expect(sniffType(MAGIC.jpeg)).toBe('image/jpeg');
    expect(sniffType(MAGIC.png)).toBe('image/png');
    expect(sniffType(MAGIC.gif)).toBe('image/gif');
    expect(sniffType(MAGIC.webp)).toBe('image/webp');
    expect(sniffType(MAGIC.mp4)).toBe('video/mp4');
    expect(sniffType(MAGIC.mp4Phone)).toBe('video/mp4');
    expect(sniffType(MAGIC.webm)).toBe('video/webm');
  });

  it('tells apart look-alikes that browsers can\'t use: QuickTime and HEIC', () => {
    expect(sniffType(MAGIC.mov)).toBe('video/quicktime');
    expect(sniffType(MAGIC.heic)).toBe('image/heic');
  });

  it('refuses anything else, including web pages and SVG renamed as pictures', () => {
    expect(sniffType(MAGIC.html)).toBeNull();
    expect(sniffType(MAGIC.svg)).toBeNull();
    expect(sniffType(new Uint8Array())).toBeNull();
    expect(sniffType(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBeNull();
  });

  it('reads a real file, ignoring its name and declared type', async () => {
    const disguised = new File([MAGIC.html], 'holiday.jpg', { type: 'image/jpeg' });
    expect(await sniffFile(disguised)).toBeNull();
    const real = new File([MAGIC.png], 'shot.jpg', { type: 'image/jpeg' });
    expect(await sniffFile(real)).toBe('image/png');
  });
});

describe('classifyFile', () => {
  it('accepts photos up to 25 MB and videos up to 45 MB', () => {
    expect(classifyFile({ name: 'a.jpg', size: 25 * MB, sniffed: 'image/jpeg' })).toEqual({ ok: true, kind: 'image', type: 'image/jpeg' });
    expect(classifyFile({ name: 'a.mp4', size: 45 * MB, sniffed: 'video/mp4' })).toEqual({ ok: true, kind: 'video', type: 'video/mp4' });
  });

  it('explains every refusal in plain words', () => {
    const big = classifyFile({ name: 'huge.jpg', size: 26 * MB, sniffed: 'image/jpeg' });
    expect(big).toEqual({ ok: false, error: expect.stringMatching(/"huge\.jpg" is 26 MB\. Photos can be up to 25 MB/) });
    const longVideo = classifyFile({ name: 'clip.mp4', size: 46 * MB, sniffed: 'video/mp4' });
    expect(longVideo.ok || longVideo.error).toMatch(/up to 45 MB/);
    expect(classifyFile({ name: 'x.heic', size: 1, sniffed: 'image/heic' })).toMatchObject({ ok: false, error: /Most Compatible/ });
    expect(classifyFile({ name: 'x.mov', size: 1, sniffed: 'video/quicktime' })).toMatchObject({ ok: false, error: /MP4/ });
    expect(classifyFile({ name: 'x.pdf', size: 1, sniffed: null })).toMatchObject({ ok: false, error: /isn't a photo or video/ });
  });
});

describe('planSelection', () => {
  const img = (name: string) => ({ name, size: 1000, sniffed: 'image/jpeg' as const });
  const vid = (name: string) => ({ name, size: 1000, sniffed: 'video/mp4' as const });

  it('takes up to 4 photos and says how many were left out', () => {
    const plan = planSelection([], [img('1'), img('2'), img('3'), img('4'), img('5'), img('6')]);
    expect(plan.accepted.map((a) => a.index)).toEqual([0, 1, 2, 3]);
    expect(plan.errors).toEqual(['A post can have up to 4 photos, so 2 photos were left out.']);
  });

  it('counts photos already attached', () => {
    const plan = planSelection([{ kind: 'image' }, { kind: 'image' }, { kind: 'image' }], [img('a'), img('b')]);
    expect(plan.accepted.map((a) => a.index)).toEqual([0]);
    expect(plan.errors[0]).toMatch(/1 photo was left out/);
  });

  it('never mixes photos and video, and allows one video', () => {
    expect(planSelection([{ kind: 'image' }], [vid('v')]).errors).toEqual(['A post can have up to 4 photos or 1 video, not both.']);
    expect(planSelection([{ kind: 'video' }], [img('i')]).accepted).toEqual([]);
    const two = planSelection([], [vid('a'), vid('b')]);
    expect(two.accepted.map((a) => a.index)).toEqual([0]);
    expect(two.errors).toHaveLength(1);
  });

  it('keeps the good files when some are refused', () => {
    const plan = planSelection([], [img('ok'), { name: 'bad.exe', size: 5, sniffed: null }]);
    expect(plan.accepted).toEqual([{ index: 0, kind: 'image', type: 'image/jpeg' }]);
    expect(plan.errors).toEqual([expect.stringMatching(/"bad\.exe" isn't a photo or video/)]);
  });
});

describe('photo resizing', () => {
  it('fits inside 1600 px on the longest side, keeping the shape, and never enlarges', () => {
    expect(MEDIA_LIMITS.imageMaxEdge).toBe(1600);
    expect(fitWithin(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(10000, 10, 1600)).toEqual({ width: 1600, height: 2 });
  });
});

describe('reading a video', () => {
  /** A stand-in for the browser's <video> element, reporting what a real one would. */
  function fakeVideo(script: (v: Record<string, any>) => void) {
    const v: Record<string, any> = { videoWidth: 320, videoHeight: 240, duration: NaN, removeAttribute() {}, load() {} };
    let t = 0;
    Object.defineProperty(v, 'currentTime', { get: () => t, set: (x: number) => { t = x; v.seeked?.(x); } });
    Object.defineProperty(v, 'src', { set: () => queueMicrotask(() => script(v)) });
    vi.spyOn(document, 'createElement').mockReturnValueOnce(v as unknown as HTMLElement);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  }
  afterEach(() => vi.restoreAllMocks());

  it('reads an ordinary video', async () => {
    fakeVideo((v) => { v.duration = 12.3; v.onloadedmetadata(); });
    await expect(probeVideo(new Blob())).resolves.toEqual({ durationMs: 12300, width: 320, height: 240 });
  });

  it('works out the length of a browser-recorded WebM that reports "Infinity"', async () => {
    fakeVideo((v) => {
      v.duration = Infinity;
      v.seeked = () => queueMicrotask(() => { v.duration = 2.04; v.ondurationchange(); });
      v.onloadedmetadata();
    });
    await expect(probeVideo(new Blob())).resolves.toEqual({ durationMs: 2040, width: 320, height: 240 });
  });

  it('still refuses a recorded video that turns out too long', async () => {
    fakeVideo((v) => {
      v.duration = Infinity;
      v.seeked = () => { v.duration = MEDIA_LIMITS.videoMaxSeconds + 5; v.ondurationchange(); };
      v.onloadedmetadata();
    });
    await expect(probeVideo(new Blob())).rejects.toThrow(/seconds long/);
  });

  it('gives up with a clear message if the length never arrives', async () => {
    fakeVideo((v) => { v.duration = Infinity; v.onloadedmetadata(); });
    await expect(probeVideo(new Blob(), 30)).rejects.toThrow(/took too long/);
  });
});

describe('formatting', () => {
  it('formats sizes and durations', () => {
    expect(formatBytes(500)).toBe('1 KB');
    expect(formatBytes(380 * 1024)).toBe('380 KB');
    expect(formatBytes(4.5 * MB)).toBe('4.5 MB');
    expect(formatBytes(45 * MB)).toBe('45 MB');
    expect(formatDuration(7_400)).toBe('0:07');
    expect(formatDuration(60_000)).toBe('1:00');
  });

  it('builds a public share link to a post that works on GitHub Pages', () => {
    expect(postShareUrl('abc', { origin: 'https://me.github.io', pathname: '/socialite/' })).toBe(
      'https://me.github.io/socialite/#/p/abc',
    );
  });
});

describe('comment and photo-description rules', () => {
  it('requires comment text, up to 2,000 characters, without hidden characters', () => {
    expect(cleanCommentBody('  hi  ')).toEqual({ ok: true, value: 'hi' });
    expect(cleanCommentBody('   ')).toEqual({ ok: false, error: 'Write something first.' });
    expect(cleanCommentBody('x'.repeat(2001)).ok).toBe(false);
    expect(cleanCommentBody('a​b').ok).toBe(false);
  });

  it('allows an optional one-line photo description up to 1,000 characters', () => {
    expect(cleanAltText('')).toEqual({ ok: true, value: null });
    expect(cleanAltText(' A red bike ')).toEqual({ ok: true, value: 'A red bike' });
    expect(cleanAltText('two\nlines').ok).toBe(false);
    expect(cleanAltText('x'.repeat(1001)).ok).toBe(false);
  });
});

/** A stand-in XMLHttpRequest the tests can drive. */
class FakeXhr {
  static last: FakeXhr;
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown;
  status = 0;
  responseText = '';
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total });
  }
  respond(status: number, text = '{}') {
    this.status = status;
    this.responseText = text;
    this.onload?.();
  }
}

describe('uploadWithProgress', () => {
  const start = (extra: { signal?: AbortSignal; onProgress?: (f: number) => void } = {}) =>
    uploadWithProgress({
      supabaseUrl: 'https://abc.supabase.co/',
      publishableKey: 'sb_publishable_x',
      accessToken: 'token-1',
      bucket: 'post-media',
      path: 'user-1/f 1.webp',
      body: new Blob(['data']),
      contentType: 'image/webp',
      createXhr: () => new FakeXhr() as unknown as XMLHttpRequest,
      ...extra,
    });

  it('sends the file to Storage as the signed-in member, never overwriting, and reports progress', async () => {
    const onProgress = vi.fn();
    const done = start({ onProgress });
    const xhr = FakeXhr.last;
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe('https://abc.supabase.co/storage/v1/object/post-media/user-1/f%201.webp');
    expect(xhr.headers).toMatchObject({
      Authorization: 'Bearer token-1',
      apikey: 'sb_publishable_x',
      'Content-Type': 'image/webp',
      'x-upsert': 'false',
    });
    xhr.progress(25, 100);
    xhr.progress(100, 100);
    xhr.respond(200);
    await done;
    expect(onProgress.mock.calls.map((c) => c[0])).toEqual([0.25, 1, 1]);
  });

  it('turns a refusal from Storage into a clear reason', async () => {
    const done = start();
    FakeXhr.last.respond(413, JSON.stringify({ statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' }));
    await expect(done).rejects.toMatchObject({ reason: 'too_large' });
  });

  it('reports a lost connection', async () => {
    const done = start();
    FakeXhr.last.onerror?.();
    await expect(done).rejects.toMatchObject({ reason: 'network' });
  });

  it('can be cancelled', async () => {
    const controller = new AbortController();
    const done = start({ signal: controller.signal });
    controller.abort();
    await expect(done).rejects.toMatchObject({ reason: 'cancelled' });
    expect(FakeXhr.last.aborted).toBe(true);
    // Already cancelled: nothing is sent at all.
    await expect(start({ signal: controller.signal })).rejects.toBeInstanceOf(UploadError);
  });

  it('maps Storage error replies', () => {
    expect(uploadFailure(400, '{"statusCode":"415","error":"invalid_mime_type","message":"mime type image/svg+xml is not supported"}').reason).toBe('type');
    expect(uploadFailure(400, '{"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy"}').reason).toBe(
      'not_allowed',
    );
    expect(uploadFailure(409, '{"error":"Duplicate","message":"The resource already exists"}').reason).toBe('exists');
    expect(uploadFailure(500, 'oops').reason).toBe('server');
  });

  it('makes object URLs and unguessable file names', () => {
    expect(storageObjectUrl('https://x.co', 'post-media', 'a/b c.mp4')).toBe('https://x.co/storage/v1/object/post-media/a/b%20c.mp4');
    expect(mediaPath('u1', 'mp4')).toMatch(/^u1\/[0-9a-f]{32}\.mp4$/);
  });
});
