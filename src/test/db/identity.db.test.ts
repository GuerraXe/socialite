// @vitest-environment node
/**
 * Database rules for identity, proven against the real migration running in
 * PGlite. Each test signs in as a specific fake user (or none) and checks what
 * the database allows. These are the rules a tampered browser can't bypass.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, failure, type TestDb } from './harness';

let t: TestDb;
let n = 0;
/** A fresh, unique, valid username for each test. */
const fresh = (base = 'user') => `${base}${(++n).toString(36)}x${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 20);

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t?.close();
});

const profile = (id: string) =>
  t.as<Record<string, unknown>>('postgres', 'select * from public.profiles where id = $1', [id]).then((r) => r.rows[0]);

describe('schema safety', () => {
  it('turns on row level security for every table in the public schema', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_tables where schemaname = 'public' and not rowsecurity`,
    );
    expect(res.rows.map((r) => r.tablename)).toEqual([]);
  });

  it('lets signed-out visitors run only the username check (and the private-account check the post rules use)', async () => {
    const res = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
       order by 1`,
    );
    expect(res.rows.map((r) => r.proname)).toEqual(['can_see_posts_of', 'username_status']);
  });

  it('lets signed-in users run only the self-service account functions', async () => {
    const res = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef and has_function_privilege('authenticated', p.oid, 'execute')
       order by 1`,
    );
    // The mod_* and admin_* functions are callable by any member, but each one
    // checks the caller's staff role itself and refuses everyone else
    // (src/test/db/moderation.db.test.ts proves it for every one of them).
    expect(res.rows.map((r) => r.proname)).toEqual([
      'add_group_members',
      'admin_set_staff_role',
      'answer_follow_request',
      'block_user',
      'blocked_profile',
      'blocked_with_me',
      'can_see_posts_of',
      'can_upload',
      'cancel_follow_request',
      'change_username',
      'confirm_recovery_saved',
      'conversation_read_marks',
      'create_group',
      'create_post',
      'delete_comment',
      'delete_message',
      'delete_post',
      'edit_post',
      'file_is_moderated',
      'follow_member',
      'is_active_member',
      'is_conversation_member',
      'is_staff',
      'leave_group',
      'mark_conversation_read',
      'mark_notifications_read',
      'mod_appeals',
      'mod_ban',
      'mod_clear_profile',
      'mod_decide_appeal',
      'mod_log',
      'mod_member',
      'mod_remove_comment',
      'mod_remove_post',
      'mod_report',
      'mod_reports',
      'mod_resolve_report',
      'mod_restore_comment',
      'mod_restore_post',
      'mod_staff',
      'mod_suspend',
      'mod_unban',
      'mod_unsuspend',
      'my_account',
      'my_blocks',
      'my_follow_requests',
      'my_joined_at',
      'my_last_read_at',
      'my_reports',
      'my_standing',
      'remove_group_member',
      'rename_group',
      'report_content',
      'repost',
      'start_direct_conversation',
      'submit_appeal',
      'unblock_user',
      'undo_repost',
      'username_status',
    ]);
  });

  it('hides the reserved-name list and username holds from everyone but the server', async () => {
    const me = await t.createMember(fresh());
    for (const who of ['anon', { user: me }] as const) {
      expect(await failure(t.as(who, 'select * from public.reserved_usernames'))).toMatch(/permission denied/);
      expect(await failure(t.as(who, 'select * from public.username_holds'))).toMatch(/permission denied/);
    }
  });

  it('stores no recovery secret: profiles have no key, phrase or hash column', async () => {
    const res = await t.as<{ column_name: string }>(
      'postgres',
      `select column_name from information_schema.columns where table_schema = 'public'`,
    );
    const names = res.rows.map((r) => r.column_name).join(' ');
    expect(names).not.toMatch(/phrase|mnemonic|secret|private_key|seed|hash|password/i);
  });
});

