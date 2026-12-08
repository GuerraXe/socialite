// @vitest-environment node
/**
 * Stage 10 database rules: blocking, privacy settings, reports, moderation,
 * appeals, spam limits and the privacy audit, proven against the real
 * migrations running in PGlite.
 *
 * Every test acts as a specific role: a signed-out visitor (anon), a member,
 * a moderator, an admin, or the server itself. Nothing here relies on the
 * website hiding a button; each request goes straight to the database, the way
 * a tampered browser would send it.
 */
import { randomUUID } from 'node:crypto';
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

const me = (id: string): Who => ({ user: id });
const member = (base?: string, newcomer = false) => t.createMember(fresh(base), { newcomer });

async function staff(role: 'moderator' | 'admin', base = role.slice(0, 3)) {
  const id = await member(base);
  await t.as('postgres', 'insert into public.staff (user_id, role) values ($1, $2)', [id, role]);
  return id;
}

const post = (author: string, body = `post ${Math.random()}`) =>
  t.value<string>(me(author), `select public.create_post($1)`, [body]);
const comment = (author: string, postId: string, body = `comment ${Math.random()}`, parent: string | null = null) =>
  t.value<string>(me(author), 'insert into public.comments (post_id, body, parent_id) values ($1, $2, $3) returning id', [
    postId,
    body,
    parent,
  ]);
const follow = (a: string, b: string) => t.as(me(a), 'insert into public.follows (followee_id) values ($1)', [b]);
const block = (a: string, b: string) => t.as(me(a), 'select public.block_user($1)', [b]);
const unblock = (a: string, b: string) => t.as(me(a), 'select public.unblock_user($1)', [b]);
const startDirect = (a: string, b: string) => t.value<string>(me(a), 'select public.start_direct_conversation($1)', [b]);
const createGroup = (owner: string, members: string[], title = 'Group') =>
  t.value<string>(me(owner), 'select public.create_group($1, $2::uuid[])', [title, members]);
const send = (who: string, conv: string, body = `hi ${Math.random()}`) =>
  t.value<string>(me(who), 'insert into public.messages (conversation_id, body) values ($1, $2) returning id', [conv, body]);
const report = (who: string, type: string, id: string, reason = 'spam', details: string | null = null) =>
  t.value<{ id: string; already_reported: boolean }>(me(who), 'select public.report_content($1, $2, $3, $4)', [
    type,
    id,
    reason,
    details,
  ]);

/** Rows a role can see from a query. */
const count = async (who: Who, sql: string, params: unknown[] = []) => (await t.as(who, sql, params)).rows.length;
const seesPost = (who: Who, id: string) => count(who, 'select id from public.posts where id = $1', [id]);
const seesProfile = (who: Who, id: string) => count(who, 'select id from public.profiles where id = $1', [id]);
const seesComment = (who: Who, id: string) => count(who, 'select id from public.comments where id = $1', [id]);
const profileRow = (id: string) =>
  t.as<Record<string, unknown>>('postgres', 'select * from public.profiles where id = $1', [id]).then((r) => r.rows[0]!);
const notificationsBetween = (recipient: string, actor: string) =>
  t.value<number>('postgres', 'select count(*)::int from public.notifications where recipient_id = $1 and actor_id = $2', [
    recipient,
    actor,
  ]);

async function upload(owner: string, ext = 'webp', mime = 'image/webp', bucket = 'post-media') {
  const path = `${owner}/${randomUUID().replace(/-/g, '')}.${ext}`;
  await t.as(me(owner), 'insert into storage.objects (bucket_id, name, metadata) values ($1, $2, $3)', [
    bucket,
    path,
    JSON.stringify({ size: 1000, mimetype: mime }),
  ]);
  return path;
}
async function photoPost(owner: string) {
  const path = await upload(owner);
  const id = await t.value<string>(me(owner), 'select public.create_post($1, $2::jsonb)', [
    `photo ${Math.random()}`,
    JSON.stringify([{ path, kind: 'image', width: 10, height: 10 }]),
  ]);
  return { id, path };
}

