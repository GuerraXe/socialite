// @vitest-environment node
/**
 * Database rules for Stage 4 (posts, follows, feeds, header images), proven
 * against the real migrations running in PGlite. Each test acts as a specific
 * fake user, or as a signed-out visitor, exactly as the website would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, failure, type TestDb } from './harness';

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
const post = (author: string, body: string) =>
  t.value<string>(me(author), 'select public.create_post($1)', [body]);
const follow = (follower: string, followee: string) =>
  t.as(me(follower), 'insert into public.follows (followee_id) values ($1)', [followee]);
const counts = (id: string) =>
  t
    .as<{ post_count: number; follower_count: number; following_count: number }>(
      'anon',
      'select post_count, follower_count, following_count from public.profiles where id = $1',
      [id],
    )
    .then((r) => r.rows[0]);
type FeedRow = { id: string; body: string; created_at: string; author_id: string; author_username: string };
/** Sets a post's time directly, so ordering tests don't depend on how fast the test runs. */
const backdate = (postId: string, iso: string) =>
  t.as('postgres', 'update public.posts set created_at = $2 where id = $1', [postId, iso]);

describe('schema safety', () => {
  it('turns on row level security for the new tables', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_tables where schemaname = 'public' and tablename in ('posts', 'follows') and rowsecurity`,
    );
    expect(res.rows.map((r) => r.tablename).sort()).toEqual(['follows', 'posts']);
  });

  it('keeps the home feed away from signed-out visitors, but lets them read everything public', async () => {
    const can = (fn: string) =>
      t.value<boolean>('postgres', `select has_function_privilege('anon', $1, 'execute')`, [fn]);
    expect(await can('public.home_feed(timestamptz, uuid, integer)')).toBe(false);
    expect(await can('public.delete_post(uuid)')).toBe(false);
    for (const fn of [
      'public.public_feed(timestamptz, uuid, integer)',
      'public.profile_posts(uuid, timestamptz, uuid, integer)',
      'public.followers_of(uuid, timestamptz, uuid, integer)',
      'public.following_of(uuid, timestamptz, uuid, integer)',
      'public.newest_members(timestamptz, uuid, integer)',
      'public.popular_members(integer, uuid, integer)',
    ]) {
      expect(await can(fn), fn).toBe(true);
    }
  });

  it('runs every feed and list function with the caller\'s own rights', async () => {
    const res = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef
         and p.proname in ('public_feed','home_feed','profile_posts','followers_of','following_of','newest_members','popular_members')`,
    );
    expect(res.rows).toEqual([]);
  });
});