describe('creating an account (admin_create_profile, used by the create-profile function)', () => {
  it('creates a profile, normalising the username and tidying the optional fields', async () => {
    const id = await t.createUser();
    const json = await t.value<Record<string, unknown>>(
      'service',
      'select public.admin_create_profile($1, $2, $3, $4)',
      [id, '  @Mixed_Case9 ', '  Mixed Case  ', '\n hello there \n'],
    );
    expect(json).toMatchObject({ id, username: 'mixed_case9', display_name: 'Mixed Case', bio: 'hello there' });
    expect(await profile(id)).toMatchObject({ username: 'mixed_case9', username_changed_at: null });
  });

  it('treats an empty display name and bio as "not set"', async () => {
    const id = await t.createUser();
    const name = fresh();
    await t.as('service', 'select public.admin_create_profile($1, $2, $3, $4)', [id, name, '   ', '']);
    expect(await profile(id)).toMatchObject({ display_name: null, bio: null, avatar_path: null });
  });

  it('refuses a duplicate username, ignoring upper/lower case', async () => {
    const name = fresh('dup');
    await t.createMember(name);
    for (const attempt of [name, name.toUpperCase(), `@${name}`]) {
      const other = await t.createUser();
      expect(
        await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [other, attempt])),
      ).toBe('username_taken');
    }
  });

  it('enforces uniqueness in the table itself, not only in the function', async () => {
    const name = fresh('raw');
    await t.createMember(name);
    const other = await t.createUser();
    const msg = await failure(
      t.as('postgres', 'insert into public.profiles (id, username) values ($1, $2)', [other, name]),
    );
    expect(msg).toMatch(/duplicate key value violates unique constraint "profiles_username_key"/);
  });

  it('refuses look-alike usernames (1 or i for l, 0 for o, extra underscores, rn for m)', async () => {
    await t.createMember('lollipop_mom');
    for (const lookAlike of ['l0llipop_mom', '1ollipop_mom', 'loiiipop_mom', 'lollipopmom', 'lollipop_rnom', 'lol_li_pop_mom']) {
      const other = await t.createUser();
      expect(
        await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [other, lookAlike])),
        lookAlike,
      ).toBe('username_too_similar');
    }
  });

  it('refuses reserved names and official-looking names', async () => {
    for (const reserved of ['admin', 'ADMIN', 'adm1n_', 'support', 'socialite', 'the_socialite_team', 'official_news', 'moderator2']) {
      const id = await t.createUser();
      const msg = await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [id, reserved]));
      expect(msg, reserved).toBe('username_reserved');
    }
  });

  it('refuses badly formed usernames', async () => {
    for (const bad of ['ab', 'a'.repeat(21), 'has space', 'émile', 'dash-name', '___', 'dot.name', '']) {
      const id = await t.createUser();
      expect(await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [id, bad])), bad).toBe(
        'username_invalid',
      );
    }
  });

  it('refuses invisible or direction-changing characters and over-long text', async () => {
    const cases: [string | null, string | null][] = [
      ['Ali​ce', null], // zero-width space
      ['‮ecila', null], // right-to-left override
      ['x'.repeat(51), null],
      [null, 'y'.repeat(301)],
      [null, 'bell\u0007'],
    ];
    for (const [displayName, bio] of cases) {
      const id = await t.createUser();
      const msg = await failure(
        t.as('service', 'select public.admin_create_profile($1, $2, $3, $4)', [id, fresh(), displayName, bio]),
      );
      expect(msg).toBe('invalid_profile');
    }
  });

  it('allows line breaks in a bio', async () => {
    const id = await t.createUser();
    await t.as('service', 'select public.admin_create_profile($1, $2, $3, $4)', [id, fresh(), 'Ok', 'line one\nline two']);
    expect((await profile(id)).bio).toBe('line one\nline two');
  });

  it('allows only one profile per user', async () => {
    const id = await t.createMember(fresh());
    expect(await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [id, fresh()]))).toBe(
      'already_has_profile',
    );
  });

  it('refuses a user id that Supabase Auth does not know', async () => {
    expect(
      await failure(
        t.as('service', 'select public.admin_create_profile($1, $2)', ['00000000-0000-0000-0000-000000000000', fresh()]),
      ),
    ).toBe('no_such_user');
  });

  it('can only be run by the server: not by visitors, and not by signed-in users for themselves', async () => {
    const id = await t.createUser();
    for (const who of ['anon', { user: id }] as const) {
      expect(await failure(t.as(who, 'select public.admin_create_profile($1, $2)', [id, fresh()]))).toMatch(
        /permission denied for function admin_create_profile/,
      );
    }
  });

  it('does not let a signed-in user insert a profile row directly', async () => {
    const id = await t.createUser();
    expect(
      await failure(t.as({ user: id }, 'insert into public.profiles (id, username) values ($1, $2)', [id, fresh()])),
    ).toMatch(/permission denied/);
  });
});