// ===========================================================================
describe('blocking', () => {
  it('hides each person from the other, in both directions, but not from anyone else', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const carol = await member('carol');
    const alicePost = await post(alice);
    const bobPost = await post(bob);
    const bobComment = await comment(bob, await post(carol));
    await block(alice, bob);

    for (const [viewer, other, otherPost] of [
      [alice, bob, bobPost],
      [bob, alice, alicePost],
    ] as const) {
      expect(await seesProfile(me(viewer), other), 'profile').toBe(0);
      expect(await seesPost(me(viewer), otherPost), 'post').toBe(0);
      expect(await t.value(me(viewer), 'select public.get_post($1)', [otherPost])).toBeNull();
      const feed = await t.as<{ id: string }>(me(viewer), 'select id from public.public_feed(null, null, 100)');
      expect(feed.rows.map((r) => r.id)).not.toContain(otherPost);
    }
    expect(await seesComment(me(alice), bobComment)).toBe(0);

    // Carol and signed-out visitors still see both of them.
    for (const viewer of [me(carol), 'anon' as const]) {
      expect(await seesPost(viewer, alicePost)).toBe(1);
      expect(await seesPost(viewer, bobPost)).toBe(1);
      expect(await seesComment(viewer, bobComment)).toBe(1);
    }
  });

  it('stops every interaction both ways: follow, like, comment, reply, repost, quote', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const carol = await member('carol');
    const alicePost = await post(alice);
    const bobPost = await post(bob);
    const carolPost = await post(carol);
    const aliceComment = await comment(alice, carolPost);
    await block(alice, bob);

    for (const [actor, target, targetPost] of [
      [bob, alice, alicePost],
      [alice, bob, bobPost],
    ] as const) {
      expect(await failure(follow(actor, target)), 'follow').toMatch(/row-level security|permission/);
      expect(
        await failure(t.as(me(actor), 'insert into public.likes (post_id) values ($1)', [targetPost])),
        'like',
      ).toMatch(/row-level security/);
      expect(await failure(comment(actor, targetPost)), 'comment').toMatch(/row-level security/);
      expect(await failure(t.as(me(actor), 'select public.repost($1)', [targetPost])), 'repost').toBe('post_not_found');
      expect(
        await failure(t.as(me(actor), `select public.create_post('quoting', '[]', $1)`, [targetPost])),
        'quote',
      ).toBe('post_not_found');
    }
    // Bob can't reply to Alice's comment on Carol's post either.
    expect(await failure(comment(bob, carolPost, 'reply', aliceComment))).toBe('comment_not_found');
  });

  it('removes follows between them (fixing the counts) and the notifications they sent each other', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    await follow(alice, bob);
    await follow(bob, alice);
    await t.as(me(bob), 'insert into public.likes (post_id) values ($1)', [await post(alice)]);
    expect(await notificationsBetween(alice, bob)).toBe(2); // follow + like

    await block(bob, alice);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.follows where $1 in (follower_id, followee_id)', [alice])).toBe(0);
    expect(await profileRow(alice)).toMatchObject({ follower_count: 0, following_count: 0 });
    expect(await profileRow(bob)).toMatchObject({ follower_count: 0, following_count: 0 });
    expect(await notificationsBetween(alice, bob)).toBe(0);
    expect(await notificationsBetween(bob, alice)).toBe(0);
  });

  it('sends no new notifications across a block', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const carol = await member('carol');
    await block(alice, bob);
    // In a group they share, Bob's message notifies nobody (messages are counted on
    // the Messages tab instead), and his like notifies Carol but never Alice.
    const group = await createGroup(carol, [alice, bob]);
    await send(bob, group);
    expect(await notificationsBetween(alice, bob)).toBe(0);
    expect(await notificationsBetween(carol, bob)).toBe(0);
    const carolsPost = await t.value<string>(me(carol), 'select public.create_post($1)', ['hello group']);
    await t.as(me(bob), 'insert into public.likes (post_id) values ($1)', [carolsPost]);
    expect(await notificationsBetween(carol, bob)).toBe(1);
    expect(await notificationsBetween(alice, bob)).toBe(0);
  });

  it('closes chats both ways: no new chat, no messages in an old one, no group invitations', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const carol = await member('carol');
    const existing = await startDirect(alice, bob);
    await send(alice, existing, 'before the block');
    await block(alice, bob);

    expect(await failure(startDirect(bob, alice))).toBe('cannot_message');
    expect(await failure(startDirect(alice, bob))).toBe('cannot_message');
    expect(await failure(send(bob, existing))).toBe('cannot_message');
    expect(await failure(send(alice, existing))).toBe('cannot_message');
    expect(await failure(createGroup(bob, [alice]))).toBe('cannot_message');
    const group = await createGroup(carol, [alice]);
    // Carol may still add Bob: the block is between Alice and Bob only.
    expect(await t.value<number>(me(carol), 'select public.add_group_members($1, $2::uuid[])', [group, [bob]])).toBe(1);
  });

  it("hides group messages between them, and only between them", async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const carol = await member('carol');
    const group = await createGroup(carol, [alice, bob]);
    await block(alice, bob);
    const fromBob = await send(bob, group);
    const fromAlice = await send(alice, group);
    const visible = (who: string) =>
      t.as<{ id: string }>(me(who), 'select id from public.messages where conversation_id = $1', [group]).then((r) =>
        r.rows.map((x) => x.id),
      );
    expect(await visible(alice)).not.toContain(fromBob);
    expect(await visible(bob)).not.toContain(fromAlice);
    expect(await visible(carol)).toEqual(expect.arrayContaining([fromBob, fromAlice]));
  });

  it('keeps block lists private: only the blocker can see them, and nobody reads the table', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    await block(alice, bob);
    const mine = await t.as<{ id: string }>(me(alice), 'select id from public.my_blocks()');
    expect(mine.rows.map((r) => r.id)).toEqual([bob]);
    expect((await t.as(me(bob), 'select id from public.my_blocks()')).rows).toEqual([]);
    for (const who of ['anon', me(alice), me(bob)] as const) {
      expect(await failure(t.as(who, 'select * from public.blocks'))).toMatch(/permission denied/);
    }
    expect(await failure(t.as('anon', 'select public.block_user($1)', [bob]))).toMatch(/permission denied/);
    // The blocker can find the profile they hid, to unblock it; the blocked person learns nothing from this.
    const name = (await profileRow(bob)).username as string;
    expect(await t.value(me(alice), 'select public.blocked_profile($1)', [name])).toMatchObject({ id: bob });
    expect(await t.value(me(bob), 'select public.blocked_profile($1)', [(await profileRow(alice)).username])).toBeNull();
  });

  it("can't block yourself, and unblocking restores visibility but not follows", async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    expect(await failure(block(alice, alice))).toBe('not_allowed');
    await follow(bob, alice);
    await block(alice, bob);
    await block(alice, bob); // twice is harmless
    await unblock(alice, bob);
    expect(await seesProfile(me(bob), alice)).toBe(1);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.follows where follower_id = $1', [bob])).toBe(0);
  });
});

// ===========================================================================
describe('privacy settings', () => {
  it('hides a profile, its posts and its comments from signed-out visitors when asked', async () => {
    const shy = await member('shy');
    const other = await member('other');
    const shyPost = await post(shy);
    const shyComment = await comment(shy, await post(other));
    await t.as(me(shy), 'update public.profiles set visible_to_guests = false where id = $1', [shy]);

    expect(await seesProfile('anon', shy)).toBe(0);
    expect(await seesPost('anon', shyPost)).toBe(0);
    expect(await seesComment('anon', shyComment)).toBe(0);
    expect(await t.value('anon', 'select public.get_post($1)', [shyPost])).toBeNull();
    // Members still see everything.
    expect(await seesProfile(me(other), shy)).toBe(1);
    expect(await seesPost(me(other), shyPost)).toBe(1);
  });

  it('hides follow lists when asked, from guests and members, but not from the member themselves', async () => {
    const quiet = await member('quiet');
    const fan = await member('fan');
    const idol = await member('idol');
    const stranger = await member('stranger');
    await follow(fan, quiet);
    await follow(quiet, idol);
    await t.as(me(quiet), 'update public.profiles set show_follow_lists = false where id = $1', [quiet]);

    const followers = (who: Who, id: string) =>
      t.as<{ id: string }>(who, 'select id from public.followers_of($1)', [id]).then((r) => r.rows.map((x) => x.id));
    const following = (who: Who, id: string) =>
      t.as<{ id: string }>(who, 'select id from public.following_of($1)', [id]).then((r) => r.rows.map((x) => x.id));

    for (const viewer of ['anon', me(stranger)] as const) {
      expect(await followers(viewer, quiet)).toEqual([]);
      expect(await following(viewer, quiet)).toEqual([]);
      // ...and they don't show up in other people's lists either.
      expect(await followers(viewer, idol)).not.toContain(quiet);
    }
    expect(await followers(me(quiet), quiet)).toEqual([fan]);
    expect(await following(me(quiet), quiet)).toEqual([idol]);
    // The fan still sees their own follow (so the Follow button stays right).
    expect(await count(me(fan), 'select 1 from public.follows where follower_id = $1 and followee_id = $2', [fan, quiet])).toBe(1);
    // The counts stay public.
    expect(await profileRow(quiet)).toMatchObject({ follower_count: 1, following_count: 1 });
  });

  it('lets members choose who can start a chat with them or add them to a group', async () => {
    const picky = await member('picky');
    const friend = await member('friend');
    const stranger = await member('stranger');
    await follow(picky, friend);
    const old = await startDirect(stranger, picky);

    await t.as(me(picky), `update public.profiles set message_policy = 'following' where id = $1`, [picky]);
    expect(await startDirect(friend, picky)).toBeTruthy();
    const other = await member('other');
    expect(await failure(startDirect(other, picky))).toBe('cannot_message');
    expect(await failure(createGroup(other, [picky]))).toBe('cannot_message');
    expect(await startDirect(stranger, picky)).toBe(old); // existing chats carry on
    await send(stranger, old);

    await t.as(me(picky), `update public.profiles set message_policy = 'nobody' where id = $1`, [picky]);
    const third = await member('third');
    expect(await failure(startDirect(third, picky))).toBe('cannot_message');
    expect(await failure(t.as(me(picky), `update public.profiles set message_policy = 'robots' where id = $1`, [picky]))).toMatch(
      /check constraint/,
    );
  });

  it("lets members change only their own settings, and keeps them private", async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const res = await t.as(me(bob), 'update public.profiles set visible_to_guests = false where id = $1', [alice]);
    expect(res.affectedRows).toBe(0);
    expect((await profileRow(alice)).visible_to_guests).toBe(true);
    for (const col of ['visible_to_guests', 'message_policy', 'suspension_reason', 'banned_at', 'suspension_ends_at']) {
      expect(await failure(t.as(me(bob), `select ${col} from public.profiles where id = $1`, [alice])), col).toMatch(
        /permission denied/,
      );
    }
    expect(await t.value(me(alice), 'select public.my_account()')).toMatchObject({
      visible_to_guests: true,
      show_follow_lists: true,
      message_policy: 'everyone',
      staff_role: null,
      banned: false,
    });
  });
});

