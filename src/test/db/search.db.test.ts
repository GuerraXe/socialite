// @vitest-environment node
/**
 * Database rules for Stage 8 (search), proven against the real migrations in
 * PGlite: what matches, the stated order, paging, and that search never shows
 * anything the normal pages would hide (blocks, suspensions, deleted posts,
 * members hidden from signed-out visitors).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

const me = (id: string) => ({ user: id });
type Who = Parameters<TestDb['as']>[0];
const post = (author: string, body: string) => t.value<string>(me(author), 'select public.create_post($1)', [body]);
const people = async (who: Who, q: string) =>
  (await t.as<{ username: string }>(who, 'select username from public.search_members($1)', [q])).rows.map((r) => r.username);
const posts = async (who: Who, q: string, before?: { time: string; id: string }, limit = 20) =>
  (
    await t.as<{ id: string; created_at: string; body: string }>(
      who,
      `select id, created_at::text, card ->> 'body' as body from public.search_posts($1, $2, $3, $4)`,
      [q, before?.time ?? null, before?.id ?? null, limit],
    )
  ).rows;
const backdate = (postId: string, iso: string) => t.as('postgres', 'update public.posts set created_at = $2 where id = $1', [postId, iso]);

describe('searching people', () => {
  it('finds usernames and display names containing the words, in the stated order', async () => {
    await t.createMember('painter', { displayName: 'Pat Brush' });
    await t.createMember('paintball_fan', { displayName: 'Robin' });
    await t.createMember('oilpainter', { displayName: 'Oliver' });
    await t.createMember('quiet_one', { displayName: 'Painting Polly' });
    await t.createMember('nobody_here', { displayName: 'Someone' });
    // Exact username, then usernames starting with it, then display names starting with it, then the rest.
    expect(await people('anon', 'painter')).toEqual(['painter', 'oilpainter']);
    expect(await people('anon', 'paint')).toEqual(['paintball_fan', 'painter', 'quiet_one', 'oilpainter']);
    // A leading @ and capitals are ignored.
    expect(await people('anon', '@PAINTER')).toEqual(['painter', 'oilpainter']);
    expect(await people('anon', 'brush')).toEqual(['painter']);
  });

  it('treats % and _ as ordinary characters and finds nothing for an empty search', async () => {
    expect(await people('anon', '%')).toEqual([]);
    expect(await people('anon', '   ')).toEqual([]);
    expect(await people('anon', '@')).toEqual([]);
    expect(await people('anon', 'ball_f')).toEqual(['paintball_fan']);
    expect(await people('anon', 'l_f')).toEqual(['paintball_fan']);
  });

  it('breaks ties by follower count and caps results at 50', async () => {
    const a = await t.createMember('zedtie_a');
    const b = await t.createMember('zedtie_b');
    await t.as(me(a), 'insert into public.follows (followee_id) values ($1)', [b]);
    expect(await people('anon', 'zedtie')).toEqual(['zedtie_b', 'zedtie_a']);
    const n = await t.value<number>('anon', `select count(*)::int from public.search_members('a', 500)`);
    expect(n).toBeLessThanOrEqual(50);
  });

  it('hides blocked, suspended and guest-hidden members, like every other page', async () => {
    const viewer = await t.createMember('hidecheck_v');
    const blocked = await t.createMember('hidecheck_blocked');
    const shy = await t.createMember('hidecheck_shy');
    const bad = await t.createMember('hidecheck_bad');
    await t.as(me(viewer), 'select public.block_user($1)', [blocked]);
    await t.as(me(shy), 'update public.profiles set visible_to_guests = false where id = $1', [shy]);
    await t.as('postgres', `update public.profiles set suspended_at = now() where id = $1`, [bad]);
    expect(await people(me(viewer), 'hidecheck')).toEqual(['hidecheck_shy', 'hidecheck_v']);
    expect(await people(me(blocked), 'hidecheck')).toEqual(['hidecheck_blocked', 'hidecheck_shy']);
    expect(await people('anon', 'hidecheck')).toEqual(['hidecheck_blocked', 'hidecheck_v']);
  });
});

describe('searching posts', () => {
  it('needs every word, matches word starts, ignores # and capitals, newest first', async () => {
    const a = await t.createMember('poster_one');
    const p1 = await post(a, 'Painting the old bridge at sunset #art');
    const p2 = await post(a, 'Sunset run along the river');
    const p3 = await post(a, 'A new PAINT set arrived');
    await backdate(p1, '2026-12-01T10:00:00Z');
    await backdate(p2, '2026-12-02T10:00:00Z');
    await backdate(p3, '2026-12-03T10:00:00Z');
    expect((await posts('anon', 'sunset')).map((r) => r.id)).toEqual([p2, p1]);
    expect((await posts('anon', 'paint')).map((r) => r.id)).toEqual([p3, p1]);
    expect((await posts('anon', 'paint sunset')).map((r) => r.id)).toEqual([p1]);
    expect((await posts('anon', '#ART')).map((r) => r.id)).toEqual([p1]);
    expect((await posts('anon', 'sunset bridge')).map((r) => r.body)).toEqual(['Painting the old bridge at sunset #art']);
  });

  it('returns nothing for punctuation-only searches and survives odd characters', async () => {
    expect(await posts('anon', '')).toEqual([]);
    expect(await posts('anon', '!!! ### ...')).toEqual([]);
    expect(await posts('anon', `it's & | ! ( ) : * '`)).toEqual(expect.any(Array));
  });

  it('pages older results without repeats', async () => {
    const a = await t.createMember('pager_one');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = await post(a, `zebracrossing number ${i}`);
      await backdate(id, `2026-11-0${i + 1}T10:00:00Z`);
      ids.unshift(id);
    }
    const first = await posts('anon', 'zebracrossing', undefined, 2);
    const last = first[first.length - 1]!;
    const second = await posts('anon', 'zebracrossing', { time: last.created_at, id: last.id }, 10);
    expect([...first, ...second].map((r) => r.id)).toEqual(ids);
  });

  it('never shows deleted posts or posts by blocked, suspended or guest-hidden members', async () => {
    const viewer = await t.createMember('ghost_viewer');
    const blocked = await t.createMember('ghost_blocked');
    const shy = await t.createMember('ghost_shy');
    const bad = await t.createMember('ghost_bad');
    const deleter = await t.createMember('ghost_deleter');
    await post(blocked, 'quokka from blocked');
    await post(shy, 'quokka from shy');
    await post(bad, 'quokka from bad');
    const gone = await post(deleter, 'quokka deleted');
    await t.as(me(deleter), 'select public.delete_post($1)', [gone]);
    await t.as(me(viewer), 'select public.block_user($1)', [blocked]);
    await t.as(me(shy), 'update public.profiles set visible_to_guests = false where id = $1', [shy]);
    await t.as('postgres', `update public.profiles set suspended_at = now() where id = $1`, [bad]);
    const bodies = async (who: Who) => (await posts(who, 'quokka')).map((r) => r.body).sort();
    expect(await bodies(me(viewer))).toEqual(['quokka from shy']);
    expect(await bodies('anon')).toEqual(['quokka from blocked']);
  });

  it('runs both searches with the caller\'s own rights and lets visitors use them', async () => {
    const definer = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef and p.proname like 'search_%'`,
    );
    expect(definer.rows).toEqual([]);
    for (const fn of ['public.search_members(text, integer)', 'public.search_posts(text, timestamptz, uuid, integer)']) {
      expect(await t.value<boolean>('postgres', `select has_function_privilege('anon', $1, 'execute')`, [fn]), fn).toBe(true);
    }
  });
});