describe('username_status (the live "is this name free?" check)', () => {
  it('answers for signed-out visitors', async () => {
    const taken = fresh('st');
    await t.createMember(taken);
    const status = (u: string) => t.value<string>('anon', 'select public.username_status($1)', [u]);
    expect(await status(fresh('free'))).toBe('available');
    expect(await status(taken)).toBe('taken');
    expect(await status(taken.toUpperCase())).toBe('taken');
    expect(await status(taken.replace('st', 's_t'))).toBe('too_similar');
    expect(await status('support')).toBe('reserved');
    expect(await status('no')).toBe('invalid');
  });

  it('tells a signed-in user their own name is available to them', async () => {
    const name = fresh('own');
    const me = await t.createMember(name);
    expect(await t.value('anon', 'select public.username_status($1)', [name])).toBe('taken');
    expect(await t.value({ user: me }, 'select public.username_status($1)', [name])).toBe('available');
  });
});

describe('editing profiles (row level security + column privileges)', () => {
  it('lets a user change their own display name, bio and picture path', async () => {
    const me = await t.createMember(fresh());
    const res = await t.as(
      { user: me },
      'update public.profiles set display_name = $2, bio = $3, avatar_path = $4 where id = $1',
      [me, 'New Name', 'New bio', `${me}/pic_1.webp`],
    );
    expect(res.affectedRows).toBe(1);
    expect(await profile(me)).toMatchObject({ display_name: 'New Name', bio: 'New bio', avatar_path: `${me}/pic_1.webp` });
  });

  it("silently changes nothing when a user targets someone else's profile", async () => {
    const alice = await t.createMember(fresh('alice'), { displayName: 'Alice' });
    const mallory = await t.createMember(fresh('mallory'));
    const res = await t.as({ user: mallory }, `update public.profiles set display_name = 'Hacked', bio = 'pwned' where id = $1`, [alice]);
    expect(res.affectedRows).toBe(0);
    expect(await profile(alice)).toMatchObject({ display_name: 'Alice', bio: null });
  });

  it("can't be tricked by an update that matches every row", async () => {
    const alice = await t.createMember(fresh('alice'), { displayName: 'Alice' });
    const mallory = await t.createMember(fresh('mallory'));
    await t.as({ user: mallory }, `update public.profiles set display_name = 'Everyone is Mallory'`);
    expect((await profile(alice)).display_name).toBe('Alice');
    expect((await profile(mallory)).display_name).toBe('Everyone is Mallory');
  });

  it('refuses direct changes to username, counters, suspension and recovery status', async () => {
    const me = await t.createMember(fresh());
    for (const set of [
      `username = 'sneaky_rename'`,
      'follower_count = 1000000',
      'suspended_at = null',
      'recovery_confirmed_at = now()',
      'username_changed_at = null',
      `id = gen_random_uuid()`,
    ]) {
      expect(await failure(t.as({ user: me }, `update public.profiles set ${set} where id = $1`, [me])), set).toMatch(
        /permission denied/,
      );
    }
  });

  it("refuses a picture path outside the user's own folder", async () => {
    const me = await t.createMember(fresh());
    const other = await t.createMember(fresh());
    for (const path of [`${other}/pic.webp`, `${me}/../${other}/pic.webp`, `${me}/pic.exe`, 'https://evil.example/x.png']) {
      expect(
        await failure(t.as({ user: me }, 'update public.profiles set avatar_path = $2 where id = $1', [me, path])),
        path,
      ).toMatch(/profiles_avatar_path_own_folder/);
    }
  });

  it('does not let signed-out visitors edit anything', async () => {
    const me = await t.createMember(fresh());
    expect(await failure(t.as('anon', `update public.profiles set bio = 'x' where id = $1`, [me]))).toMatch(/permission denied/);
  });

  it('does not let anyone delete a profile directly', async () => {
    const me = await t.createMember(fresh());
    expect(await failure(t.as({ user: me }, 'delete from public.profiles where id = $1', [me]))).toMatch(/permission denied/);
    expect(await profile(me)).toBeDefined();
  });

  it('shows public columns to everyone, but private columns to nobody directly', async () => {
    const name = fresh('pub');
    const me = await t.createMember(name, { bio: 'hi' });
    const row = await t.as('anon', 'select id, username, display_name, bio, avatar_path, created_at from public.profiles where username = $1', [name.toUpperCase()]);
    expect(row.rows).toHaveLength(1);
    for (const col of ['recovery_confirmed_at', 'suspended_at', 'username_changed_at', 'username_skeleton', '*']) {
      expect(await failure(t.as({ user: me }, `select ${col} from public.profiles where id = $1`, [me])), col).toMatch(
        /permission denied/,
      );
    }
  });

  it('hides suspended profiles from others and stops the owner editing', async () => {
    const name = fresh('sus');
    const me = await t.createMember(name);
    await t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [me]);
    expect((await t.as('anon', 'select id from public.profiles where id = $1', [me])).rows).toHaveLength(0);
    const res = await t.as({ user: me }, `update public.profiles set bio = 'x' where id = $1`, [me]);
    expect(res.affectedRows).toBe(0);
  });

  it('keeps updated_at current', async () => {
    const me = await t.createMember(fresh());
    await t.as('postgres', `update public.profiles set updated_at = now() - interval '1 day' where id = $1`, [me]);
    await t.as({ user: me }, `update public.profiles set bio = 'fresh' where id = $1`, [me]);
    const age = await t.value<number>('postgres', 'select extract(epoch from now() - updated_at) from public.profiles where id = $1', [me]);
    expect(Number(age)).toBeLessThan(60);
  });
});