// ===========================================================================
describe('reports', () => {
  it('lets members report posts, comments and profiles, keeping a copy of what was reported', async () => {
    const author = await member('author');
    const reporter = await member('rep');
    const p = await post(author, 'buy cheap pills');
    const c = await comment(author, p, 'rude words');
    for (const [type, id] of [
      ['post', p],
      ['comment', c],
      ['profile', author],
    ] as const) {
      const r = await report(reporter, type, id, 'spam', '  it is spam  ');
      expect(r.already_reported).toBe(false);
      const row = (await t.as<Record<string, unknown>>('postgres', 'select * from public.reports where id = $1', [r.id])).rows[0]!;
      expect(row).toMatchObject({ reporter_id: reporter, target_owner_id: author, status: 'open', details: 'it is spam' });
    }
    const snap = (await t.as<{ snapshot: Record<string, unknown> }>('postgres', `select snapshot from public.reports where target_id = $1`, [p]))
      .rows[0]!.snapshot;
    expect(snap).toMatchObject({ body: 'buy cheap pills' });
    // Reporting the same thing again while it's open doesn't make a second report.
    expect((await report(reporter, 'post', p)).already_reported).toBe(true);
  });

  it("refuses reports of your own content, of missing content, and with a bad reason or details", async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const p = await post(alice);
    expect(await failure(report(alice, 'post', p))).toBe('not_allowed');
    expect(await failure(report(alice, 'profile', alice))).toBe('not_allowed');
    expect(await failure(report(bob, 'post', randomUUID()))).toBe('post_not_found');
    expect(await failure(report(bob, 'comment', randomUUID()))).toBe('comment_not_found');
    expect(await failure(report(bob, 'post', p, 'boring'))).toBe('invalid_report');
    expect(await failure(report(bob, 'post', p, 'spam', 'x'.repeat(1001)))).toBe('invalid_report');
    expect(await failure(report(bob, 'message', p))).toBe('invalid_report');
    await t.as(me(alice), 'select public.delete_post($1)', [p]);
    expect(await failure(report(bob, 'post', p))).toBe('post_not_found');
    expect(await failure(t.as('anon', `select public.report_content('post', $1, 'spam')`, [p]))).toMatch(/permission denied/);
  });

  it('shows reporters only their own reports, and nobody else any', async () => {
    const author = await member('author');
    const reporter = await member('rep');
    const snoop = await member('snoop');
    const r = await report(reporter, 'profile', author, 'harassment');
    const mine = await t.as<{ id: string; status: string }>(me(reporter), 'select id, status from public.my_reports()');
    expect(mine.rows).toEqual([{ id: r.id, status: 'open' }]);
    expect((await t.as(me(author), 'select id from public.my_reports()')).rows).toEqual([]);
    for (const who of ['anon', me(author), me(snoop), me(reporter)] as const) {
      expect(await failure(t.as(who, 'select * from public.reports'))).toMatch(/permission denied/);
    }
  });

  it('limits reports to 20 an hour', async () => {
    const reporter = await member('rep');
    const targets = await Promise.all(Array.from({ length: 21 }, () => member('tgt')));
    for (const target of targets.slice(0, 20)) await report(reporter, 'profile', target);
    expect(await failure(report(reporter, 'profile', targets[20]!))).toBe('rate_limited');
  });
});