describe('posts', () => {
  it('lets a member post as themselves, and anyone read it', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await post(alice, 'Hello, SociaLite!');
    const row = (await t.as<{ author_id: string; body: string }>('anon', 'select author_id, body from public.posts where id = $1', [id])).rows[0];
    expect(row).toEqual({ author_id: alice, body: 'Hello, SociaLite!' });
  });

  it('refuses posts from signed-out visitors', async () => {
    expect(await failure(t.as('anon', `insert into public.posts (body) values ('hi')`))).toMatch(/permission denied/);
  });

  it('refuses a signed-in user with no profile (sign-up never finished)', async () => {
    const ghost = await t.createUser();
    expect(await failure(post(ghost, 'hi'))).toMatch(/not_allowed/);
  });

  it('refuses a suspended member', async () => {
    const bad = await t.createMember(fresh('bad'));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [bad]);
    expect(await failure(post(bad, 'hi'))).toMatch(/not_allowed/);
  });

  it('never lets anyone insert posts directly, so nobody can post as somebody else', async () => {
    const alice = await t.createMember(fresh('alice'));
    const mallory = await t.createMember(fresh('mal'));
    expect(
      await failure(t.as(me(mallory), 'insert into public.posts (author_id, body) values ($1, $2)', [alice, 'I am alice'])),
    ).toMatch(/permission denied/);
  });

  it('never lets users choose the id, time or deleted flag', async () => {
    const alice = await t.createMember(fresh('alice'));
    for (const col of ['id', 'created_at', 'deleted_at']) {
      const value = col === 'id' ? '00000000-0000-4000-8000-000000000001' : '2000-01-01T00:00:00Z';
      expect(
        await failure(t.as(me(alice), `insert into public.posts (body, ${col}) values ('x', $1)`, [value])),
        col,
      ).toMatch(/permission denied/);
    }
  });

  it('enforces the body rules: 1–5,000 characters, trimmed, no hidden characters', async () => {
    const alice = await t.createMember(fresh('alice'));
    for (const bad of ['', '   ', ' padded', 'padded\n', 'x'.repeat(5001), 'zero​width', 'tab\there']) {
      expect(await failure(post(alice, bad)), JSON.stringify(bad)).toMatch(/posts_body_valid|invalid_post/);
    }
    expect(await post(alice, 'x'.repeat(5000))).toBeTruthy();
    expect(await post(alice, 'two\n\nparagraphs 🎉')).toBeTruthy();
  });

  it('cannot be edited or hard-deleted directly by anyone', async () => {
    const alice = await t.createMember(fresh('alice'));
    const id = await post(alice, 'original');
    expect(await failure(t.as(me(alice), `update public.posts set body = 'changed' where id = $1`, [id]))).toMatch(/permission denied/);
    expect(await failure(t.as(me(alice), 'delete from public.posts where id = $1', [id]))).toMatch(/permission denied/);
    expect(await failure(t.as('anon', 'select deleted_at from public.posts'))).toMatch(/permission denied/);
  });

  it('lets only the author delete a post, which then disappears for everyone', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const id = await post(alice, 'soon gone');
    expect(await failure(t.as(me(bob), 'select public.delete_post($1)', [id]))).toMatch(/post_not_found/);
    expect(await failure(t.as('anon', 'select public.delete_post($1)', [id]))).toMatch(/permission denied/);

    await t.as(me(alice), 'select public.delete_post($1)', [id]);
    for (const who of ['anon', me(alice), me(bob)] as const) {
      expect((await t.as(who, 'select id from public.posts where id = $1', [id])).rows).toEqual([]);
    }
    expect(await failure(t.as(me(alice), 'select public.delete_post($1)', [id]))).toMatch(/post_not_found/);
  });

  it('hides a suspended member\'s posts from everyone else, but not from themselves', async () => {
    const sus = await t.createMember(fresh('sus'));
    const viewer = await t.createMember(fresh('view'));
    const id = await post(sus, 'before suspension');
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    for (const who of ['anon', me(viewer)] as const) {
      expect((await t.as(who, 'select id from public.posts where id = $1', [id])).rows).toEqual([]);
      expect((await t.as<FeedRow>(who, 'select * from public.public_feed(null, null, 100)')).rows.map((r) => r.id)).not.toContain(id);
    }
    expect((await t.as(me(sus), 'select id from public.posts where id = $1', [id])).rows).toHaveLength(1);
  });

  it('keeps the post count in step with posting and deleting', async () => {
    const alice = await t.createMember(fresh('alice'));
    const a = await post(alice, 'one');
    await post(alice, 'two');
    expect((await counts(alice)).post_count).toBe(2);
    await t.as(me(alice), 'select public.delete_post($1)', [a]);
    expect((await counts(alice)).post_count).toBe(1);
  });

  it('limits each member to 30 posts an hour', async () => {
    const busy = await t.createMember(fresh('busy'));
    for (let i = 0; i < 30; i++) await post(busy, `post ${i}`);
    expect(await failure(post(busy, 'one too many'))).toMatch(/rate_limited/);
    // Someone else is unaffected.
    expect(await post(await t.createMember(fresh('calm')), 'fine')).toBeTruthy();
  });
});

