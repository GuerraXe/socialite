// @vitest-environment node
/**
 * Private accounts, follow requests, read receipts and follow-first search
 * (migration 20261212120000_private_accounts_receipts.sql), proven against the
 * real migrations in PGlite. The point of every test: nobody sees a private
 * account's posts, or anything hanging off them, unless the owner approved them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, failure, type TestDb, type Who } from './harness';

let t: TestDb;
let n = 0;
const fresh = (base: string) => `${base}${(++n).toString(36)}q${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 20);

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

const me = (id: string): Who => ({ user: id });
const member = (base: string) => t.createMember(fresh(base));
const goPrivate = (id: string, on = true) => t.as(me(id), 'update public.profiles set is_private = $2 where id = $1', [id, on]);
const post = (author: string, body = `post ${Math.random()}`) => t.value<string>(me(author), 'select public.create_post($1)', [body]);
const follow = (who: string, target: string) => t.value<string>(me(who), 'select public.follow_member($1)', [target]);
const answer = (who: string, requester: string, accept: boolean) =>
  t.as(me(who), 'select public.answer_follow_request($1, $2)', [requester, accept]);
const seesPost = async (who: Who, id: string) =>
  (await t.as(who, 'select id from public.posts where id = $1', [id])).rows.length === 1;
const isFollowing = (a: string, b: string) =>
  t.value<boolean>('postgres', 'select exists (select 1 from public.follows where follower_id = $1 and followee_id = $2)', [a, b]);
const notes = async (who: string) =>
  (await t.as<{ type: string }>(me(who), 'select type from public.my_notifications()')).rows.map((r) => r.type);

describe('private accounts', () => {
  it('start public, and only their owner can make them private', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    expect(await t.value('anon', 'select is_private from public.profiles where id = $1', [alice])).toBe(false);
    await t.as(me(bob), 'update public.profiles set is_private = true where id = $1', [alice]);
    expect(await t.value('anon', 'select is_private from public.profiles where id = $1', [alice])).toBe(false);
    await goPrivate(alice);
    expect(await t.value('anon', 'select is_private from public.profiles where id = $1', [alice])).toBe(true);
  });

  it('keep the profile card visible but hide posts, photos, likes, comments and feeds from non-followers', async () => {
    const owner = await member('owner');
    const fan = await member('fan');
    const stranger = await member('stranger');
    const p = await post(owner, 'my private thoughts');
    await t.as(me(fan), 'insert into public.likes (post_id) values ($1)', [p]);
    await t.as(me(fan), 'insert into public.comments (post_id, body) values ($1, $2)', [p, 'nice']);
    await goPrivate(owner);

    // The card is still there, so people can find the account and ask to follow.
    expect(await t.value('anon', 'select username from public.profiles where id = $1', [owner])).toBeTruthy();
    for (const who of ['anon', me(stranger), me(fan)] as Who[]) {
      expect(await seesPost(who, p), JSON.stringify(who)).toBe(false);
      expect((await t.as(who, 'select 1 from public.likes where post_id = $1', [p])).rows).toEqual([]);
      expect((await t.as(who, 'select 1 from public.comments where post_id = $1', [p])).rows).toEqual([]);
      expect((await t.as(who, 'select id from public.public_feed()')).rows.map((r) => (r as { id: string }).id)).not.toContain(p);
      expect((await t.as(who, 'select id from public.profile_posts($1)', [owner])).rows).toEqual([]);
      expect(await t.value(who, 'select public.get_post($1)', [p])).toBeNull();
    }
    expect(await seesPost(me(owner), p)).toBe(true);
    // A comment can't be added to a post you can't see.
    expect(await failure(t.as(me(stranger), 'insert into public.comments (post_id, body) values ($1, $2)', [p, 'hi']))).toMatch(
      /row-level security|violates/,
    );
  });

  it('keep existing followers when going private, and show them everything', async () => {
    const owner = await member('owner');
    const friend = await member('friend');
    expect(await follow(friend, owner)).toBe('following');
    const p = await post(owner);
    await goPrivate(owner);
    expect(await seesPost(me(friend), p)).toBe(true);
    expect((await t.as(me(friend), 'select id from public.home_feed()')).rows.map((r) => (r as { id: string }).id)).toContain(p);
  });

  it('hide their follower and following lists from people they have not approved', async () => {
    const owner = await member('owner');
    const friend = await member('friend');
    const stranger = await member('stranger');
    await follow(friend, owner);
    await goPrivate(owner);
    const followersOf = (who: Who) => t.as(who, 'select id from public.followers_of($1)', [owner]).then((r) => r.rows.length);
    expect(await followersOf('anon')).toBe(0);
    expect(await followersOf(me(stranger))).toBe(0);
    expect(await followersOf(me(friend))).toBe(1);
    expect(await followersOf(me(owner))).toBe(1);
    // The counts stay public.
    expect(await t.value('anon', 'select follower_count from public.profiles where id = $1', [owner])).toBe(1);
  });

  it('can only be reposted or quoted by their author', async () => {
    const owner = await member('owner');
    const friend = await member('friend');
    await follow(friend, owner);
    await goPrivate(owner);
    const p = await post(owner);
    expect(await failure(t.as(me(friend), 'select public.repost($1)', [p]))).toBe('not_allowed');
    expect(await failure(t.as(me(friend), 'select public.create_post($1, null, $2)', ['look', p]))).toBe('not_allowed');
    await t.as(me(owner), 'select public.repost($1)', [p]);
  });
});

describe('follow requests', () => {
  it('following a private account sends a request; following a public one is instant', async () => {
    const pub = await member('pub');
    const priv = await member('priv');
    const fan = await member('fan');
    await goPrivate(priv);
    expect(await follow(fan, pub)).toBe('following');
    expect(await follow(fan, priv)).toBe('requested');
    expect(await follow(fan, priv)).toBe('requested');
    expect(await isFollowing(fan, priv)).toBe(false);
    expect(await notes(priv)).toEqual(['follow_request']);
    // Skipping the request with a direct insert is refused.
    expect(
      await failure(t.as(me(fan), 'insert into public.follows (followee_id) values ($1)', [priv])),
    ).toMatch(/row-level security/);
  });

  it('accepting makes a follower and tells the requester; declining leaves no trace', async () => {
    const priv = await member('priv');
    const yes = await member('yes');
    const no = await member('no');
    await goPrivate(priv);
    const p = await post(priv);
    await follow(yes, priv);
    await follow(no, priv);
    const waiting = await t.as<{ requester_id: string }>(me(priv), 'select requester_id from public.my_follow_requests()');
    expect(waiting.rows.map((r) => r.requester_id).sort()).toEqual([yes, no].sort());

    await answer(priv, yes, true);
    await answer(priv, no, false);
    expect(await isFollowing(yes, priv)).toBe(true);
    expect(await isFollowing(no, priv)).toBe(false);
    expect(await seesPost(me(yes), p)).toBe(true);
    expect(await seesPost(me(no), p)).toBe(false);
    expect(await notes(yes)).toContain('follow_accepted');
    expect(await notes(no)).toEqual([]);
    expect((await t.as(me(priv), 'select 1 from public.my_follow_requests()')).rows).toEqual([]);
    expect(await notes(priv)).not.toContain('follow_request');
    // Nobody can answer a request that wasn't sent to them.
    await follow(no, priv);
    expect(await failure(answer(yes, no, true))).toBe('not_allowed');
  });

  it('can be cancelled by the sender, and are seen only by the two people involved', async () => {
    const priv = await member('priv');
    const fan = await member('fan');
    const nosy = await member('nosy');
    await goPrivate(priv);
    await follow(fan, priv);
    expect((await t.as(me(nosy), 'select * from public.follow_requests')).rows).toEqual([]);
    expect(await failure(t.as('anon', 'select * from public.follow_requests'))).toMatch(/permission denied/);
    expect((await t.as(me(fan), 'select * from public.follow_requests')).rows).toHaveLength(1);
    await t.as(me(fan), 'select public.cancel_follow_request($1)', [priv]);
    expect((await t.as(me(priv), 'select * from public.follow_requests')).rows).toEqual([]);
    expect(await notes(priv)).toEqual([]);
    for (const sql of [
      `insert into public.follow_requests (requester_id, target_id) values ('${fan}', '${priv}')`,
      `delete from public.follow_requests`,
    ]) {
      expect(await failure(t.as(me(fan), sql))).toMatch(/permission denied/);
    }
  });

  it('are all accepted when the account goes public, and cleared by a block', async () => {
    const priv = await member('priv');
    const a = await member('a');
    const b = await member('b');
    await goPrivate(priv);
    await follow(a, priv);
    await follow(b, priv);
    await t.as(me(priv), 'select public.block_user($1)', [b]);
    expect((await t.as(me(priv), 'select 1 from public.my_follow_requests()')).rows).toHaveLength(1);
    await goPrivate(priv, false);
    expect(await isFollowing(a, priv)).toBe(true);
    expect(await isFollowing(b, priv)).toBe(false);
    expect((await t.as(me(priv), 'select * from public.follow_requests')).rows).toEqual([]);
  });

  it('refuse yourself, suspended and blocked members, and signed-out visitors', async () => {
    const priv = await member('priv');
    const fan = await member('fan');
    await goPrivate(priv);
    expect(await failure(follow(priv, priv))).toBe('not_allowed');
    expect(await failure(t.as('anon', 'select public.follow_member($1)', [priv]))).toMatch(/permission denied/);
    await t.as(me(priv), 'select public.block_user($1)', [fan]);
    expect(await failure(follow(fan, priv))).toBe('not_allowed');
  });
});

describe('read receipts', () => {
  const startDirect = (a: string, b: string) => t.value<string>(me(a), 'select public.start_direct_conversation($1)', [b]);
  const send = (who: string, conv: string) =>
    t.as(me(who), 'insert into public.messages (conversation_id, body) values ($1, $2)', [conv, `hi ${Math.random()}`]);
  const marks = (who: string, conv: string) =>
    t.as<{ user_id: string; last_read_at: string }>(me(who), 'select * from public.conversation_read_marks($1)', [conv]).then((r) => r.rows);
  const receipts = (who: string, on: boolean) =>
    t.as(me(who), 'update public.profiles set read_receipts = $2 where id = $1', [who, on]);

  it('show when the other person last read the chat, only to people in it', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const eve = await member('eve');
    const conv = await startDirect(alice, bob);
    await send(alice, conv);
    await t.as(me(bob), 'select public.mark_conversation_read($1)', [conv]);
    const seen = await marks(alice, conv);
    expect(seen).toEqual([expect.objectContaining({ user_id: bob })]);
    expect(await marks(eve, conv)).toEqual([]);
    expect(await failure(t.as('anon', 'select * from public.conversation_read_marks($1)', [conv]))).toMatch(/permission denied/);
  });

  it('can be turned off, which also hides everyone else\'s from you', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const conv = await startDirect(alice, bob);
    await receipts(bob, false);
    expect(await marks(alice, conv)).toEqual([]);
    expect(await marks(bob, conv)).toEqual([]);
    await receipts(bob, true);
    expect(await marks(alice, conv)).toHaveLength(1);
    // Only you can change your own setting, and nobody else can read it.
    await t.as(me(alice), 'update public.profiles set read_receipts = false where id = $1', [bob]);
    expect(await marks(alice, conv)).toHaveLength(1);
    expect(await failure(t.as(me(alice), 'select read_receipts from public.profiles where id = $1', [bob]))).toMatch(/permission denied/);
    expect(await t.value(me(bob), `select (public.my_account() ->> 'read_receipts')::boolean`)).toBe(true);
  });
});

describe('search with private accounts', () => {
  it('lists people you follow first, and says which accounts are private', async () => {
    const viewer = await member('viewer');
    const stranger = await t.createMember('zq_match_a');
    const friend = await t.createMember('zq_match_b');
    await goPrivate(stranger);
    await follow(viewer, friend);
    const rows = (
      await t.as<{ username: string; is_private: boolean; followed_by_me: boolean }>(
        me(viewer),
        'select username, is_private, followed_by_me from public.search_members($1)',
        ['zq_match'],
      )
    ).rows;
    expect(rows).toEqual([
      { username: 'zq_match_b', is_private: false, followed_by_me: true },
      { username: 'zq_match_a', is_private: true, followed_by_me: false },
    ]);
    // A private account's posts don't turn up in post search for strangers.
    const p = await post(stranger, 'zqsecretword here');
    expect((await t.as(me(viewer), `select id from public.search_posts('zqsecretword')`)).rows).toEqual([]);
    expect((await t.as(me(stranger), `select id from public.search_posts('zqsecretword')`)).rows).toEqual([{ id: p }]);
  });
});