// ===========================================================================
describe('staff permissions (enforced in the database, not the website)', () => {
  it('refuses every moderation function to members and signed-out visitors, changing nothing', async () => {
    const victim = await member('victim');
    const p = await post(victim);
    const c = await comment(victim, p);
    const plain = await member('plain');
    const r = await report(plain, 'post', p);
    const calls: [string, unknown[]][] = [
      ['select * from public.mod_reports()', []],
      ['select public.mod_report($1)', [r.id]],
      ['select public.mod_member($1)', [(await profileRow(victim)).username]],
      ['select * from public.mod_log()', []],
      ['select * from public.mod_appeals()', []],
      ['select * from public.mod_staff()', []],
      ['select public.mod_remove_post($1, $2)', [p, 'reason']],
      ['select public.mod_restore_post($1, $2)', [p, 'reason']],
      ['select public.mod_remove_comment($1, $2)', [c, 'reason']],
      ['select public.mod_restore_comment($1, $2)', [c, 'reason']],
      ['select public.mod_clear_profile($1, $2::text[], $3)', [victim, ['bio'], 'reason']],
      ['select public.mod_suspend($1, 3, $2)', [victim, 'reason']],
      ['select public.mod_unsuspend($1, $2)', [victim, 'reason']],
      ['select public.mod_ban($1, $2)', [victim, 'reason']],
      ['select public.mod_unban($1, $2)', [victim, 'reason']],
      [`select public.mod_resolve_report($1, 'dismissed')`, [r.id]],
      ['select public.mod_decide_appeal($1, true, $2)', [randomUUID(), 'reason']],
      [`select public.admin_set_staff_role($1, 'admin')`, [(await profileRow(plain)).username]],
    ];
    for (const [sql, params] of calls) {
      expect(await failure(t.as(me(plain), sql, params)), sql).toBe('not_allowed');
      expect(await failure(t.as('anon', sql, params)), sql).toMatch(/permission denied/);
    }
    expect(await seesPost('anon', p)).toBe(1);
    expect(await seesComment('anon', c)).toBe(1);
    expect(await profileRow(victim)).toMatchObject({ suspended_at: null, banned_at: null });
    expect(await t.value<number>('postgres', 'select count(*)::int from public.staff where user_id = $1', [plain])).toBe(0);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.moderation_actions where target_user_id = $1', [victim])).toBe(0);
  });

  it('keeps the staff, history and appeal tables away from everyone, staff included', async () => {
    const mod = await staff('moderator');
    for (const who of ['anon', me(mod)] as const) {
      for (const table of ['staff', 'moderation_actions', 'appeals', 'reports']) {
        expect(await failure(t.as(who, `select * from public.${table}`)), table).toMatch(/permission denied/);
      }
    }
    expect(
      await failure(t.as(me(mod), `insert into public.staff (user_id, role) values ($1, 'admin')`, [mod])),
    ).toMatch(/permission denied/);
  });

  it('gives moderators the queue, removal and suspension, but keeps bans and the team for admins', async () => {
    const mod = await staff('moderator');
    const admin = await staff('admin');
    const victim = await member('victim');
    expect((await t.as(me(mod), 'select * from public.mod_reports()')).rows).toBeDefined();
    await t.as(me(mod), 'select public.mod_suspend($1, 2, $2)', [victim, 'spamming']);
    expect(await failure(t.as(me(mod), 'select public.mod_ban($1, $2)', [victim, 'spam']))).toBe('not_allowed');
    expect(
      await failure(t.as(me(mod), `select public.admin_set_staff_role($1, 'moderator')`, [(await profileRow(victim)).username])),
    ).toBe('not_allowed');
    await t.as(me(admin), 'select public.mod_ban($1, $2)', [victim, 'repeated spam']);
    expect(await profileRow(victim)).toMatchObject({ suspension_ends_at: null });
    expect((await profileRow(victim)).banned_at).not.toBeNull();
    expect(await failure(t.as(me(mod), 'select public.mod_unsuspend($1, $2)', [victim, 'oops']))).toBe('is_banned');
  });

  it("stops staff acting on themselves, moderators on staff, and admins on other admins", async () => {
    const mod = await staff('moderator');
    const mod2 = await staff('moderator');
    const admin = await staff('admin');
    const admin2 = await staff('admin');
    expect(await failure(t.as(me(mod), 'select public.mod_suspend($1, 1, $2)', [mod, 'me']))).toBe('not_allowed');
    expect(await failure(t.as(me(mod), 'select public.mod_suspend($1, 1, $2)', [mod2, 'rival']))).toBe('not_allowed');
    expect(await failure(t.as(me(mod), 'select public.mod_suspend($1, 1, $2)', [admin, 'boss']))).toBe('not_allowed');
    expect(await failure(t.as(me(mod), 'select public.mod_remove_post($1, $2)', [await post(admin), 'x']))).toBe('not_allowed');
    expect(await failure(t.as(me(admin), 'select public.mod_ban($1, $2)', [admin2, 'coup']))).toBe('not_allowed');
    expect(
      await failure(t.as(me(admin), 'select public.admin_set_staff_role($1, null)', [(await profileRow(admin2)).username])),
    ).toBe('not_allowed');
    expect(
      await failure(t.as(me(admin), `select public.admin_set_staff_role($1, 'moderator')`, [(await profileRow(admin)).username])),
    ).toBe('not_allowed');
    // Admins can act on moderators: a suspended moderator loses their powers at once.
    await t.as(me(admin), 'select public.mod_suspend($1, 1, $2)', [mod2, 'abuse of powers']);
    expect(await failure(t.as(me(mod2), 'select * from public.mod_reports()'))).toBe('not_allowed');
    expect(await t.value(me(mod2), 'select public.my_account()')).toMatchObject({ staff_role: null, suspended: true });
  });

  it('lets admins add and remove moderators, and records it', async () => {
    const admin = await staff('admin');
    const helper = await member('helper');
    const name = (await profileRow(helper)).username as string;
    await t.as(me(admin), `select public.admin_set_staff_role($1, 'moderator')`, [name]);
    expect(await t.value(me(helper), 'select public.my_account()')).toMatchObject({ staff_role: 'moderator' });
    expect((await t.as(me(helper), 'select * from public.mod_reports()')).rows).toBeDefined();
    await t.as(me(admin), 'select public.admin_set_staff_role($1, null)', [name]);
    expect(await failure(t.as(me(helper), 'select * from public.mod_reports()'))).toBe('not_allowed');
    const log = await t.as<{ action: string }>(
      'postgres',
      'select action from public.moderation_actions where target_user_id = $1 order by created_at',
      [helper],
    );
    expect(log.rows.map((r) => r.action)).toEqual(['add_staff', 'remove_staff']);
  });
});