describe('follows', () => {
  it('lets a member follow and unfollow, and keeps both counts right', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    await follow(alice, bob);
    expect(await counts(alice)).toMatchObject({ following_count: 1, follower_count: 0 });
    expect(await counts(bob)).toMatchObject({ following_count: 0, follower_count: 1 });

    await t.as(me(alice), 'delete from public.follows where follower_id = $1 and followee_id = $2', [alice, bob]);
    expect(await counts(alice)).toMatchObject({ following_count: 0 });
    expect(await counts(bob)).toMatchObject({ follower_count: 0 });
  });

  it('shows who follows whom to everyone, including signed-out visitors', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    await follow(alice, bob);
    const rows = await t.as('anon', 'select follower_id from public.follows where followee_id = $1', [bob]);
    expect(rows.rows).toEqual([{ follower_id: alice }]);
  });

  it('refuses following yourself, following twice, and following as someone else', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    expect(await failure(follow(alice, alice))).toMatch(/follows_not_self/);
    await follow(alice, bob);
    expect(await failure(follow(alice, bob))).toMatch(/duplicate key/);
    const carol = await t.createMember(fresh('carol'));
    expect(
      await failure(t.as(me(carol), 'insert into public.follows (follower_id, followee_id) values ($1, $2)', [alice, carol])),
    ).toMatch(/permission denied/);
  });

  it('refuses signed-out visitors, unfinished sign-ups, suspended members, and hidden targets', async () => {
    const bob = await t.createMember(fresh('bob'));
    expect(await failure(t.as('anon', 'insert into public.follows (followee_id) values ($1)', [bob]))).toMatch(/permission denied/);
    expect(await failure(follow(await t.createUser(), bob))).toMatch(/row-level security/);

    const sus = await t.createMember(fresh('sus'));
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [sus]);
    expect(await failure(follow(sus, bob))).toMatch(/row-level security/);
    expect(await failure(follow(bob, sus))).toMatch(/row-level security/);
  });

  it('never lets someone remove another person\'s follow', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    const mallory = await t.createMember(fresh('mal'));
    await follow(alice, bob);
    await t.as(me(mallory), 'delete from public.follows where follower_id = $1', [alice]);
    await t.as('anon', 'delete from public.follows where follower_id = $1', [alice]).catch(() => undefined);
    expect((await counts(bob)).follower_count).toBe(1);
  });

  it('limits each member to 100 follows an hour', async () => {
    const eager = await t.createMember(fresh('eager'));
    const targets: string[] = [];
    for (let i = 0; i < 101; i++) targets.push(await t.createMember(fresh('t')));
    for (let i = 0; i < 100; i++) await follow(eager, targets[i]!);
    expect(await failure(follow(eager, targets[100]!))).toMatch(/rate_limited/);
  }, 60_000);
});

