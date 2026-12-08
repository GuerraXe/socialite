// @vitest-environment node
/**
 * Database rules for Stages 5–6 (photos and video, likes, comments and
 * replies, reposts and quotes, editing and deleting), proven against the real
 * migrations running in PGlite. Each test acts as a specific fake member, or
 * as a signed-out visitor, exactly as the website would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, failure, type TestDb, type Who } from './harness';

let t: TestDb;
let n = 0;
const fresh = (base = 'm') => `${base}${(++n).toString(36)}x${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 20);

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

const me = (id: string) => ({ user: id });
const MB = 1024 * 1024;

interface MediaArg {
  path: string;
  kind: 'image' | 'video';
  width: number;
  height: number;
  duration_ms?: number;
  alt_text?: string;
}

/** Uploads a file record into post-media as the member would (the Storage server fills in metadata). */
async function upload(owner: string, opts: { ext?: string; mime?: string; size?: number; folder?: string } = {}) {
  const ext = opts.ext ?? 'webp';
  const mime = opts.mime ?? (ext === 'mp4' ? 'video/mp4' : ext === 'webm' ? 'video/webm' : ext === 'jpg' ? 'image/jpeg' : 'image/webp');
  const path = `${opts.folder ?? owner}/${Math.random().toString(36).slice(2, 12)}.${ext}`;
  await t.as(me(owner), `insert into storage.objects (bucket_id, name, metadata) values ('post-media', $1, $2)`, [
    path,
    JSON.stringify({ size: opts.size ?? 200_000, mimetype: mime }),
  ]);
  return path;
}
const image = (path: string, extra: Partial<MediaArg> = {}): MediaArg => ({ path, kind: 'image', width: 1600, height: 1200, ...extra });
const video = (path: string, extra: Partial<MediaArg> = {}): MediaArg => ({
  path,
  kind: 'video',
  width: 1280,
  height: 720,
  duration_ms: 12_000,
  ...extra,
});

const createPost = (who: Who, body: string, media: MediaArg[] = [], quoteOf: string | null = null) =>
  t.value<string>(who, 'select public.create_post($1, $2::jsonb, $3)', [body, JSON.stringify(media), quoteOf]);
const repost = (who: Who, id: string) => t.value<string>(who, 'select public.repost($1)', [id]);
const undoRepost = (who: Who, id: string) => t.as(who, 'select public.undo_repost($1)', [id]);
const like = (who: Who, id: string) => t.as(who, 'insert into public.likes (post_id) values ($1)', [id]);
const unlike = (who: Who, id: string) => t.as(who, 'delete from public.likes where post_id = $1', [id]);
const comment = (who: Who, postId: string, body: string, parentId: string | null = null) =>
  t.value<string>(who, 'insert into public.comments (post_id, body, parent_id) values ($1, $2, $3) returning id', [
    postId,
    body,
    parentId,
  ]);
type Card = {
  id: string;
  body: string;
  edited_at: string | null;
  is_repost: boolean;
  like_count: number;
  comment_count: number;
  repost_count: number;
  liked_by_me: boolean;
  reposted_by_me: boolean;
  author: { id: string; username: string };
  media: { path: string; kind: string; mime_type: string; width: number; alt_text: string | null; duration_ms: number | null }[];
  original: Card | null;
};
const card = (who: Who, id: string) => t.value<Card | null>(who, 'select public.get_post($1)', [id]);
const postCount = (id: string) => t.value<number>('anon', 'select post_count from public.profiles where id = $1', [id]);
const feedIds = async (who: Who, fn: 'public_feed' | 'home_feed' = 'public_feed') =>
  (await t.as<{ id: string }>(who, `select id from public.${fn}(null, null, 100)`)).rows.map((r) => r.id);