// ===========================================================================
describe('moderation decisions', () => {
  it('removes a post for everyone, closes its reports, logs it, and can restore it', async () => {
    const mod = await staff('moderator');
    const author = await member('author');
    const reporter = await member('rep');
    const other = await member('other');
    const p = await post(author, 'something awful');
    await t.as(me(other), 'select public.repost($1)', [p]);
    const r1 = await report(reporter, 'post', p);
    const r2 = await report(other, 'post', p, 'hate');
    expect((await profileRow(author)).post_count).toBe(1);

    await t.as(me(mod), 'select public.mod_remove_post($1, $2, $3)', [p, 'Hate speech', r1.id]);
    for (const viewer of ['anon', me(other), me(author)] as const) expect(await seesPost(viewer, p)).toBe(0);
    expect((await profileRow(author)).post_count).toBe(0);
    const statuses = await t.as<{ id: string; status: string }>('postgres', 'select id, status from public.reports where target_id = $1', [p]);
    expect(statuses.rows.every((x) => x.status === 'actioned')).toBe(true);
    expect(statuses.rows.map((x) => x.id).sort()).toEqual([r1.id, r2.id].sort());
    // The author can't edit, delete or "undo" it.
    expect(await failure(t.as(me(author), 'select public.edit_post($1, $2)', [p, 'innocent']))).toBe('post_not_found');
    expect(await failure(t.as(me(author), 'select public.delete_post($1)', [p]))).toBe('post_not_found');

    await t.as(me(mod), 'select public.mod_restore_post($1, $2)', [p, 'Reviewed again: allowed']);
    expect(await seesPost('anon', p)).toBe(1);
    expect((await profileRow(author)).post_count).toBe(1);
    const log = await t.as<{ action: string; reason: string; actor_id: string }>(
      'postgres',
      `select action, reason, actor_id from public.moderation_actions where post_id = $1 order by created_at`,
      [p],
    );
    expect(log.rows).toEqual([
      { action: 'remove_post', reason: 'Hate speech', actor_id: mod },
      { action: 'restore_post', reason: 'Reviewed again: allowed', actor_id: mod },
    ]);
    expect(await failure(t.as(me(mod), 'select public.mod_remove_post($1, $2)', [p, '   ']))).toBe('reason_required');
  });

  it("erases a removed post's files: staff may delete exactly those, nobody may delete live ones", async () => {
    const mod = await staff('moderator');
    const author = await member('author');
    const removed = await photoPost(author);
    const live = await photoPost(author);
    const paths = await t.value<string[]>(me(mod), 'select public.mod_remove_post($1, $2)', [removed.id, 'Graphic violence']);
    expect(paths).toEqual([removed.path]);
    const del = (who: string, path: string) =>
      t.as(me(who), `delete from storage.objects where bucket_id = 'post-media' and name = $1`, [path]);
    expect((await del(mod, live.path)).affectedRows).toBe(0);
    expect((await del(await member('rando'), removed.path)).affectedRows).toBe(0);
    expect((await del(mod, removed.path)).affectedRows).toBe(1);
    // After a restore, the photo stays gone (it can't come back), but the words return.
    await t.as(me(mod), 'select public.mod_restore_post($1, $2)', [removed.id, 'Mistake']);
    expect((await t.value<{ media: unknown[] }>('anon', 'select public.get_post($1)', [removed.id])).media).toEqual([]);
  });

  it('removes a comment with its replies, and a restore brings back exactly those', async () => {
    const mod = await staff('moderator');
    const author = await member('author');
    const other = await member('other');
    const p = await post(other);
    const c = await comment(author, p);
    const keep = await comment(other, p, 'reply one', c);
    const gone = await comment(other, p, 'reply two', c);
    await t.as(me(other), 'select public.delete_comment($1)', [gone]); // deleted by its author earlier
    await t.as(me(mod), 'select public.mod_remove_comment($1, $2)', [c, 'Harassment']);
    for (const id of [c, keep]) expect(await seesComment('anon', id)).toBe(0);
    expect(await t.value<number>('anon', 'select comment_count from public.posts where id = $1', [p])).toBe(0);
    await t.as(me(mod), 'select public.mod_restore_comment($1, $2)', [c, 'Context made it fine']);
    expect(await seesComment('anon', c)).toBe(1);
    expect(await seesComment('anon', keep)).toBe(1);
    expect(await seesComment('anon', gone)).toBe(0);
    expect(await t.value<number>('anon', 'select comment_count from public.posts where id = $1', [p])).toBe(2);
  });

  it('clears offending profile fields and returns the picture files to erase', async () => {
    const mod = await staff('moderator');
    const target = await member('target');
    const avatar = await upload(target, 'webp', 'image/webp', 'avatars');
    await t.as(me(target), `update public.profiles set bio = 'offensive', display_name = 'Rude', avatar_path = $2 where id = $1`, [
      target,
      avatar,
    ]);
    const res = await t.value<{ avatars: string[] }>(me(mod), `select public.mod_clear_profile($1, '{bio,avatar}', 'Offensive')`, [target]);
    expect(res.avatars).toEqual([avatar]);
    expect(await profileRow(target)).toMatchObject({ bio: null, avatar_path: null, display_name: 'Rude' });
    expect((await t.as(me(mod), `delete from storage.objects where bucket_id = 'avatars' and name = $1`, [avatar])).affectedRows).toBe(1);
    expect(await failure(t.as(me(mod), `select public.mod_clear_profile($1, '{password}', 'x')`, [target]))).toBe('bad_request');
  });

  it('suspends: hides the member, stops them acting, tells them why, and ends on time', async () => {
    const mod = await staff('moderator');
    const bad = await member('bad');
    const p = await post(bad);
    await t.as(me(mod), 'select public.mod_suspend($1, 7, $2)', [bad, 'Spam links']);
    expect(await seesProfile('anon', bad)).toBe(0);
    expect(await seesPost('anon', p)).toBe(0);
    expect(await failure(post(bad))).toBe('not_allowed');
    const acct = await t.value<Record<string, unknown>>(me(bad), 'select public.my_account()');
    expect(acct).toMatchObject({ suspended: true, banned: false, suspension_reason: 'Spam links' });
    expect(acct.suspension_ends_at).toBeTruthy();
    expect(await failure(t.as(me(mod), 'select public.mod_suspend($1, 0, $2)', [bad, 'x']))).toBe('invalid_duration');
    expect(await failure(t.as(me(mod), 'select public.mod_suspend($1, 366, $2)', [bad, 'x']))).toBe('invalid_duration');

    // Time passes: the next time they open the site, the suspension is over.
    await t.as('postgres', `update public.profiles set suspension_ends_at = now() - interval '1 minute' where id = $1`, [bad]);
    expect(await t.value(me(bad), 'select public.my_account()')).toMatchObject({ suspended: false, suspension_reason: null });
    expect(await seesPost('anon', p)).toBe(1);
    const last = await t.as<{ action: string; actor_id: string | null }>(
      'postgres',
      'select action, actor_id from public.moderation_actions where target_user_id = $1 order by created_at desc limit 1',
      [bad],
    );
    expect(last.rows[0]).toEqual({ action: 'suspension_expired', actor_id: null });
  });

  it('also lifts finished suspensions when staff open the report queue', async () => {
    const mod = await staff('moderator');
    const bad = await member('bad');
    await t.as(me(mod), 'select public.mod_suspend($1, 1, $2)', [bad, 'Cooling off']);
    await t.as('postgres', `update public.profiles set suspension_ends_at = now() - interval '1 minute' where id = $1`, [bad]);
    await t.as(me(mod), 'select * from public.mod_reports()');
    expect((await profileRow(bad)).suspended_at).toBeNull();
  });

  it('bans permanently: no end date, staff role removed, only an admin can lift it', async () => {
    const admin = await staff('admin');
    const mod = await staff('moderator');
    const admin2 = await staff('admin');
    await t.as(me(admin2), 'select public.mod_ban($1, $2)', [mod, 'Leaked reports']);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.staff where user_id = $1', [mod])).toBe(0);
    await t.as('postgres', `update public.profiles set suspension_ends_at = null where id = $1`, [mod]);
    expect(await t.value(me(mod), 'select public.my_account()')).toMatchObject({ suspended: true, banned: true });
    await t.as(me(admin), 'select public.mod_unban($1, $2)', [mod, 'Appeal accepted']);
    expect(await profileRow(mod)).toMatchObject({ suspended_at: null, banned_at: null });
  });

  it('dismisses reports, but never lets staff judge a report about themselves', async () => {
    const mod = await staff('moderator');
    const reporter = await member('rep');
    const target = await member('target');
    const r = await report(reporter, 'profile', target);
    await t.as(me(mod), `select public.mod_resolve_report($1, 'dismissed', 'Not against the rules')`, [r.id]);
    expect(await failure(t.as(me(mod), `select public.mod_resolve_report($1, 'dismissed')`, [r.id]))).toBe('report_not_found');
    const aboutMod = await report(reporter, 'profile', mod);
    expect(await failure(t.as(me(mod), `select public.mod_resolve_report($1, 'dismissed')`, [aboutMod.id]))).toBe('not_allowed');
    // The reporter sees the outcome.
    const mine = await t.as<{ status: string }>(me(reporter), 'select status from public.my_reports() where id = $1', [r.id]);
    expect(mine.rows[0]!.status).toBe('dismissed');
  });

  it("shows staff the report, the content as it is now, and the author's history, even after the author deletes it", async () => {
    const mod = await staff('moderator');
    const author = await member('author');
    const reporter = await member('rep');
    const p = await post(author, 'threatening words');
    const r = await report(reporter, 'post', p, 'violence', 'They threatened me');
    await t.as(me(author), 'select public.delete_post($1)', [p]);
    const detail = await t.value<Record<string, any>>(me(mod), 'select public.mod_report($1)', [r.id]);
    expect(detail).toMatchObject({
      reason: 'violence',
      details: 'They threatened me',
      snapshot: { body: 'threatening words' },
      current: { deleted: true, removed: false },
      reporter: { id: reporter },
      owner: { id: author },
    });
    const queue = await t.as<{ id: string }>(me(mod), `select id from public.mod_reports('open')`);
    expect(queue.rows.map((x) => x.id)).toContain(r.id);
  });

  it('keeps the moderation history append-only, even for the database owner', async () => {
    const mod = await staff('moderator');
    const target = await member('target');
    await t.as(me(mod), 'select public.mod_suspend($1, 1, $2)', [target, 'First warning']);
    expect(
      await failure(t.as('postgres', `update public.moderation_actions set reason = 'nothing happened' where target_user_id = $1`, [target])),
    ).toBe('moderation_history_is_append_only');
    expect(await failure(t.as('postgres', 'delete from public.moderation_actions where target_user_id = $1', [target]))).toBe(
      'moderation_history_is_append_only',
    );
    const entries = await t.as<{ entry: { action: string; actor: { id: string } } }>(
      me(mod),
      'select entry from public.mod_log($1)',
      [target],
    );
    expect(entries.rows.map((x) => x.entry.action)).toEqual(['suspend']);
    expect(entries.rows[0]!.entry.actor.id).toBe(mod);
  });

  it('gives moderators no way to read private messages', async () => {
    const res = await t.as<{ proname: string; src: string }>(
      'postgres',
      `select p.proname, p.prosrc as src from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
       where ns.nspname in ('public', 'private') and (p.proname like 'mod\\_%' or p.proname like 'admin\\_set%'
             or p.proname in ('report_json', 'action_json', 'mod_person'))`,
    );
    expect(res.rows.length).toBeGreaterThan(10);
    for (const row of res.rows) expect(row.src, row.proname).not.toMatch(/public\.messages|conversation/);
  });
});