describe('feeds', () => {
  it('home feed: only people you follow plus yourself, newest first', async () => {
    const reader = await t.createMember(fresh('reader'));
    const friend = await t.createMember(fresh('friend'));
    const stranger = await t.createMember(fresh('stranger'));
    await follow(reader, friend);

    const p1 = await post(friend, 'friend old');
    const p2 = await post(stranger, 'stranger');
    const p3 = await post(reader, 'mine');
    const p4 = await post(friend, 'friend new');
    await backdate(p1, '2026-01-01T10:00:00Z');
    await backdate(p2, '2026-01-01T11:00:00Z');
    await backdate(p3, '2026-01-01T12:00:00Z');
    await backdate(p4, '2026-01-01T13:00:00Z');

    const rows = (
      await t.as<FeedRow>(
        me(reader),
        `select id, created_at, card->>'body' as body, card->'author'->>'id' as author_id,
                card->'author'->>'username' as author_username
         from public.home_feed(null, null, 50)`,
      )
    ).rows;
    expect(rows.map((r) => r.body)).toEqual(['friend new', 'mine', 'friend old']);
    expect(rows[0]).toMatchObject({ author_id: friend });
    expect(rows[0]!.author_username).toMatch(/^friend/);
  });

  it('home feed updates when you unfollow, and is empty for signed-out visitors', async () => {
    const reader = await t.createMember(fresh('reader'));
    const friend = await t.createMember(fresh('friend'));
    await follow(reader, friend);
    await post(friend, 'hello');
    expect((await t.as(me(reader), 'select * from public.home_feed()')).rows).toHaveLength(1);
    await t.as(me(reader), 'delete from public.follows where followee_id = $1', [friend]);
    expect((await t.as(me(reader), 'select * from public.home_feed()')).rows).toHaveLength(0);
    expect(await failure(t.as('anon', 'select * from public.home_feed()'))).toMatch(/permission denied/);
  });

  it('pages through posts with "older than" cursors without skipping or repeating, even with equal times', async () => {
    const author = await t.createMember(fresh('pager'));
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await post(author, `p${i}`));
    // Several posts share the exact same time, so paging must break ties by id.
    for (const [i, id] of ids.entries()) await backdate(id, `2026-02-01T00:00:0${Math.floor(i / 3)}Z`);

    const seen: string[] = [];
    let cursor: FeedRow | undefined;
    for (let page = 0; page < 5; page++) {
      const rows = (
        await t.as<FeedRow>(
          'anon',
          'select * from public.profile_posts($1, $2, $3, 3)',
          [author, cursor?.created_at ?? null, cursor?.id ?? null],
        )
      ).rows;
      seen.push(...rows.map((r) => r.id));
      if (rows.length < 3) break;
      cursor = rows[rows.length - 1];
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect(new Set(seen)).toEqual(new Set(ids));
  });

  it('public feed shows everyone\'s posts, newest first, to signed-out visitors', async () => {
    const a = await t.createMember(fresh('pa'));
    const b = await t.createMember(fresh('pb'));
    const x = await post(a, 'from a');
    const y = await post(b, 'from b');
    await backdate(x, '2099-01-01T00:00:00Z');
    await backdate(y, '2099-01-02T00:00:00Z');
    const rows = (await t.as<FeedRow>('anon', 'select * from public.public_feed(null, null, 2)')).rows;
    expect(rows.map((r) => r.id)).toEqual([y, x]);
  });

  it('caps the page size at 100', async () => {
    const rows = await t.as('anon', 'select * from public.public_feed(null, null, 100000)');
    expect(rows.rows.length).toBeLessThanOrEqual(100);
  });
});

