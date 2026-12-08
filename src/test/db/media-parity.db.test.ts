// @vitest-environment node
/**
 * The website's media and comment limits (src/lib/media/limits.ts,
 * rules.ts) must match what the database enforces. If someone changes one
 * side only, these fail.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanCommentBody, LIMITS } from '../../../supabase/functions/_shared/rules.ts';
import { MEDIA_LIMITS } from '../../lib/media/limits';
import { createTestDb, type TestDb } from './harness';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

let n = 0;
const member = () => t.createMember(`par${(++n).toString(36)}x${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 20));

async function tryPost(owner: string, media: { kind: 'image' | 'video'; mime: string; ext: string; size: number; duration_ms?: number }[]) {
  const list = [];
  for (const m of media) {
    const path = `${owner}/${Math.random().toString(36).slice(2, 12)}.${m.ext}`;
    await t.as({ user: owner }, `insert into storage.objects (bucket_id, name, metadata) values ('post-media', $1, $2)`, [
      path,
      JSON.stringify({ size: m.size, mimetype: m.mime }),
    ]);
    list.push({ path, kind: m.kind, width: 100, height: 100, duration_ms: m.duration_ms });
  }
  try {
    // Each post has its own words: the same text three times a day is refused as spam.
    await t.as({ user: owner }, 'select public.create_post($1, $2::jsonb, null)', [`post ${Math.random()}`, JSON.stringify(list)]);
    return true;
  } catch {
    return false;
  }
}
const image = (size: number) => ({ kind: 'image' as const, mime: 'image/webp', ext: 'webp', size });
const video = (size: number, duration_ms = 10_000) => ({ kind: 'video' as const, mime: 'video/mp4', ext: 'mp4', size, duration_ms });

describe('media limits agree with the database', () => {
  it('bucket: allowed types and maximum file size', async () => {
    const b = (
      await t.as<{ file_size_limit: string; allowed_mime_types: string[] }>(
        'postgres',
        `select file_size_limit, allowed_mime_types from storage.buckets where id = 'post-media'`,
      )
    ).rows[0]!;
    expect(Number(b.file_size_limit)).toBe(MEDIA_LIMITS.bucketMaxBytes);
    expect([...b.allowed_mime_types].sort()).toEqual([...MEDIA_LIMITS.bucketTypes].sort());
    expect(MEDIA_LIMITS.videoMaxBytes).toBeLessThanOrEqual(MEDIA_LIMITS.bucketMaxBytes);
  });

  it('photo and video sizes', async () => {
    const owner = await member();
    expect(await tryPost(owner, [image(MEDIA_LIMITS.imageMaxUploadBytes)])).toBe(true);
    expect(await tryPost(owner, [image(MEDIA_LIMITS.imageMaxUploadBytes + 1)])).toBe(false);
    expect(await tryPost(owner, [video(MEDIA_LIMITS.videoMaxBytes)])).toBe(true);
    expect(await tryPost(owner, [video(MEDIA_LIMITS.videoMaxBytes + 1)])).toBe(false);
  });

  it('video length (with the same half-second allowance)', async () => {
    const owner = await member();
    const max = MEDIA_LIMITS.videoMaxSeconds * 1000;
    expect(await tryPost(owner, [video(1000, max + 500)])).toBe(true);
    expect(await tryPost(owner, [video(1000, max + 501)])).toBe(false);
  });

  it('photos per post', async () => {
    const owner = await member();
    expect(await tryPost(owner, Array.from({ length: MEDIA_LIMITS.maxImages }, () => image(1000)))).toBe(true);
    expect(await tryPost(owner, Array.from({ length: MEDIA_LIMITS.maxImages + 1 }, () => image(1000)))).toBe(false);
  });

  it('videos per day', async () => {
    const owner = await member();
    for (let i = 0; i < MEDIA_LIMITS.videosPerDay; i++) expect(await tryPost(owner, [video(1000)])).toBe(true);
    expect(await tryPost(owner, [video(1000)])).toBe(false);
  });

  it('photos per day', async () => {
    const source = await t.as<{ prosrc: string }>('postgres', `select prosrc from pg_proc where proname = 'create_post'`);
    const body = source.rows[0]!.prosrc;
    expect(body).toMatch(new RegExp(`\\+ v_images > ${MEDIA_LIMITS.imagesPerDay}\\b`));
    expect(body).toMatch(new RegExp(`\\+ v_videos > ${MEDIA_LIMITS.videosPerDay}\\b`));
  });
});

describe('comment rules agree with the database', () => {
  it('on comment text', async () => {
    const author = await member();
    const post = await t.value<string>({ user: author }, `select public.create_post('Comment here')`);
    const texts = ['ok', '  padded  ', 'x'.repeat(LIMITS.comment), 'x'.repeat(LIMITS.comment + 1), '🎉'.repeat(LIMITS.comment), 'a​b', 'tab\there', 'line\nbreak', '   '];
    for (const text of texts) {
      const ts = cleanCommentBody(text);
      const sent = ts.ok ? ts.value : text.trim();
      let dbOk = true;
      try {
        await t.as({ user: author }, 'insert into public.comments (post_id, body) values ($1, $2)', [post, sent]);
      } catch {
        dbOk = false;
      }
      expect(dbOk, JSON.stringify(text.slice(0, 30))).toBe(ts.ok);
    }
  });
});