// ===========================================================================
describe('account standing and appeals', () => {
  it("shows members the decisions about them, without the moderator's identity, and lets them appeal once", async () => {
    const mod = await staff('moderator');
    const bad = await member('bad');
    await t.as(me(mod), 'select public.mod_suspend($1, 3, $2)', [bad, 'Spam']);
    const standing = await t.value<{ suspended: boolean; actions: Record<string, unknown>[] }>(me(bad), 'select public.my_standing()');
    expect(standing.suspended).toBe(true);
    expect(standing.actions).toHaveLength(1);
    expect(standing.actions[0]).toMatchObject({ action: 'suspend', reason: 'Spam', appealable: true, appeal: null });
    expect(JSON.stringify(standing)).not.toContain(mod);

    const actionId = standing.actions[0]!.id as string;
    // A suspended member can still appeal.
    await t.as(me(bad), 'select public.submit_appeal($1, $2)', [actionId, 'I was sharing my own shop, sorry.']);
    expect(await failure(t.as(me(bad), 'select public.submit_appeal($1, $2)', [actionId, 'again']))).toBe('already_appealed');
    const other = await member('other');
    expect(await failure(t.as(me(other), 'select public.submit_appeal($1, $2)', [actionId, 'me too']))).toBe('appeal_not_allowed');
    expect(await failure(t.as('anon', 'select public.submit_appeal($1, $2)', [actionId, 'x']))).toMatch(/permission denied/);
  });

  it('granting a suspension appeal lifts it; denying keeps it; both are recorded', async () => {
    const mod = await staff('moderator');
    const a = await member('a');
    const b = await member('b');
    for (const who of [a, b]) await t.as(me(mod), 'select public.mod_suspend($1, 5, $2)', [who, 'Spam']);
    const appeal = async (who: string) => {
      const s = await t.value<{ actions: { id: string }[] }>(me(who), 'select public.my_standing()');
      return t.value<string>(me(who), 'select public.submit_appeal($1, $2)', [s.actions[0]!.id, 'Please reconsider.']);
    };
    const ap1 = await appeal(a);
    const ap2 = await appeal(b);
    const open = await t.as<{ id: string }>(me(mod), `select id from public.mod_appeals('open')`);
    expect(open.rows.map((x) => x.id)).toEqual(expect.arrayContaining([ap1, ap2]));
    await t.as(me(mod), 'select public.mod_decide_appeal($1, true, $2)', [ap1, 'Fair enough']);
    await t.as(me(mod), 'select public.mod_decide_appeal($1, false, $2)', [ap2, 'The links were spam']);
    expect((await profileRow(a)).suspended_at).toBeNull();
    expect((await profileRow(b)).suspended_at).not.toBeNull();
    const sb = await t.value<{ actions: { action: string; appeal: { status: string; decision_note: string } | null }[] }>(
      me(b),
      'select public.my_standing()',
    );
    expect(sb.actions.find((x) => x.action === 'suspend')!.appeal).toMatchObject({ status: 'denied', decision_note: 'The links were spam' });
    expect(await failure(t.as(me(mod), 'select public.mod_decide_appeal($1, true, $2)', [ap1, 'again']))).toBe('appeal_not_found');
  });

  it('restores removed content when its appeal is granted, and needs an admin for ban appeals', async () => {
    const mod = await staff('moderator');
    const admin = await staff('admin');
    const author = await member('author');
    const p = await post(author, 'satire, honestly');
    await t.as(me(mod), 'select public.mod_remove_post($1, $2)', [p, 'Misinformation']);
    let s = await t.value<{ actions: { id: string; action: string; excerpt: string }[] }>(me(author), 'select public.my_standing()');
    expect(s.actions[0]).toMatchObject({ action: 'remove_post', excerpt: 'satire, honestly' });
    const ap = await t.value<string>(me(author), 'select public.submit_appeal($1, $2)', [s.actions[0]!.id, 'It is satire.']);
    await t.as(me(mod), 'select public.mod_decide_appeal($1, true, $2)', [ap, 'Clearly satire']);
    expect(await seesPost('anon', p)).toBe(1);

    await t.as(me(admin), 'select public.mod_ban($1, $2)', [author, 'Ban evasion']);
    s = await t.value(me(author), 'select public.my_standing()');
    const banAppeal = await t.value<string>(me(author), 'select public.submit_appeal($1, $2)', [s.actions[0]!.id, 'Not me.']);
    expect(await failure(t.as(me(mod), 'select public.mod_decide_appeal($1, true, $2)', [banAppeal, 'ok']))).toBe('not_allowed');
    await t.as(me(admin), 'select public.mod_decide_appeal($1, true, $2)', [banAppeal, 'Proven to be someone else']);
    expect(await profileRow(author)).toMatchObject({ suspended_at: null, banned_at: null });
  });

  it("can't appeal a decision that was already reversed, and staff can't decide their own appeal", async () => {
    const mod = await staff('moderator');
    const admin = await staff('admin');
    const author = await member('author');
    const p = await post(author);
    await t.as(me(mod), 'select public.mod_remove_post($1, $2)', [p, 'Spam']);
    await t.as(me(mod), 'select public.mod_restore_post($1, $2)', [p, 'Mistake']);
    const s = await t.value<{ actions: { id: string; action: string; appealable: boolean }[] }>(me(author), 'select public.my_standing()');
    const removal = s.actions.find((x) => x.action === 'remove_post')!;
    expect(removal.appealable).toBe(false);
    expect(await failure(t.as(me(author), 'select public.submit_appeal($1, $2)', [removal.id, 'x']))).toBe('appeal_not_allowed');

    const modPost = await post(mod);
    await t.as(me(admin), 'select public.mod_remove_post($1, $2)', [modPost, 'Off topic']);
    const ms = await t.value<{ actions: { id: string }[] }>(me(mod), 'select public.my_standing()');
    const own = await t.value<string>(me(mod), 'select public.submit_appeal($1, $2)', [ms.actions[0]!.id, 'Mine was fine']);
    expect(await failure(t.as(me(mod), 'select public.mod_decide_appeal($1, true, $2)', [own, 'Granting myself']))).toBe('not_allowed');
  });
});