describe('people lists', () => {
  type Member = { id: string; username: string; follower_count: number; listed_at: string };

  it('followers and following, most recent first, readable by anyone', async () => {
    const star = await t.createMember(fresh('star'));
    const f1 = await t.createMember(fresh('f1'));
    const f2 = await t.createMember(fresh('f2'));
    await follow(f1, star);
    await follow(f2, star);
    await t.as('postgres', 'update public.follows set created_at = $2 where follower_id = $1', [f1, '2026-01-01T00:00:00Z']);

    const followers = (await t.as<Member>('anon', 'select * from public.followers_of($1)', [star])).rows;
    expect(followers.map((r) => r.id)).toEqual([f2, f1]);
    const following = (await t.as<Member>('anon', 'select * from public.following_of($1)', [f1])).rows;
    expect(following.map((r) => r.id)).toEqual([star]);
  });

  it('popular accounts are sorted by follower count only, and skip accounts with none', async () => {
    const big = await t.createMember(fresh('big'));
    const small = await t.createMember(fresh('small'));
    const nobody = await t.createMember(fresh('nobody'));
    // Push "big" above every other test's accounts.
    const fans: string[] = [];
    for (let i = 0; i < 12; i++) fans.push(await t.createMember(fresh('fan')));
    for (const f of fans) await follow(f, big);
    await follow(fans[0]!, small);

    const rows = (await t.as<Member>('anon', 'select * from public.popular_members(null, null, 100)')).rows;
    const ids = rows.map((r) => r.id);
    expect(ids[0]).toBe(big);
    expect(rows[0]!.follower_count).toBe(12);
    // Other tests leave many one-follower accounts, so "small" can sit past the
    // first page: read every page before looking for it.
    const everyone = [...ids];
    for (let last: Member | undefined = rows[rows.length - 1]; last; ) {
      const page: Member[] = (
        await t.as<Member>('anon', 'select * from public.popular_members($1, $2, 100)', [last.follower_count, last.id])
      ).rows;
      everyone.push(...page.map((r) => r.id));
      last = page.length === 100 ? page[page.length - 1] : undefined;
    }
    expect(everyone).toContain(small);
    expect(everyone).not.toContain(nobody);
    const countsInOrder = rows.map((r) => r.follower_count);
    expect(countsInOrder).toEqual([...countsInOrder].sort((a, b) => b - a));

    // Paging continues below the last row.
    const next = (
      await t.as<Member>('anon', 'select * from public.popular_members($1, $2, 100)', [rows[0]!.follower_count, rows[0]!.id])
    ).rows;
    expect(next.map((r) => r.id)).not.toContain(big);
  }, 60_000);

  it('newest members come first and hide suspended accounts', async () => {
    const older = await t.createMember(fresh('older'));
    const newer = await t.createMember(fresh('newer'));
    const sus = await t.createMember(fresh('sus'));
    await t.as('postgres', `update public.profiles set created_at = '2099-05-01' where id = $1`, [older]);
    await t.as('postgres', `update public.profiles set created_at = '2099-05-02' where id = $1`, [newer]);
    await t.as('postgres', `update public.profiles set created_at = '2099-05-03', suspended_at = now() where id = $1`, [sus]);
    const rows = (await t.as<Member>('anon', 'select * from public.newest_members(null, null, 2)')).rows;
    expect(rows.map((r) => r.id)).toEqual([newer, older]);
  });
});

describe('header images', () => {
  it('lets members set a header inside their own folder only', async () => {
    const alice = await t.createMember(fresh('alice'));
    await t.as(me(alice), 'update public.profiles set header_path = $2 where id = $1', [alice, `${alice}/abc.webp`]);
    expect(await t.value('anon', 'select header_path from public.profiles where id = $1', [alice])).toBe(`${alice}/abc.webp`);
    const other = '00000000-0000-4000-8000-00000000abcd';
    expect(
      await failure(t.as(me(alice), 'update public.profiles set header_path = $2 where id = $1', [alice, `${other}/abc.webp`])),
    ).toMatch(/profiles_header_path_own_folder/);
    expect(await t.value<{ header_path: string }>(me(alice), 'select public.my_account()')).toMatchObject({
      header_path: `${alice}/abc.webp`,
    });
  });

  it('only allows uploads into the member\'s own headers folder', async () => {
    const alice = await t.createMember(fresh('alice'));
    const bob = await t.createMember(fresh('bob'));
    await t.as(me(alice), `insert into storage.objects (bucket_id, name) values ('headers', $1)`, [`${alice}/h.webp`]);
    expect(
      await failure(t.as(me(alice), `insert into storage.objects (bucket_id, name) values ('headers', $1)`, [`${bob}/h.webp`])),
    ).toMatch(/row-level security/);
    expect(
      await failure(t.as('anon', `insert into storage.objects (bucket_id, name) values ('headers', $1)`, [`${alice}/x.webp`])),
    ).toMatch(/row-level security/);
  });
});

describe('deleting an account', () => {
  it('removes their posts and follows and fixes everyone else\'s counts', async () => {
    const leaver = await t.createMember(fresh('leaver'));
    const friend = await t.createMember(fresh('friend'));
    await follow(leaver, friend);
    await follow(friend, leaver);
    const p = await post(leaver, 'bye');
    await t.as('postgres', 'delete from auth.users where id = $1', [leaver]);

    expect((await t.as('anon', 'select id from public.posts where id = $1', [p])).rows).toEqual([]);
    expect(await counts(friend)).toMatchObject({ follower_count: 0, following_count: 0 });
  });
});