describe('schema safety', () => {
  it('turns on row level security for every new table', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_tables where schemaname = 'public'
         and tablename in ('post_media', 'likes', 'comments') and rowsecurity`,
    );
    expect(res.rows.map((r) => r.tablename).sort()).toEqual(['comments', 'likes', 'post_media']);
  });

  it('leaves no public table without row level security', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_tables where schemaname = 'public' and not rowsecurity`,
    );
    expect(res.rows).toEqual([]);
  });

  it('keeps every write function away from signed-out visitors', async () => {
    const can = (fn: string) => t.value<boolean>('postgres', `select has_function_privilege('anon', $1, 'execute')`, [fn]);
    for (const fn of [
      'public.create_post(text, jsonb, uuid)',
      'public.repost(uuid)',
      'public.undo_repost(uuid)',
      'public.edit_post(uuid, text)',
      'public.delete_post(uuid)',
      'public.delete_comment(uuid)',
    ]) {
      expect(await can(fn), fn).toBe(false);
    }
    for (const fn of ['public.get_post(uuid)', 'public.post_comments(uuid, uuid, timestamptz, uuid, integer)']) {
      expect(await can(fn), fn).toBe(true);
    }
  });

  it('runs every read function with the caller\'s own rights', async () => {
    const res = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef
         and p.proname in ('post_card', 'post_card_flat', 'post_card_quote', 'get_post', 'post_comments', 'public_feed', 'home_feed', 'profile_posts')`,
    );
    expect(res.rows).toEqual([]);
  });

  it('never lets members write media rows, counters or edit times directly', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'hello');
    for (const sql of [
      `insert into public.post_media (post_id, owner_id, storage_path, kind, mime_type, width, height, bytes, position)
       values ('${id}', '${alice}', '${alice}/x.webp', 'image', 'image/webp', 1, 1, 1, 0)`,
      `update public.posts set like_count = 999 where id = '${id}'`,
      `update public.posts set body = 'sneaky' where id = '${id}'`,
      `update public.posts set edited_at = null where id = '${id}'`,
      `insert into public.likes (user_id, post_id) values ('${alice}', '${id}')`,
    ]) {
      expect(await failure(t.as(me(alice), sql)), sql).toMatch(/permission denied/);
    }
  });
});

describe('the post-media bucket', () => {
  it('allows only re-encoded photos and MP4/WebM video, at most 45 MB, publicly readable', async () => {
    const bucket = (
      await t.as<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(
        'postgres',
        `select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'post-media'`,
      )
    ).rows[0]!;
    expect(bucket.public).toBe(true);
    expect(Number(bucket.file_size_limit)).toBe(45 * MB);
    expect([...bucket.allowed_mime_types].sort()).toEqual(['image/jpeg', 'image/webp', 'video/mp4', 'video/webm']);
  });

  it('lets members upload only into their own folder, and only if they have an active profile', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    expect(await upload(alice)).toMatch(new RegExp(`^${alice}/`));
    expect(await failure(upload(alice, { folder: bob }))).toMatch(/row-level security/);
    const ghost = await t.createUser();
    expect(await failure(upload(ghost))).toMatch(/row-level security/);
    expect(
      await failure(
        t.as('anon', `insert into storage.objects (bucket_id, name) values ('post-media', $1)`, [`${alice}/anon.webp`]),
      ),
    ).toMatch(/row-level security/);
  });

  it('lets members delete only their own files', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const path = await upload(alice);
    await t.as(me(bob), `delete from storage.objects where bucket_id = 'post-media' and name = $1`, [path]);
    expect(await t.value('postgres', `select count(*)::int from storage.objects where name = $1`, [path])).toBe(1);
    await t.as(me(alice), `delete from storage.objects where bucket_id = 'post-media' and name = $1`, [path]);
    expect(await t.value('postgres', `select count(*)::int from storage.objects where name = $1`, [path])).toBe(0);
  });
});

describe('posts with photos and video', () => {
  it('publishes text with up to four photos, in order, readable by anyone', async () => {
    const alice = await t.createMember(fresh('alice'));
    const paths = [await upload(alice), await upload(alice, { ext: 'jpg' }), await upload(alice), await upload(alice)];
    const id = await createPost(me(alice), 'Four photos', paths.map((p, i) => image(p, i === 0 ? { alt_text: 'A red bike' } : {})));
    const c = (await card('anon', id))!;
    expect(c.body).toBe('Four photos');
    expect(c.media.map((m) => m.path)).toEqual(paths);
    expect(c.media[0]).toMatchObject({ kind: 'image', mime_type: 'image/webp', width: 1600, alt_text: 'A red bike' });
    expect(c.media[1]!.mime_type).toBe('image/jpeg');
  });

  it('publishes a photo-only post (no words) and a single video', async () => {
    const alice = await t.createMember(fresh('alice'));
    const photoOnly = await createPost(me(alice), '', [image(await upload(alice))]);
    expect((await card('anon', photoOnly))!.body).toBe('');
    const clip = await createPost(me(alice), 'My clip', [video(await upload(alice, { ext: 'mp4', size: 30 * MB }))]);
    expect((await card('anon', clip))!.media[0]).toMatchObject({ kind: 'video', mime_type: 'video/mp4', duration_ms: 12_000 });
  });

  it('refuses an empty post, more than 4 photos, more than 1 video, or photos mixed with video', async () => {
    const alice = await t.createMember(fresh('alice'));
    expect(await failure(createPost(me(alice), ''))).toMatch(/invalid_post/);
    const five = [];
    for (let i = 0; i < 5; i++) five.push(image(await upload(alice)));
    expect(await failure(createPost(me(alice), 'five', five))).toMatch(/media_invalid/);
    const v1 = video(await upload(alice, { ext: 'mp4' }));
    const v2 = video(await upload(alice, { ext: 'webm' }));
    expect(await failure(createPost(me(alice), 'two videos', [v1, v2]))).toMatch(/media_invalid/);
    expect(await failure(createPost(me(alice), 'mixed', [v1, five[0]!]))).toMatch(/media_invalid/);
    expect(
      await failure(t.value(me(alice), `select public.create_post('x', '{"not":"a list"}'::jsonb, null)`)),
    ).toMatch(/media_invalid/);
    expect(
      await failure(createPost(me(alice), 'odd kind', [{ ...image(await upload(alice)), kind: 'audio' as 'image' }])),
    ).toMatch(/media_invalid/);
  });

  it('refuses files that were never uploaded, or that sit in somebody else\'s folder', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    expect(await failure(createPost(me(alice), 'ghost', [image(`${alice}/never-uploaded.webp`)]))).toMatch(
      /media_not_uploaded/,
    );
    const bobsFile = await upload(bob);
    expect(await failure(createPost(me(alice), 'stolen', [image(bobsFile)]))).toMatch(/media_invalid/);
    // Nothing was half-published.
    expect(await postCount(alice)).toBe(0);
  });

  it('never attaches the same file to two posts', async () => {
    const alice = await t.createMember(fresh('alice'));
    const path = await upload(alice);
    await createPost(me(alice), 'first', [image(path)]);
    expect(await failure(createPost(me(alice), 'again', [image(path)]))).toMatch(/media_invalid/);
  });

  it('reads the type and size from Storage, not from the browser', async () => {
    const alice = await t.createMember(fresh('alice'));
    // A "photo" that Storage says is a video.
    const lying = await upload(alice, { ext: 'webp', mime: 'video/mp4' });
    expect(await failure(createPost(me(alice), 'lie', [image(lying)]))).toMatch(/media_invalid/);
    // An image over 5 MB, and a video over 45 MB (the bucket refuses these too; this is a second lock).
    expect(await failure(createPost(me(alice), 'big', [image(await upload(alice, { size: 6 * MB }))]))).toMatch(/media_invalid/);
    expect(
      await failure(createPost(me(alice), 'huge', [video(await upload(alice, { ext: 'mp4', size: 46 * MB }))])),
    ).toMatch(/media_invalid/);
    // A file type the bucket would not accept (PNG, SVG) can't be attached either.
    expect(
      await failure(createPost(me(alice), 'svg', [image(await upload(alice, { ext: 'webp', mime: 'image/svg+xml' }))])),
    ).toMatch(/media_invalid/);
  });

  it('refuses videos over 60 seconds, missing sizes and invalid alt text', async () => {
    const alice = await t.createMember(fresh('alice'));
    const long = video(await upload(alice, { ext: 'mp4' }), { duration_ms: 61_000 });
    expect(await failure(createPost(me(alice), 'long', [long]))).toMatch(/media_invalid/);
    const noSize = { path: await upload(alice), kind: 'image' } as MediaArg;
    expect(await failure(createPost(me(alice), 'no size', [noSize]))).toMatch(/media_invalid/);
    const badAlt = image(await upload(alice), { alt_text: 'hidden​character' });
    expect(await failure(createPost(me(alice), 'alt', [badAlt]))).toMatch(/media_invalid/);
    const longAlt = image(await upload(alice), { alt_text: 'a'.repeat(1001) });
    expect(await failure(createPost(me(alice), 'alt', [longAlt]))).toMatch(/media_invalid/);
  });

  it('limits video to 3 per member per day, to protect storage and bandwidth', async () => {
    const alice = await t.createMember(fresh('alice'));
    for (let i = 0; i < 3; i++) await createPost(me(alice), `clip ${i}`, [video(await upload(alice, { ext: 'mp4' }))]);
    expect(await failure(createPost(me(alice), 'clip 4', [video(await upload(alice, { ext: 'mp4' }))]))).toMatch(
      /rate_limited/,
    );
    // Deleting a post doesn't give the allowance back.
    const ids = (await t.as<{ id: string }>('anon', 'select id from public.posts where author_id = $1', [alice])).rows;
    await t.as(me(alice), 'select public.delete_post($1)', [ids[0]!.id]);
    expect(await failure(createPost(me(alice), 'clip 5', [video(await upload(alice, { ext: 'mp4' }))]))).toMatch(
      /rate_limited/,
    );
  });

  it('limits photos to 60 per member per day', async () => {
    const alice = await t.createMember(fresh('alice'));
    const p = await createPost(me(alice), 'seed', [image(await upload(alice))]);
    // Pretend 59 more photos were posted earlier today.
    for (let i = 0; i < 59; i++) {
      await t.as(
        'postgres',
        `insert into public.post_media (post_id, owner_id, storage_path, kind, mime_type, width, height, bytes, position)
         values ($1, $2, $3, 'image', 'image/webp', 10, 10, 10, 0)`,
        [await createPost(me(alice), `filler ${i}`), alice, `${alice}/filler${i}.webp`],
      );
      if (i % 25 === 24) await t.as('postgres', 'update public.posts set created_at = now() - interval \'2 hours\' where author_id = $1', [alice]);
    }
    expect(p).toBeTruthy();
    expect(await failure(createPost(me(alice), 'one more', [image(await upload(alice))]))).toMatch(/rate_limited/);
  });

  it('refuses members without a profile, suspended members and visitors', async () => {
    const ghost = await t.createUser();
    expect(await failure(createPost(me(ghost), 'hi'))).toMatch(/not_allowed/);
    const sus = await t.createMember(fresh('sus'));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    expect(await failure(createPost(me(sus), 'hi'))).toMatch(/not_allowed/);
    expect(await failure(createPost('anon', 'hi'))).toMatch(/permission denied/);
  });
});

describe('editing and deleting posts', () => {
  it('lets the author change the words, and marks the post as edited', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Frist post');
    expect((await card('anon', id))!.edited_at).toBeNull();
    await t.as(me(alice), 'select public.edit_post($1, $2)', [id, 'First post']);
    const c = (await card('anon', id))!;
    expect(c.body).toBe('First post');
    expect(c.edited_at).not.toBeNull();
  });

  it('does not mark a post as edited when nothing changed', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Same');
    await t.as(me(alice), 'select public.edit_post($1, $2)', [id, 'Same']);
    expect((await card('anon', id))!.edited_at).toBeNull();
  });

  it('never lets anyone else edit or delete a post', async () => {
    const alice = await t.createMember(fresh('alice'));
    const mallory = await t.createMember(fresh('mal'));
    const id = await createPost(me(alice), 'Mine');
    expect(await failure(t.as(me(mallory), 'select public.edit_post($1, $2)', [id, 'Hacked']))).toMatch(/post_not_found/);
    expect(await failure(t.as(me(mallory), 'select public.delete_post($1)', [id]))).toMatch(/post_not_found/);
    expect(await failure(t.as('anon', 'select public.edit_post($1, $2)', [id, 'Hacked']))).toMatch(/permission denied/);
    expect((await card('anon', id))!.body).toBe('Mine');
  });

  it('keeps the edit rules: no emptying a text post, photo posts may lose their words', async () => {
    const alice = await t.createMember(fresh('alice'));
    const text = await createPost(me(alice), 'Words');
    expect(await failure(t.as(me(alice), 'select public.edit_post($1, $2)', [text, '']))).toMatch(/invalid_post/);
    expect(await failure(t.as(me(alice), 'select public.edit_post($1, $2)', [text, 'x'.repeat(5001)]))).toMatch(
      /posts_body_valid/,
    );
    const photo = await createPost(me(alice), 'Caption', [image(await upload(alice))]);
    await t.as(me(alice), 'select public.edit_post($1, $2)', [photo, '']);
    expect((await card('anon', photo))!.body).toBe('');
  });

  it('refuses edits from a suspended author, and edits to deleted posts or plain reposts', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const gone = await createPost(me(alice), 'Gone');
    await t.as(me(alice), 'select public.delete_post($1)', [gone]);
    expect(await failure(t.as(me(alice), 'select public.edit_post($1, $2)', [gone, 'Back']))).toMatch(/post_not_found/);
    const r = await repost(me(alice), await createPost(me(bob), 'Bob says'));
    expect(await failure(t.as(me(alice), 'select public.edit_post($1, $2)', [r, 'words']))).toMatch(/post_not_found/);
    const own = await createPost(me(alice), 'Before');
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [alice]);
    expect(await failure(t.as(me(alice), 'select public.edit_post($1, $2)', [own, 'After']))).toMatch(/not_allowed/);
  });

  it('deleting returns the media paths so the website can remove the files, and hides the media', async () => {
    const alice = await t.createMember(fresh('alice'));
    const paths = [await upload(alice), await upload(alice)];
    const id = await createPost(me(alice), 'Two', paths.map((p) => image(p)));
    const removed = await t.value<string[]>(me(alice), 'select public.delete_post($1)', [id]);
    expect(removed).toEqual(paths);
    expect(await card('anon', id)).toBeNull();
    expect((await t.as('anon', 'select id from public.post_media where post_id = $1', [id])).rows).toEqual([]);
    // Text-only posts return an empty list.
    const text = await createPost(me(alice), 'Text');
    expect(await t.value(me(alice), 'select public.delete_post($1)', [text])).toEqual([]);
  });
});

describe('likes', () => {
  it('likes and unlikes, with the count kept by the database', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const carol = await t.createMember(fresh('carol'));
    const id = await createPost(me(alice), 'Like me');
    await like(me(bob), id);
    await like(me(carol), id);
    expect((await card(me(bob), id))!).toMatchObject({ like_count: 2, liked_by_me: true });
    expect((await card('anon', id))!).toMatchObject({ like_count: 2, liked_by_me: false });
    await unlike(me(bob), id);
    expect((await card(me(bob), id))!).toMatchObject({ like_count: 1, liked_by_me: false });
  });

  it('counts each member once', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Once');
    await like(me(bob), id);
    expect(await failure(like(me(bob), id))).toMatch(/duplicate key|likes_pkey/);
    expect((await card('anon', id))!.like_count).toBe(1);
  });

  it('never lets anyone remove somebody else\'s like, or like for them', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const mallory = await t.createMember(fresh('mal'));
    const id = await createPost(me(alice), 'Mine');
    await like(me(bob), id);
    await t.as(me(mallory), 'delete from public.likes where post_id = $1 and user_id = $2', [id, bob]);
    expect((await card('anon', id))!.like_count).toBe(1);
    expect(await failure(like('anon', id))).toMatch(/permission denied/);
  });

  it('refuses likes from members without a profile or suspended, and on deleted posts or plain reposts', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Hi');
    expect(await failure(like(me(await t.createUser()), id))).toMatch(/row-level security/);
    const sus = await t.createMember(fresh('sus'));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    expect(await failure(like(me(sus), id))).toMatch(/row-level security/);
    const r = await repost(me(bob), id);
    expect(await failure(like(me(bob), r))).toMatch(/row-level security/);
    await t.as(me(alice), 'select public.delete_post($1)', [id]);
    expect(await failure(like(me(bob), id))).toMatch(/row-level security/);
  });
});

describe('comments and replies', () => {
  const thread = (who: Who, postId: string, parent: string | null = null) =>
    t
      .as<{ id: string; body: string; parent_id: string | null; reply_count: number; author_username: string }>(
        who,
        'select * from public.post_comments($1, $2, null, null, 100)',
        [postId, parent],
      )
      .then((r) => r.rows);

  it('comments and replies, oldest first, with counts kept by the database', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Talk to me');
    const c1 = await comment(me(bob), id, 'First!');
    const c2 = await comment(me(alice), id, 'Thanks');
    const r1 = await comment(me(alice), id, 'Hi bob', c1);
    await t.as('postgres', `update public.comments set created_at = now() - interval '1 minute' where id = $1`, [c1]);
    const top = await thread('anon', id);
    expect(top.map((c) => c.id)).toEqual([c1, c2]);
    expect(top[0]).toMatchObject({ body: 'First!', reply_count: 1, parent_id: null });
    expect(top[0]!.author_username).toMatch(/^bob/);
    expect((await thread('anon', id, c1)).map((c) => c.id)).toEqual([r1]);
    expect((await card('anon', id))!.comment_count).toBe(3);
  });

  it('keeps replies one level deep, on the same post', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'A');
    const other = await createPost(me(alice), 'B');
    const c1 = await comment(me(alice), id, 'top');
    const r1 = await comment(me(alice), id, 'reply', c1);
    expect(await failure(comment(me(alice), id, 'reply to reply', r1))).toMatch(/comment_not_found/);
    expect(await failure(comment(me(alice), other, 'wrong post', c1))).toMatch(/comment_not_found/);
  });

  it('lets the author edit their comment (marked edited), and nobody else', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Post');
    const c = await comment(me(bob), id, 'Typo');
    await t.as(me(alice), 'update public.comments set body = $2 where id = $1', [c, 'Hacked by the post author']);
    await t.as(me(bob), 'update public.comments set body = $2 where id = $1', [c, 'Fixed']);
    const row = (await t.as<{ body: string; edited_at: string | null }>('anon', 'select body, edited_at from public.comments where id = $1', [c])).rows[0]!;
    expect(row.body).toBe('Fixed');
    expect(row.edited_at).not.toBeNull();
    for (const col of ['author_id', 'post_id', 'created_at', 'edited_at', 'reply_count', 'deleted_at']) {
      expect(
        await failure(t.as(me(bob), `update public.comments set ${col} = ${col} where id = $1`, [c])),
        col,
      ).toMatch(/permission denied/);
    }
  });

  it('lets only the author delete a comment, which also removes its replies and fixes the counts', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Post');
    const c = await comment(me(bob), id, 'Hello');
    await comment(me(alice), id, 'Reply', c);
    await comment(me(alice), id, 'Separate');
    expect(await failure(t.as(me(alice), 'select public.delete_comment($1)', [c]))).toMatch(/comment_not_found/);
    expect(await failure(t.as(me(bob), 'delete from public.comments where id = $1', [c]))).toMatch(/permission denied/);
    await t.as(me(bob), 'select public.delete_comment($1)', [c]);
    expect((await thread('anon', id)).map((x) => x.body)).toEqual(['Separate']);
    expect((await card('anon', id))!.comment_count).toBe(1);
  });

  it('enforces the comment rules: 1–2,000 characters, trimmed, no hidden characters', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Post');
    for (const bad of ['', '  ', ' padded', 'x'.repeat(2001), 'zero​width']) {
      expect(await failure(comment(me(alice), id, bad)), JSON.stringify(bad)).toMatch(/comments_body_valid/);
    }
    expect(await comment(me(alice), id, 'x'.repeat(2000))).toBeTruthy();
  });

  it('refuses comments as someone else, from visitors and suspended members, or on deleted posts', async () => {
    const alice = await t.createMember(fresh('alice'));
    const mallory = await t.createMember(fresh('mal'));
    const id = await createPost(me(alice), 'Post');
    expect(
      await failure(t.as(me(mallory), 'insert into public.comments (post_id, body, author_id) values ($1, $2, $3)', [id, 'x', alice])),
    ).toMatch(/permission denied/);
    expect(await failure(comment('anon', id, 'hi'))).toMatch(/permission denied/);
    const sus = await t.createMember(fresh('sus'));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    expect(await failure(comment(me(sus), id, 'hi'))).toMatch(/row-level security/);
    const c = await comment(me(mallory), id, 'before delete');
    await t.as(me(alice), 'select public.delete_post($1)', [id]);
    expect(await failure(comment(me(mallory), id, 'after delete'))).toMatch(/row-level security/);
    // The comments on a deleted post disappear with it.
    expect((await t.as('anon', 'select id from public.comments where id = $1', [c])).rows).toEqual([]);
  });

  it('pages comments with "newer than" cursors without skipping or repeating', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Busy');
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await comment(me(alice), id, `c${i}`));
    await t.as('postgres', `update public.comments set created_at = '2026-01-01T00:00:00Z' where post_id = $1`, [id]);
    const seen: string[] = [];
    let cursor: { created_at: string; id: string } | undefined;
    for (let page = 0; page < 5; page++) {
      const rows = (
        await t.as<{ id: string; created_at: string }>('anon', 'select * from public.post_comments($1, null, $2, $3, 3)', [
          id,
          cursor?.created_at ?? null,
          cursor?.id ?? null,
        ])
      ).rows;
      seen.push(...rows.map((r) => r.id));
      if (rows.length < 3) break;
      cursor = rows[rows.length - 1];
    }
    expect(new Set(seen)).toEqual(new Set(ids));
    expect(seen).toHaveLength(7);
  });

  it('limits comments to 60 an hour per member', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Spam target');
    for (let i = 0; i < 60; i++) await comment(me(alice), id, `c${i}`);
    expect(await failure(comment(me(alice), id, 'one too many'))).toMatch(/rate_limited/);
  });
});

describe('reposts and quotes', () => {
  it('reposts once, shows it in feeds and on the reposter\'s profile, and counts it', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Worth sharing');
    const r = await repost(me(bob), id);
    expect(await repost(me(bob), id)).toBe(r); // a second press is harmless
    expect((await card(me(bob), id))!).toMatchObject({ repost_count: 1, reposted_by_me: true });
    const rc = (await card('anon', r))!;
    expect(rc).toMatchObject({ is_repost: true, body: '' });
    expect(rc.original!.body).toBe('Worth sharing');
    expect(await feedIds('anon')).toContain(r);
    const profile = (await t.as<{ id: string }>('anon', 'select id from public.profile_posts($1)', [bob])).rows;
    expect(profile.map((x) => x.id)).toEqual([r]);
    // A plain repost isn't something bob wrote, so it isn't in his post count.
    expect(await postCount(bob)).toBe(0);
  });

  it('a repost of a repost reposts the original', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const carol = await t.createMember(fresh('carol'));
    const id = await createPost(me(alice), 'Original');
    const r = await repost(me(bob), id);
    const r2 = await repost(me(carol), r);
    expect((await card('anon', r2))!.original!.id).toBe(id);
    expect((await card('anon', id))!.repost_count).toBe(2);
  });

  it('undoes a repost, from the original or from the repost itself', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Hello');
    const r = await repost(me(bob), id);
    await undoRepost(me(bob), r);
    expect((await card(me(bob), id))!).toMatchObject({ repost_count: 0, reposted_by_me: false });
    expect(await feedIds('anon')).not.toContain(r);
    await repost(me(bob), id);
    await undoRepost(me(bob), id);
    expect((await card('anon', id))!.repost_count).toBe(0);
  });

  it('never lets anyone undo somebody else\'s repost', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const mallory = await t.createMember(fresh('mal'));
    const id = await createPost(me(alice), 'Hello');
    const r = await repost(me(bob), id);
    await undoRepost(me(mallory), r);
    expect(await failure(t.as(me(mallory), 'select public.delete_post($1)', [r]))).toMatch(/post_not_found/);
    expect((await card('anon', id))!.repost_count).toBe(1);
  });

  it('quotes a post with your own words, and counts it as a repost', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Hot take');
    const q = await createPost(me(bob), 'I disagree', [], id);
    const qc = (await card('anon', q))!;
    expect(qc).toMatchObject({ is_repost: false, body: 'I disagree' });
    expect(qc.original!.id).toBe(id);
    expect((await card('anon', id))!.repost_count).toBe(1);
    expect(await postCount(bob)).toBe(1);
    // Quoting a plain repost quotes the original.
    const r = await repost(me(alice), id);
    const q2 = await createPost(me(bob), 'Again', [], r);
    expect((await card('anon', q2))!.original!.id).toBe(id);
  });

  it('when the original is deleted, plain reposts vanish and quotes say it is gone', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Soon gone');
    const r = await repost(me(bob), id);
    const q = await createPost(me(bob), 'Quoting', [], id);
    await t.as(me(alice), 'select public.delete_post($1)', [id]);
    expect(await feedIds('anon')).not.toContain(r);
    expect(await feedIds('anon')).toContain(q);
    expect((await card('anon', q))!.original).toBeNull();
    expect(await failure(repost(me(bob), id))).toMatch(/post_not_found/);
    expect(await failure(createPost(me(bob), 'quote a ghost', [], id))).toMatch(/post_not_found/);
  });

  it('when the original\'s author deletes their account, reposts vanish and quotes keep their own words', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Leaving soon');
    const r = await repost(me(bob), id);
    const q = await createPost(me(bob), 'Quoting', [], id);
    await t.as('postgres', 'delete from auth.users where id = $1', [alice]);
    expect(await feedIds('anon')).not.toContain(r);
    expect((await card('anon', q))!).toMatchObject({ body: 'Quoting', original: null });
  });

  it('refuses reposts from visitors, members without a profile and suspended members', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Hi');
    expect(await failure(repost('anon', id))).toMatch(/permission denied/);
    expect(await failure(repost(me(await t.createUser()), id))).toMatch(/not_allowed/);
    const sus = await t.createMember(fresh('sus'));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    expect(await failure(repost(me(sus), id))).toMatch(/not_allowed/);
  });

  it('hides a suspended member\'s posts from reposts and quotes', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await createPost(me(alice), 'Hi');
    const r = await repost(me(bob), id);
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [alice]);
    expect(await feedIds('anon')).not.toContain(r);
    expect(await failure(repost(me(bob), id))).toMatch(/post_not_found/);
  });
});

describe('single post pages and feeds', () => {
  it('get_post returns the full card to anyone, and nothing for deleted or unknown posts', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await createPost(me(alice), 'Shareable');
    const c = (await card('anon', id))!;
    expect(c).toMatchObject({ id, body: 'Shareable', like_count: 0, comment_count: 0, repost_count: 0, media: [] });
    expect(c.author.id).toBe(alice);
    expect(await card('anon', '00000000-0000-4000-8000-00000000ffff')).toBeNull();
  });

  it('home feed includes reposts by people you follow', async () => {
    const reader = await t.createMember(fresh('reader'));
    const friend = await t.createMember(fresh('friend'));
    const stranger = await t.createMember(fresh('stranger'));
    await t.as(me(reader), 'insert into public.follows (followee_id) values ($1)', [friend]);
    const id = await createPost(me(stranger), 'From a stranger');
    const r = await repost(me(friend), id);
    const home = await feedIds(me(reader), 'home_feed');
    expect(home).toContain(r);
    expect(home).not.toContain(id);
  });
});

describe('reposting a quote', () => {
  it('shows all three: the repost, the quote and the quoted post', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const carol = await t.createMember(fresh('carol'));
    const original = await createPost(me(carol), 'Carol first');
    const quote = await createPost(me(alice), 'Alice quoting', [], original);
    const r = await repost(me(bob), quote);
    const c = (await card('anon', r))!;
    expect(c.original!.id).toBe(quote);
    expect(c.original!.original!.body).toBe('Carol first');
    // Reposting doesn't change what the quote points at.
    expect((await card('anon', quote))!.repost_count).toBe(1);
    expect((await card('anon', original))!.repost_count).toBe(1);
  });
});