// ===========================================================================
describe('spam limits', () => {
  it('gives new accounts lower posting limits for their first day', async () => {
    const newbie = await member('newbie', true);
    for (let i = 0; i < 10; i++) await post(newbie);
    expect(await failure(post(newbie))).toBe('rate_limited');
    expect(await t.value(me(newbie), 'select public.my_account()')).toBeTruthy();
  });

  it('refuses the same post a third time in a day (ignoring upper/lower case)', async () => {
    const spammer = await member('spammer');
    await post(spammer, 'Visit my shop');
    await post(spammer, 'visit my SHOP');
    expect(await failure(post(spammer, 'VISIT MY SHOP'))).toBe('duplicate_content');
    await post(spammer, 'Something else entirely');
  });

  it('limits links per post, comment and message: 10, or 2 for a new account, including edits', async () => {
    const regular = await member('regular');
    const newbie = await member('newbie', true);
    const links = (k: number) => Array.from({ length: k }, (_, i) => `https://example.com/${i}`).join(' ');
    await post(regular, links(10));
    expect(await failure(post(regular, links(11)))).toBe('too_many_links');
    await post(newbie, links(2));
    expect(await failure(post(newbie, links(3)))).toBe('too_many_links');
    const p = await post(regular, 'plain');
    expect(await failure(t.as(me(regular), 'select public.edit_post($1, $2)', [p, links(11)]))).toBe('too_many_links');
    expect(await failure(comment(newbie, p, links(3)))).toBe('too_many_links');
    const c = await comment(regular, p, 'fine');
    expect(await failure(t.as(me(regular), 'update public.comments set body = $2 where id = $1', [c, links(11)]))).toBe('too_many_links');
    const chat = await startDirect(newbie, regular);
    expect(await failure(send(newbie, chat, links(3)))).toBe('too_many_links');
  });

  it('refuses the same comment pasted a fourth time in an hour', async () => {
    const spammer = await member('spammer');
    const victims = await Promise.all([1, 2, 3, 4].map(async () => post(await member('v'))));
    for (const p of victims.slice(0, 3)) await comment(spammer, p, 'Follow me!');
    expect(await failure(comment(spammer, victims[3]!, 'follow me!'))).toBe('duplicate_content');
  });

  it('refuses the same message sent into a 4th chat within an hour', async () => {
    const spammer = await member('spammer');
    const chats = await Promise.all([1, 2, 3, 4].map(async () => startDirect(spammer, await member('dm'))));
    for (const c of chats.slice(0, 3)) await send(spammer, c, 'Cheap followers here');
    expect(await failure(send(spammer, chats[3]!, 'cheap FOLLOWERS here'))).toBe('duplicate_content');
    // Repeating yourself inside one chat is fine.
    await send(spammer, chats[0]!, 'ok');
    await send(spammer, chats[0]!, 'ok');
  });

  it('limits new accounts to 5 new chats an hour and 10 messages a minute', async () => {
    const newbie = await member('newbie', true);
    const others = await Promise.all(Array.from({ length: 6 }, () => member('o')));
    for (const o of others.slice(0, 5)) await startDirect(newbie, o);
    expect(await failure(startDirect(newbie, others[5]!))).toBe('rate_limited');
    const chat = await startDirect(newbie, others[0]!);
    for (let i = 0; i < 10; i++) await send(newbie, chat, `m${i}`);
    expect(await failure(send(newbie, chat, 'one more'))).toBe('rate_limited');
  });

  it('limits a new account to 1 video and 10 photos a day', async () => {
    const newbie = await member('newbie', true);
    const video = async () => {
      const path = await upload(newbie, 'mp4', 'video/mp4');
      return t.as(me(newbie), 'select public.create_post($1, $2::jsonb)', [
        `clip ${Math.random()}`,
        JSON.stringify([{ path, kind: 'video', width: 10, height: 10, duration_ms: 1000 }]),
      ]);
    };
    await video();
    expect(await failure(video())).toBe('rate_limited');
  });

  it('caps uploads per day in the Storage rules, so unused uploads can\'t fill the storage', async () => {
    const newbie = await member('newbie', true);
    for (let i = 0; i < 30; i++) await upload(newbie);
    expect(await failure(upload(newbie))).toMatch(/row-level security/);
    const regular = await member('regular');
    for (let i = 0; i < 20; i++) await upload(regular, 'webp', 'image/webp', 'avatars');
    expect(await failure(upload(regular, 'webp', 'image/webp', 'avatars'))).toMatch(/row-level security/);
  });

  it('limits sign-ups to 3 a day per network address, storing only a keyed hash', async () => {
    const hash = `hmac-${randomUUID()}`;
    const signUp = async (ipHash: string | null) =>
      t.as('service', 'select public.admin_create_profile($1, $2, null, null, $3)', [await t.createUser(), fresh('s'), ipHash]);
    for (let i = 0; i < 3; i++) await signUp(hash);
    expect(await failure(signUp(hash))).toBe('signup_limited');
    await signUp(`hmac-${randomUUID()}`); // another address is fine
    for (const who of ['anon', me(await member())] as const) {
      expect(await failure(t.as(who, 'select * from private.signup_log'))).toMatch(/permission denied/);
    }
    // Nothing that looks like an IP address is stored.
    const stored = await t.as<{ ip_hash: string }>('postgres', 'select ip_hash from private.signup_log');
    for (const row of stored.rows) expect(row.ip_hash).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  it('pauses sign-ups site-wide after 100 new accounts in an hour', async () => {
    const recent = await t.value<number>('postgres', `select count(*)::int from public.profiles where created_at > now() - interval '1 hour'`);
    for (let i = recent; i < 100; i++) await t.createMember(fresh('w'), { newcomer: true });
    expect(await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [await t.createUser(), fresh('late')]))).toBe(
      'signups_busy',
    );
    // Put the clock back for the tests that follow.
    await t.as('postgres', `update public.profiles set created_at = created_at - interval '3 days'`);
  });
});

// ===========================================================================
describe('deleting your own content', () => {
  it('lets the sender delete their own message for everyone, and nobody else delete it', async () => {
    const alice = await member('alice');
    const bob = await member('bob');
    const chat = await startDirect(alice, bob);
    const m = await send(alice, chat);
    expect(await failure(t.as(me(bob), 'select public.delete_message($1)', [m]))).toBe('message_not_found');
    expect(await failure(t.as(me(bob), 'delete from public.messages where id = $1', [m]))).toMatch(/permission denied/);
    await t.as(me(alice), 'select public.delete_message($1)', [m]);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.messages where id = $1', [m])).toBe(0);
    // Group events written by the database can't be deleted.
    const group = await createGroup(alice, [bob]);
    const event = await t.value<string>('postgres', `select id from public.messages where conversation_id = $1 and kind = 'created'`, [group]);
    expect(await failure(t.as(me(alice), 'select public.delete_message($1)', [event]))).toBe('message_not_found');
    expect(await failure(t.as('anon', 'select public.delete_message($1)', [m]))).toMatch(/permission denied/);
  });
});