describe('my_account and confirm_recovery_saved', () => {
  it('returns only the caller\'s own private details', async () => {
    const name = fresh('mine');
    const me = await t.createMember(name);
    const acct = await t.value<Record<string, unknown>>({ user: me }, 'select public.my_account()');
    expect(acct).toMatchObject({ id: me, username: name, recovery_confirmed_at: null, suspended: false });
  });

  it('returns null for a signed-in user who has no profile yet', async () => {
    const id = await t.createUser();
    expect(await t.value({ user: id }, 'select public.my_account()')).toBeNull();
  });

  it('records the recovery confirmation once', async () => {
    const me = await t.createMember(fresh());
    const first = await t.value<Record<string, string>>({ user: me }, 'select public.confirm_recovery_saved()');
    expect(first.recovery_confirmed_at).toBeTruthy();
    const second = await t.value<Record<string, string>>({ user: me }, 'select public.confirm_recovery_saved()');
    expect(second.recovery_confirmed_at).toBe(first.recovery_confirmed_at);
  });

  it('is not available to signed-out visitors', async () => {
    expect(await failure(t.as('anon', 'select public.my_account()'))).toMatch(/permission denied/);
    expect(await failure(t.as('anon', 'select public.confirm_recovery_saved()'))).toMatch(/permission denied/);
  });
});

describe('changing a username', () => {
  const change = (user: string, name: string) =>
    t.value<Record<string, unknown>>({ user }, 'select public.change_username($1)', [name]);
  const rewind = (user: string, days: number) =>
    t.as('postgres', `update public.profiles set username_changed_at = now() - make_interval(days => $2) where id = $1`, [user, days]);

  it('allows the first change straight away', async () => {
    const me = await t.createMember(fresh('first'));
    const to = fresh('second');
    const acct = await change(me, to.toUpperCase());
    expect(acct.username).toBe(to);
    expect(acct.next_username_change_at).toBeTruthy();
  });

  it('then allows only one change every 30 days', async () => {
    const me = await t.createMember(fresh('rl'));
    await change(me, fresh('rl'));
    try {
      await change(me, fresh('rl'));
      throw new Error('expected a refusal');
    } catch (err) {
      expect((err as Error).message).toBe('username_rate_limited');
      expect((err as { detail?: string }).detail).toMatch(/^\d{4}-\d\d-\d\dT/);
    }
    await rewind(me, 31);
    await expect(change(me, fresh('rl'))).resolves.toBeTruthy();
  });

  it('holds the old name so nobody else can take it to impersonate', async () => {
    const old = fresh('held');
    const me = await t.createMember(old);
    await change(me, fresh('moved'));
    const stranger = await t.createUser();
    expect(await t.value('anon', 'select public.username_status($1)', [old])).toBe('held');
    expect(await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [stranger, old]))).toBe('username_held');
    const member = await t.createMember(fresh('other'));
    expect(await failure(change(member, old))).toBe('username_held');
  });

  it('lets the original owner take their old name back', async () => {
    const old = fresh('back');
    const me = await t.createMember(old);
    await change(me, fresh('away'));
    await rewind(me, 31);
    expect((await change(me, old)).username).toBe(old);
    const holds = await t.value<number>('postgres', 'select count(*)::int from public.username_holds where username = $1', [old]);
    expect(holds).toBe(0);
  });

  it('releases a hold after 30 days', async () => {
    const old = fresh('exp');
    const me = await t.createMember(old);
    await change(me, fresh('new'));
    await t.as('postgres', `update public.username_holds set held_until = now() - interval '1 second' where username = $1`, [old]);
    expect(await t.value('anon', 'select public.username_status($1)', [old])).toBe('available');
  });

  it('applies every registration rule to the new name', async () => {
    const taken = fresh('tk');
    await t.createMember(taken);
    const me = await t.createMember(fresh('chg'));
    expect(await failure(change(me, taken))).toBe('username_taken');
    expect(await failure(change(me, 'admin'))).toBe('username_reserved');
    expect(await failure(change(me, taken.replace('tk', 't_k')))).toBe('username_too_similar');
    expect(await failure(change(me, 'x'))).toBe('username_invalid');
  });

  it('is a no-op when the name is unchanged (and does not use up the monthly change)', async () => {
    const name = fresh('same');
    const me = await t.createMember(name);
    const acct = await change(me, name.toUpperCase());
    expect(acct.username_changed_at).toBeNull();
  });

  it('only changes the caller\'s own username', async () => {
    const alice = fresh('alice');
    const aliceId = await t.createMember(alice);
    const mallory = await t.createMember(fresh('mallory'));
    await change(mallory, fresh('mallory'));
    expect((await profile(aliceId)).username).toBe(alice);
  });

  it('is not available to signed-out visitors or users without a profile', async () => {
    expect(await failure(t.as('anon', 'select public.change_username($1)', [fresh()]))).toMatch(/permission denied/);
    const noProfile = await t.createUser();
    expect(await failure(change(noProfile, fresh()))).toBe('no_profile');
  });
});

