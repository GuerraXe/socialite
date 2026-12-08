// @vitest-environment node
/**
 * Hearts on comments (migration 20261213120000_comment_likes.sql), proven
 * against the real migrations in PGlite: one heart per member per comment,
 * only as yourself, only on comments you can see, counted and notified by the
 * database, and taken back cleanly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, failure, type TestDb, type Who } from './harness';

let t: TestDb;
let n = 0;
const fresh = (base: string) => `${base}${(++n).toString(36)}h${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 20);

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

const me = (id: string): Who => ({ user: id });
const member = (base: string) => t.createMember(fresh(base));
const post = (author: string) => t.value<string>(me(author), 'select public.create_post($1)', [`post ${Math.random()}`]);
const comment = async (author: string, postId: string, body = 'nice one') =>
  (await t.as<{ id: string }>(me(author), 'insert into public.comments (post_id, body) values ($1, $2) returning id', [postId, body])).rows[0]!.id;
const heart = (who: string, c: string) => t.as(me(who), 'insert into public.comment_likes (comment_id) values ($1)', [c]);
const unheart = (who: string, c: string) => t.as(me(who), 'delete from public.comment_likes where comment_id = $1', [c]);
const count = (c: string) => t.value<number>('postgres', 'select like_count from public.comments where id = $1', [c]);
const listed = async (who: Who, postId: string) =>
  (await t.as<{ id: string; like_count: number; liked_by_me: boolean }>(who, 'select id, like_count, liked_by_me from public.post_comments($1)', [postId])).rows;
const notes = async (who: string) =>
  (await t.as<{ type: string; comment_id: string; excerpt: string }>(me(who), 'select type, comment_id, excerpt from public.my_notifications()')).rows;

describe('hearts on comments', () => {
  it('count once per member, show in the comment list, and come off again', async () => {
    const author = await member('author');
    const a = await member('fan');
    const b = await member('fan');
    const p = await post(author);
    const c = await comment(author, p);

    await heart(a, c);
    await heart(b, c);
    expect(await failure(heart(a, c))).toMatch(/duplicate key/);
    expect(await count(c)).toBe(2);
    expect(await listed(me(a), p)).toEqual([{ id: c, like_count: 2, liked_by_me: true }]);
    expect(await listed(me(author), p)).toEqual([{ id: c, like_count: 2, liked_by_me: false }]);
    expect(await listed('anon', p)).toEqual([{ id: c, like_count: 2, liked_by_me: false }]);

    await unheart(a, c);
    expect(await count(c)).toBe(1);
    expect((await listed(me(a), p))[0]!.liked_by_me).toBe(false);
  });

  it('let you heart your own comment and anyone else\'s, on your post or someone else\'s', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const p = await post(alice);
    const mine = await comment(alice, p);
    const theirs = await comment(bob, p);
    await heart(alice, mine);
    await heart(alice, theirs);
    await heart(bob, mine);
    expect(await count(mine)).toBe(2);
    expect(await count(theirs)).toBe(1);
  });

  it('are written only as yourself: guests can\'t, nobody can heart for someone else or remove another\'s heart', async () => {
    const author = await member('author');
    const a = await member('fan');
    const b = await member('fan');
    const c = await comment(author, await post(author));
    expect(await failure(t.as('anon', 'insert into public.comment_likes (comment_id) values ($1)', [c]))).toMatch(/permission denied/);
    expect(await failure(t.as(me(a), 'insert into public.comment_likes (user_id, comment_id) values ($1, $2)', [b, c]))).toMatch(
      /permission denied/,
    );
    await heart(b, c);
    await t.as(me(a), 'delete from public.comment_likes where comment_id = $1', [c]);
    expect(await count(c)).toBe(1);
    expect(await failure(t.as(me(a), 'update public.comments set like_count = 99 where id = $1', [c]))).toMatch(/permission denied/);
  });

  it('only go on comments you can see: not deleted ones, not across a block, not on a private account you don\'t follow', async () => {
    const author = await member('author');
    const fan = await member('fan');
    const p = await post(author);

    const gone = await comment(author, p);
    await t.as(me(author), 'select public.delete_comment($1)', [gone]);
    expect(await failure(heart(fan, gone))).toMatch(/row-level security|violates/);

    const c = await comment(author, p);
    await t.as(me(author), 'select public.block_user($1)', [fan]);
    expect(await failure(heart(fan, c))).toMatch(/row-level security|violates/);

    const owner = await member('owner');
    const stranger = await member('stranger');
    const hidden = await comment(owner, await post(owner));
    await t.as(me(owner), 'update public.profiles set is_private = true where id = $1', [owner]);
    expect(await failure(heart(stranger, hidden))).toMatch(/row-level security|violates/);
    expect((await t.as(me(stranger), 'select 1 from public.comment_likes where comment_id = $1', [hidden])).rows).toEqual([]);
  });

  it('are refused for suspended members', async () => {
    const author = await member('author');
    const sus = await member('sus');
    const c = await comment(author, await post(author));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    expect(await failure(heart(sus, c))).toMatch(/row-level security|violates/);
  });

  it('tell the comment\'s author ("liked your comment"), never you about your own, and take it back on un-heart', async () => {
    const author = await member('author');
    const fan = await member('fan');
    const p = await post(author);
    const c = await comment(author, p, 'Lovely light here');

    await heart(author, c);
    expect((await notes(author)).filter((x) => x.type === 'comment_like')).toEqual([]);

    await heart(fan, c);
    expect((await notes(author)).filter((x) => x.type === 'comment_like')).toEqual([
      { type: 'comment_like', comment_id: c, excerpt: 'Lovely light here' },
    ]);
    await unheart(fan, c);
    expect((await notes(author)).filter((x) => x.type === 'comment_like')).toEqual([]);
  });

  it('disappear with their comment, and with a deleted account', async () => {
    const author = await member('author');
    const fan = await member('fan');
    const c = await comment(author, await post(author));
    await heart(fan, c);
    await t.as('postgres', 'delete from public.profiles where id = $1', [fan]);
    expect(await count(c)).toBe(0);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.comment_likes where comment_id = $1', [c])).toBe(0);
  });

  it('are limited to 300 an hour', async () => {
    const author = await member('author');
    const fan = await member('fan');
    const c = await comment(author, await post(author));
    // Fake 300 recent hearts directly, on 300 other comments, skipping every
    // trigger while setting up (the comment spam limit would stop it).
    await t.as('postgres', 'set session_replication_role = replica');
    try {
      await t.as(
        'postgres',
        `with p as (select id from public.posts where author_id = $2 limit 1),
              made as (insert into public.comments (post_id, author_id, body)
                       select p.id, $2, 'c' || g from p, generate_series(1, 300) g returning id)
         insert into public.comment_likes (user_id, comment_id) select $1, id from made`,
        [fan, author],
      );
    } finally {
      await t.as('postgres', 'set session_replication_role = origin');
    }
    expect(await failure(heart(fan, c))).toMatch(/rate_limited/);
    // Under the limit, it works.
    await t.as('postgres', "update public.comment_likes set created_at = now() - interval '2 hours' where user_id = $1", [fan]);
    await heart(fan, c);
  });
});