// ===========================================================================
describe('account deletion', () => {
  it('keeps reports a member filed (without their name), and closes and erases reports about them', async () => {
    const mod = await staff('moderator');
    const leaver = await member('leaver');
    const other = await member('other');
    const filed = await report(leaver, 'profile', other);
    const p = await post(leaver, 'reported words');
    const about = await report(other, 'post', p);
    await t.as(me(mod), 'select public.mod_suspend($1, 1, $2)', [leaver, 'Spam']);
    const username = (await profileRow(leaver)).username;
    await block(leaver, other);

    await t.as('postgres', 'delete from auth.users where id = $1', [leaver]);

    const rows = await t.as<{ id: string; reporter_id: string | null; status: string; snapshot: unknown }>(
      'postgres',
      'select id, reporter_id, status, snapshot from public.reports where id in ($1, $2)',
      [filed.id, about.id],
    );
    const byId = Object.fromEntries(rows.rows.map((r) => [r.id, r]));
    expect(byId[filed.id]).toMatchObject({ reporter_id: null, status: 'open' });
    expect(byId[about.id]).toMatchObject({ status: 'closed', snapshot: null });
    // The history still reads correctly, by name, without a link to the deleted account.
    const log = await t.as<{ target_user_id: string | null; target_username: string }>(
      'postgres',
      `select target_user_id, target_username from public.moderation_actions where target_username = $1`,
      [username],
    );
    expect(log.rows).toEqual([{ target_user_id: null, target_username: username }]);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.blocks where blocker_id = $1', [leaver])).toBe(0);
  });
});

// ===========================================================================
describe('privacy audit: what each role can reach', () => {
  /** Every (table.column) in public that this role may SELECT. */
  async function readable(role: string) {
    const res = await t.as<{ c: string }>(
      'postgres',
      `select c.table_name || '.' || c.column_name as c
       from information_schema.columns c
       join pg_tables tb on tb.schemaname = c.table_schema and tb.tablename = c.table_name
       where c.table_schema = 'public'
         and has_column_privilege($1, format('%I.%I', c.table_schema, c.table_name), c.column_name, 'SELECT')
       order by 1`,
      [role],
    );
    return res.rows.map((r) => r.c);
  }

  it('lets signed-out visitors read only public profile and post data', async () => {
    expect(await readable('anon')).toEqual([
      'comment_likes.comment_id',
      'comment_likes.created_at',
      'comment_likes.user_id',
      'comments.author_id',
      'comments.body',
      'comments.created_at',
      'comments.edited_at',
      'comments.id',
      'comments.like_count',
      'comments.parent_id',
      'comments.post_id',
      'comments.reply_count',
      'follows.created_at',
      'follows.followee_id',
      'follows.follower_id',
      'likes.created_at',
      'likes.post_id',
      'likes.user_id',
      'post_media.alt_text',
      'post_media.duration_ms',
      'post_media.height',
      'post_media.id',
      'post_media.kind',
      'post_media.mime_type',
      'post_media.position',
      'post_media.post_id',
      'post_media.storage_path',
      'post_media.width',
      'posts.author_id',
      'posts.body',
      'posts.comment_count',
      'posts.created_at',
      'posts.edited_at',
      'posts.id',
      'posts.is_repost',
      'posts.like_count',
      'posts.repost_count',
      'posts.repost_of_id',
      'profiles.avatar_path',
      'profiles.bio',
      'profiles.created_at',
      'profiles.display_name',
      'profiles.follower_count',
      'profiles.following_count',
      'profiles.header_path',
      'profiles.id',
      'profiles.is_private',
      'profiles.post_count',
      'profiles.show_follow_lists',
      'profiles.username',
    ]);
  });

  it('gives signed-in members only those plus their own messages and notifications', async () => {
    const extra = (await readable('authenticated')).filter(
      (c) => !c.startsWith('conversation') && !c.startsWith('messages.') && !c.startsWith('notifications.') && !c.startsWith('follow_requests.'),
    );
    expect(extra).toEqual(await readable('anon'));
  });

  it('never exposes private account columns, moderation state or internal tables to anyone', async () => {
    const all = [...(await readable('anon')), ...(await readable('authenticated'))].join(' ');
    for (const secret of [
      'recovery_confirmed_at',
      'username_changed_at',
      'username_skeleton',
      'suspended_at',
      'suspension_reason',
      'banned_at',
      'visible_to_guests',
      'message_policy',
      'last_read_at',
      'removed_by',
      'removal_reason',
      'blocks.',
      'reports.',
      'staff.',
      'moderation_actions.',
      'appeals.',
      'username_holds.',
      'reserved_usernames.',
      'read_receipts',
    ]) {
      expect(all, secret).not.toContain(secret);
    }
  });

  it('lets signed-out visitors write nothing at all', async () => {
    const res = await t.as<{ t: string }>(
      'postgres',
      `select tablename as t from pg_tables where schemaname = 'public'
         and (has_table_privilege('anon', format('%I.%I', schemaname, tablename), 'INSERT')
              or has_table_privilege('anon', format('%I.%I', schemaname, tablename), 'UPDATE')
              or has_table_privilege('anon', format('%I.%I', schemaname, tablename), 'DELETE'))`,
    );
    expect(res.rows).toEqual([]);
    const cols = await t.as<{ c: string }>(
      'postgres',
      `select table_name || '.' || column_name as c from information_schema.columns where table_schema = 'public'
         and (has_column_privilege('anon', format('%I.%I', table_schema, table_name), column_name, 'INSERT')
              or has_column_privilege('anon', format('%I.%I', table_schema, table_name), column_name, 'UPDATE'))`,
    );
    expect(cols.rows).toEqual([]);
  });

  it('lets signed-out visitors run only the public reading functions', async () => {
    const res = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') order by 1`,
    );
    expect(res.rows.map((r) => r.proname)).toEqual([
      'can_see_posts_of',
      'followers_of',
      'following_of',
      'get_post',
      'is_clean_text',
      'newest_members',
      'popular_members',
      'post_card',
      'post_card_flat',
      'post_card_quote',
      'post_comments',
      'profile_posts',
      'public_feed',
      'search_members',
      'search_posts',
      'search_query',
      'username_skeleton',
      'username_status',
    ]);
  });

  it('keeps the private schema and its tables (sign-up log, helpers) unreachable', async () => {
    for (const role of ['anon', 'authenticated']) {
      expect(await t.value<boolean>('postgres', `select has_schema_privilege($1, 'private', 'usage')`, [role])).toBe(false);
    }
  });

  it('turns on row level security for every new table', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_tables where schemaname = 'public'
         and tablename in ('blocks', 'reports', 'staff', 'moderation_actions', 'appeals') and rowsecurity order by 1`,
    );
    expect(res.rows.map((r) => r.tablename)).toEqual(['appeals', 'blocks', 'moderation_actions', 'reports', 'staff']);
  });
});