describe('deleting an account', () => {
  it('removes the profile with the auth user and holds the username for 30 days', async () => {
    const name = fresh('gone');
    const me = await t.createMember(name);
    await t.as('postgres', 'delete from auth.users where id = $1', [me]);
    expect(await profile(me)).toBeUndefined();
    expect(await t.value('anon', 'select public.username_status($1)', [name])).toBe('held');
    const newcomer = await t.createUser();
    expect(await failure(t.as('service', 'select public.admin_create_profile($1, $2)', [newcomer, name]))).toBe('username_held');
  });
});

describe('profile picture storage rules', () => {
  const upload = (who: string, bucket: string, path: string) =>
    t.as({ user: who }, 'insert into storage.objects (bucket_id, name, owner) values ($1, $2, $3)', [bucket, path, who]);

  it('lets a member upload into their own folder', async () => {
    const me = await t.createMember(fresh());
    await expect(upload(me, 'avatars', `${me}/a.webp`)).resolves.toBeTruthy();
  });

  it("refuses uploads into someone else's folder or the bucket root", async () => {
    const me = await t.createMember(fresh());
    const other = await t.createMember(fresh());
    expect(await failure(upload(me, 'avatars', `${other}/a.webp`))).toMatch(/row-level security/);
    expect(await failure(upload(me, 'avatars', 'a.webp'))).toMatch(/row-level security/);
  });

  it('refuses uploads from users who have not finished creating a profile', async () => {
    const id = await t.createUser();
    expect(await failure(upload(id, 'avatars', `${id}/a.webp`))).toMatch(/row-level security/);
  });

  it('refuses uploads from signed-out visitors', async () => {
    const me = await t.createMember(fresh());
    expect(
      await failure(t.as('anon', `insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${me}/a.webp`])),
    ).toMatch(/row-level security/);
  });

  it("does not let a user delete or overwrite someone else's picture", async () => {
    const owner = await t.createMember(fresh());
    const mallory = await t.createMember(fresh());
    await upload(owner, 'avatars', `${owner}/keep.webp`);
    const del = await t.as({ user: mallory }, `delete from storage.objects where name = $1`, [`${owner}/keep.webp`]);
    expect(del.affectedRows).toBe(0);
    const upd = await t.as({ user: mallory }, `update storage.objects set owner = $2 where name = $1`, [`${owner}/keep.webp`, mallory]);
    expect(upd.affectedRows).toBe(0);
    const left = await t.value<number>('postgres', 'select count(*)::int from storage.objects where name = $1', [`${owner}/keep.webp`]);
    expect(left).toBe(1);
  });

  it('configures the avatars bucket as public, 2 MB, images only', async () => {
    const res = await t.as('postgres', `select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'avatars'`);
    expect(res.rows[0]).toEqual({ public: true, file_size_limit: 2097152, allowed_mime_types: ['image/webp', 'image/jpeg', 'image/png'] });
  });
});
