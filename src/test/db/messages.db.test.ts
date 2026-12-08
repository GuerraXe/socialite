// @vitest-environment node
/**
 * Database rules for Stages 7 and 9 (private messages, group chats and
 * notifications), proven against the real migrations running in PGlite. Each
 * test acts as a specific fake member, or as a signed-out visitor, exactly as
 * the website (or someone calling the API by hand) would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanGroupTitle, cleanMessageBody } from '../../../supabase/functions/_shared/rules.ts';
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
const members = (...names: string[]) => Promise.all(names.map((x) => t.createMember(fresh(x))));

const startDirect = (who: Who, other: string) => t.value<string>(who, 'select public.start_direct_conversation($1)', [other]);
const createGroup = (who: Who, title: string, ids: string[]) =>
  t.value<string>(who, 'select public.create_group($1, $2::uuid[])', [title, ids]);
/** The test database's clock can repeat within a millisecond; real Postgres keeps microseconds. */
const tick = () => new Promise((r) => setTimeout(r, 3));
const send = async (who: Who, conv: string, body: string) => {
  await tick();
  return t.value<string>(who, 'insert into public.messages (conversation_id, body) values ($1, $2) returning id', [conv, body]);
};
const addMembers = (who: Who, conv: string, ids: string[]) =>
  t.value<number>(who, 'select public.add_group_members($1, $2::uuid[])', [conv, ids]);
const removeMember = (who: Who, conv: string, id: string) => t.as(who, 'select public.remove_group_member($1, $2)', [conv, id]);
const leave = (who: Who, conv: string) => t.as(who, 'select public.leave_group($1)', [conv]);
const rename = (who: Who, conv: string, title: string) => t.value<string>(who, 'select public.rename_group($1, $2)', [conv, title]);
const markRead = (who: Who, conv: string) => t.as(who, 'select public.mark_conversation_read($1)', [conv]);

type Msg = { id: string; kind: string; body: string; sender: { id: string; username?: string }; target: { id: string } | null };
const history = async (who: Who, conv: string) =>
  (await t.as<Msg>(who, 'select * from public.conversation_messages($1, null, null, 100)', [conv])).rows.reverse();
const texts = async (who: Who, conv: string) => (await history(who, conv)).filter((m) => m.kind === 'text').map((m) => m.body);
type Details = { id: string; is_group: boolean; title: string | null; my_role: string; members: { id: string; role: string }[] };
const details = (who: Who, conv: string) => t.value<Details | null>(who, 'select public.conversation_details($1)', [conv]);
type Inbox = { id: string; is_group: boolean; title: string | null; unread_count: number; member_count: number; my_role: string;
  other_member: { username: string } | null; last_message: { body: string; kind: string } | null };
const inbox = async (who: Who) => (await t.as<Inbox>(who, 'select * from public.my_conversations(null, null, 100)')).rows;
const counts = (who: Who) => t.value<{ notifications: number; messages: number }>(who, 'select public.inbox_counts()');
type Note = { id: string; type: string; read_at: string | null; event_count: number; actor: { id: string; username: string };
  post_id: string | null; comment_id: string | null; conversation_id: string | null; title: string | null; excerpt: string | null };
const notes = async (who: Who) => (await t.as<Note>(who, 'select * from public.my_notifications(null, null, 100)')).rows;
const suspend = (id: string) => t.as('postgres', 'update public.profiles set suspended_at = now() where id = $1', [id]);

const createPost = (who: Who, body: string, quoteOf: string | null = null) =>
  t.value<string>(who, `select public.create_post($1, '[]'::jsonb, $2)`, [body, quoteOf]);
const comment = (who: Who, postId: string, body: string, parentId: string | null = null) =>
  t.value<string>(who, 'insert into public.comments (post_id, body, parent_id) values ($1, $2, $3) returning id', [postId, body, parentId]);

describe('schema safety', () => {
  it('turns on row level security for every new table, and leaves none without it', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_tables where schemaname = 'public'
         and tablename in ('conversations', 'conversation_members', 'messages', 'notifications') and rowsecurity`,
    );
    expect(res.rows.map((r) => r.tablename).sort()).toEqual(['conversation_members', 'conversations', 'messages', 'notifications']);
    const off = await t.as('postgres', `select tablename from pg_tables where schemaname = 'public' and not rowsecurity`);
    expect(off.rows).toEqual([]);
  });

  it('gives signed-out visitors no access to any of it: tables or functions', async () => {
    for (const table of ['conversations', 'conversation_members', 'messages', 'notifications']) {
      expect(await failure(t.as('anon', `select * from public.${table}`)), table).toMatch(/permission denied/);
    }
    const can = (fn: string) => t.value<boolean>('postgres', `select has_function_privilege('anon', $1, 'execute')`, [fn]);
    for (const fn of [
      'public.start_direct_conversation(uuid)',
      'public.create_group(text, uuid[])',
      'public.add_group_members(uuid, uuid[])',
      'public.remove_group_member(uuid, uuid)',
      'public.leave_group(uuid)',
      'public.rename_group(uuid, text)',
      'public.mark_conversation_read(uuid)',
      'public.mark_notifications_read(uuid[])',
      'public.my_conversations(timestamptz, uuid, integer)',
      'public.conversation_details(uuid)',
      'public.conversation_messages(uuid, timestamptz, uuid, integer)',
      'public.conversation_messages_after(uuid, timestamptz, uuid, integer)',
      'public.my_notifications(timestamptz, uuid, integer)',
      'public.inbox_counts()',
      'public.is_conversation_member(uuid)',
      'public.my_joined_at(uuid)',
      'public.my_last_read_at(uuid)',
    ]) {
      expect(await can(fn), fn).toBe(false);
    }
  });

  it('exposes no message or notification through any function a visitor can run', async () => {
    // Every function anon may run is from earlier stages; none of them mentions messages.
    const res = await t.as<{ proname: string; src: string }>(
      'postgres',
      `select p.proname, p.prosrc as src from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
       where ns.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')`,
    );
    for (const row of res.rows) {
      expect(row.src, row.proname).not.toMatch(/messages|notifications|conversation/);
    }
  });

  it("runs every read function with the caller's own rights, so the row rules always apply", async () => {
    const res = await t.as<{ proname: string }>(
      'postgres',
      `select p.proname from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
       where ns.nspname = 'public' and p.prosecdef
         and p.proname in ('my_conversations', 'conversation_details', 'conversation_messages', 'conversation_messages_after',
                           'my_notifications', 'inbox_counts', 'notification_is_live', 'person_card')`,
    );
    expect(res.rows).toEqual([]);
  });

  it('sends messages and notifications (only) to Supabase Realtime', async () => {
    const res = await t.as<{ tablename: string }>(
      'postgres',
      `select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by tablename`,
    );
    expect(res.rows.map((r) => r.tablename)).toEqual(['messages', 'notifications']);
  });
});

describe('one-to-one messages', () => {
  it('starts one conversation per pair, from either side', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    expect(await startDirect(me(alice), bob)).toBe(conv);
    expect(await startDirect(me(bob), alice)).toBe(conv);
    const d = await details(me(bob), conv);
    expect(d?.is_group).toBe(false);
    expect(d?.members.map((m) => m.id).sort()).toEqual([alice, bob].sort());
  });

  it('refuses a chat with yourself, an unknown or suspended member, or from a visitor or suspended member', async () => {
    const [alice, bob, sus] = await members('alice', 'bob', 'sus');
    await suspend(sus);
    expect(await failure(startDirect(me(alice), alice))).toMatch(/not_allowed/);
    expect(await failure(startDirect(me(alice), '00000000-0000-4000-8000-000000000000'))).toMatch(/user_not_found/);
    expect(await failure(startDirect(me(alice), sus))).toMatch(/user_not_found/);
    expect(await failure(startDirect(me(sus), bob))).toMatch(/not_allowed/);
    expect(await failure(startDirect('anon', bob))).toMatch(/permission denied/);
    const noProfile = await t.createUser();
    expect(await failure(startDirect(me(noProfile), bob))).toMatch(/not_allowed/);
  });

  it('sends and receives text, in order, with times set by the database', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    await send(me(alice), conv, 'Hi Bob');
    await send(me(bob), conv, 'Hi Alice!');
    await send(me(alice), conv, 'How are you?');
    expect(await texts(me(bob), conv)).toEqual(['Hi Bob', 'Hi Alice!', 'How are you?']);
    expect(await texts(me(alice), conv)).toEqual(['Hi Bob', 'Hi Alice!', 'How are you?']);
    const rows = await history(me(bob), conv);
    expect(rows[0]!.sender.username).toBeTruthy();
    // Nobody can choose a message's time, id, kind or sender.
    for (const sql of [
      `insert into public.messages (conversation_id, body, created_at) values ('${conv}', 'x', '2000-01-01')`,
      `insert into public.messages (conversation_id, body, sender_id) values ('${conv}', 'x', '${bob}')`,
      `insert into public.messages (conversation_id, body, kind) values ('${conv}', 'x', 'added')`,
      `insert into public.messages (id, conversation_id, body) values (gen_random_uuid(), '${conv}', 'x')`,
    ]) {
      expect(await failure(t.as(me(alice), sql)), sql).toMatch(/permission denied/);
    }
  });

  it('pages history newest first, and catches up on newer messages after a cursor', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    for (let i = 1; i <= 5; i++) await send(me(i % 2 ? alice : bob), conv, `m${i}`);
    const page1 = (await t.as<{ id: string; body: string; created_at: string }>(me(bob),
      'select * from public.conversation_messages($1, null, null, 2)', [conv])).rows;
    expect(page1.map((m) => m.body)).toEqual(['m5', 'm4']);
    const last = page1[1]!;
    const page2 = (await t.as<{ body: string }>(me(bob), 'select * from public.conversation_messages($1, $2, $3, 2)',
      [conv, last.created_at, last.id])).rows;
    expect(page2.map((m) => m.body)).toEqual(['m3', 'm2']);
    const after = (await t.as<{ body: string }>(me(bob), 'select * from public.conversation_messages_after($1, $2, $3)',
      [conv, last.created_at, last.id])).rows;
    expect(after.map((m) => m.body)).toEqual(['m5']);
  });

  it('enforces the message rules: 1–4,000 characters, trimmed, no hidden characters', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    for (const bad of ['', '   ', ' padded ', 'x'.repeat(4001), 'zero​width', 'rtl‮x']) {
      expect(await failure(send(me(alice), conv, bad)), JSON.stringify(bad)).toMatch(/messages_body_valid|check constraint/);
    }
    await send(me(alice), conv, 'x'.repeat(4000));
    await send(me(alice), conv, 'line one\nline two 🎉');
  });

  it("never lets anyone else read, list or write into someone's conversation", async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await startDirect(me(alice), bob);
    const msg = await send(me(alice), conv, 'secret for bob');

    // Carol, signed in, tries every door.
    expect((await t.as(me(carol), 'select * from public.messages')).rows).toEqual([]);
    expect((await t.as(me(carol), 'select * from public.messages where id = $1', [msg])).rows).toEqual([]);
    expect((await t.as(me(carol), 'select id, title from public.conversations where id = $1', [conv])).rows).toEqual([]);
    expect((await t.as(me(carol), 'select user_id, role from public.conversation_members where conversation_id = $1', [conv])).rows).toEqual([]);
    expect(await history(me(carol), conv)).toEqual([]);
    expect(await details(me(carol), conv)).toBeNull();
    expect(await inbox(me(carol))).toEqual([]);
    expect(await failure(send(me(carol), conv, 'let me in'))).toMatch(/row-level security/);
    // Marking it read as an outsider changes nothing for the real members.
    await markRead(me(carol), conv);
    expect((await counts(me(bob))).messages).toBe(1);

    // Nobody (not even members) can edit or delete messages, or change memberships directly.
    for (const sql of [
      `update public.messages set body = 'changed' where id = '${msg}'`,
      `delete from public.messages where id = '${msg}'`,
      `insert into public.conversation_members (conversation_id, user_id) values ('${conv}', '${carol}')`,
      `update public.conversation_members set role = 'owner' where conversation_id = '${conv}'`,
      `delete from public.conversation_members where conversation_id = '${conv}'`,
      `insert into public.conversations (is_group, title) values (true, 'x')`,
      `update public.conversations set title = 'x' where id = '${conv}'`,
    ]) {
      expect(await failure(t.as(me(carol), sql)), sql).toMatch(/permission denied/);
      expect(await failure(t.as(me(alice), sql)), sql).toMatch(/permission denied/);
    }
    // And the message is untouched.
    expect(await texts(me(bob), conv)).toEqual(['secret for bob']);
  });

  it("keeps other members' read times private", async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    expect(await failure(t.as(me(alice), 'select last_read_at from public.conversation_members where conversation_id = $1', [conv])))
      .toMatch(/permission denied/);
  });

  it('only shows a new chat to the other person once it has a message', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    expect((await inbox(me(alice))).map((c) => c.id)).toEqual([conv]);
    expect(await inbox(me(bob))).toEqual([]);
    await send(me(alice), conv, 'hello');
    const bobs = await inbox(me(bob));
    expect(bobs).toHaveLength(1);
    expect(bobs[0]!.other_member?.username).toMatch(/^alice/);
    expect(bobs[0]!.last_message?.body).toBe('hello');
  });

  it('counts unread messages until the conversation is opened', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    await send(me(alice), conv, 'one');
    await send(me(alice), conv, 'two');
    expect((await inbox(me(bob)))[0]!.unread_count).toBe(2);
    expect((await counts(me(bob))).messages).toBe(1);
    // Your own messages are never unread for you.
    expect((await inbox(me(alice)))[0]!.unread_count).toBe(0);
    expect((await counts(me(alice))).messages).toBe(0);

    await markRead(me(bob), conv);
    expect((await inbox(me(bob)))[0]!.unread_count).toBe(0);
    expect((await counts(me(bob))).messages).toBe(0);

    // Replying also marks it read.
    await send(me(alice), conv, 'three');
    expect((await counts(me(bob))).messages).toBe(1);
    await send(me(bob), conv, 'reply');
    expect((await counts(me(bob))).messages).toBe(0);
  });

  it('lists the most recently active conversation first', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const withBob = await startDirect(me(alice), bob);
    const withCarol = await startDirect(me(alice), carol);
    await send(me(alice), withBob, 'first');
    await send(me(alice), withCarol, 'second');
    expect((await inbox(me(alice))).map((c) => c.id)).toEqual([withCarol, withBob]);
    await send(me(bob), withBob, 'third');
    expect((await inbox(me(alice))).map((c) => c.id)).toEqual([withBob, withCarol]);
  });

  it('limits messages to 30 a minute per member', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    for (let i = 0; i < 30; i++) await send(me(alice), conv, `msg ${i}`);
    expect(await failure(send(me(alice), conv, 'one too many'))).toMatch(/rate_limited/);
    await send(me(bob), conv, 'bob is fine');
  });

  it('stops a suspended member sending', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    await suspend(alice);
    expect(await failure(send(me(alice), conv, 'hi'))).toMatch(/row-level security/);
  });
});

describe('what Realtime delivers', () => {
  // Realtime runs each new row through the subscriber's own row rules before
  // sending it. These are the same reads, as each person.
  it('a new message reaches its members and nobody else', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await startDirect(me(alice), bob);
    const id = await send(me(alice), conv, 'live!');
    const visibleTo = async (who: Who) => (await t.as(who, 'select id from public.messages where id = $1', [id])).rows.length;
    expect(await visibleTo(me(alice))).toBe(1);
    expect(await visibleTo(me(bob))).toBe(1);
    expect(await visibleTo(me(carol))).toBe(0);
    expect(await failure(visibleTo('anon'))).toMatch(/permission denied/);
  });

  it('a notification reaches only its recipient', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    await t.as(me(bob), 'insert into public.follows (followee_id) values ($1)', [alice]);
    const id = await t.value<string>('postgres', `select id from public.notifications where recipient_id = $1 and type = 'follow'`, [alice]);
    const visibleTo = async (who: Who) => (await t.as(who, 'select id from public.notifications where id = $1', [id])).rows.length;
    expect(await visibleTo(me(alice))).toBe(1);
    expect(await visibleTo(me(bob))).toBe(0);
    expect(await visibleTo(me(carol))).toBe(0);
  });
});

describe('group chats', () => {
  it('creates a named group with its owner and members, and records who was added', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await createGroup(me(alice), '  Book club  ', [bob, carol, bob, alice]);
    const d = await details(me(carol), conv);
    expect(d).toMatchObject({ is_group: true, title: 'Book club', my_role: 'member' });
    expect(d!.members[0]).toMatchObject({ id: alice, role: 'owner' });
    expect(d!.members.map((m) => m.id).sort()).toEqual([alice, bob, carol].sort());
    const events = (await history(me(carol), conv)).map((m) => [m.kind, m.target?.id ?? m.body]);
    expect(events).toEqual(expect.arrayContaining([['created', 'Book club'], ['added', bob], ['added', carol]]));
    expect((await inbox(me(bob)))[0]).toMatchObject({ id: conv, is_group: true, title: 'Book club', member_count: 3 });
  });

  it('refuses a group without a name or other members, with a bad name, or with a hidden member', async () => {
    const [alice, bob, sus] = await members('alice', 'bob', 'sus');
    await suspend(sus);
    expect(await failure(createGroup(me(alice), '', [bob]))).toMatch(/invalid_title/);
    expect(await failure(createGroup(me(alice), 'x'.repeat(81), [bob]))).toMatch(/invalid_title/);
    expect(await failure(createGroup(me(alice), 'two\nlines', [bob]))).toMatch(/invalid_title/);
    expect(await failure(createGroup(me(alice), 'Just me', [alice]))).toMatch(/group_needs_members/);
    expect(await failure(createGroup(me(alice), 'Club', [bob, sus]))).toMatch(/user_not_found/);
    expect(await failure(createGroup('anon', 'Club', [bob]))).toMatch(/permission denied/);
  });

  it('lets every member talk, and everyone in the group sees it', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await createGroup(me(alice), 'Trio', [bob, carol]);
    await send(me(bob), conv, 'from bob');
    await send(me(carol), conv, 'from carol');
    for (const who of [alice, bob, carol]) expect(await texts(me(who), conv)).toEqual(['from bob', 'from carol']);
  });

  it('lets only the owner add, remove and rename', async () => {
    const [alice, bob, carol, dave, eve] = await members('alice', 'bob', 'carol', 'dave', 'eve');
    const conv = await createGroup(me(alice), 'Owners only', [bob, carol]);
    expect(await failure(addMembers(me(bob), conv, [dave]))).toMatch(/not_allowed/);
    expect(await failure(removeMember(me(bob), conv, carol))).toMatch(/not_allowed/);
    expect(await failure(rename(me(bob), conv, 'Mine now'))).toMatch(/not_allowed/);
    // Outsiders aren't even told the group exists.
    expect(await failure(addMembers(me(eve), conv, [eve]))).toMatch(/conversation_not_found/);
    expect(await failure(removeMember(me(eve), conv, bob))).toMatch(/conversation_not_found/);
    expect(await failure(rename(me(eve), conv, 'x'))).toMatch(/conversation_not_found/);
    expect(await failure(leave(me(eve), conv))).toMatch(/conversation_not_found/);
    expect((await details(me(alice), conv))!.members).toHaveLength(3);
  });

  it("shows someone added later only what's said after they joined", async () => {
    const [alice, bob, dave] = await members('alice', 'bob', 'dave');
    const conv = await createGroup(me(alice), 'Later', [bob]);
    await send(me(bob), conv, 'before dave');
    expect(await addMembers(me(alice), conv, [dave, bob])).toBe(1); // bob is already in
    await send(me(bob), conv, 'after dave');
    expect(await texts(me(dave), conv)).toEqual(['after dave']);
    const daveSees = (await history(me(dave), conv)).map((m) => m.kind);
    expect(daveSees).toEqual(['added', 'text']);
    expect(await texts(me(bob), conv)).toEqual(['before dave', 'after dave']);
  });

  it('removes a member, who then loses access to everything', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await createGroup(me(alice), 'Tidy', [bob, carol]);
    await send(me(bob), conv, 'bob was here');
    await removeMember(me(alice), conv, bob);
    expect(await history(me(bob), conv)).toEqual([]);
    expect(await details(me(bob), conv)).toBeNull();
    expect(await inbox(me(bob))).toEqual([]);
    expect(await failure(send(me(bob), conv, 'still here?'))).toMatch(/row-level security/);
    const carolSees = (await history(me(carol), conv)).at(-1)!;
    expect(carolSees).toMatchObject({ kind: 'removed', target: { id: bob } });
    expect(await failure(removeMember(me(alice), conv, alice))).toMatch(/not_allowed/);
    expect(await failure(removeMember(me(alice), conv, bob))).toMatch(/user_not_found/);
  });

  it('lets anyone leave; ownership passes on, and an empty group is deleted', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await createGroup(me(alice), 'Passing on', [bob, carol]);
    await leave(me(carol), conv);
    expect(await details(me(carol), conv)).toBeNull();
    expect((await history(me(bob), conv)).at(-1)).toMatchObject({ kind: 'left', sender: { id: carol } });

    await leave(me(alice), conv);
    const d = await details(me(bob), conv);
    expect(d!.my_role).toBe('owner');
    expect(d!.members).toEqual([expect.objectContaining({ id: bob, role: 'owner' })]);
    await rename(me(bob), conv, 'Bob runs it now');

    await leave(me(bob), conv);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.conversations where id = $1', [conv])).toBe(0);
    expect(await t.value<number>('postgres', 'select count(*)::int from public.messages where conversation_id = $1', [conv])).toBe(0);
  });

  it('hands the group on when its owner deletes their account', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await createGroup(me(alice), 'Survivors', [bob, carol]);
    await t.as('postgres', 'delete from auth.users where id = $1', [alice]);
    const d = await details(me(bob), conv);
    // Bob and Carol joined together, so either may take over; there is always exactly one owner.
    const owners = d!.members.filter((m) => m.role === 'owner').map((m) => m.id);
    expect(owners).toHaveLength(1);
    expect([bob, carol]).toContain(owners[0]);
  });

  it('renames a group, recording the change for members', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await createGroup(me(alice), 'Old name', [bob]);
    expect(await rename(me(alice), conv, ' New name ')).toBe('New name');
    expect((await details(me(bob), conv))!.title).toBe('New name');
    expect((await history(me(bob), conv)).at(-1)).toMatchObject({ kind: 'renamed', body: 'New name' });
    expect(await failure(rename(me(alice), conv, ''))).toMatch(/invalid_title/);
  });

  it('holds at most 50 members', async () => {
    const [alice] = await members('alice');
    const others = await Promise.all(Array.from({ length: 49 }, () => t.createMember(fresh('g'))));
    const conv = await createGroup(me(alice), 'Full house', others);
    expect((await details(me(alice), conv))!.members).toHaveLength(50);
    const [late] = await members('late');
    expect(await failure(addMembers(me(alice), conv, [late!]))).toMatch(/group_full/);
  });

  it("can't be used to manage a one-to-one chat", async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await startDirect(me(alice), bob);
    expect(await failure(addMembers(me(alice), conv, [carol]))).toMatch(/conversation_not_found/);
    expect(await failure(leave(me(alice), conv))).toMatch(/conversation_not_found/);
    expect(await failure(rename(me(alice), conv, 'x'))).toMatch(/conversation_not_found/);
  });

  it('limits new conversations to 20 an hour', async () => {
    const [alice] = await members('alice');
    const others = await Promise.all(Array.from({ length: 21 }, () => t.createMember(fresh('r'))));
    for (const o of others.slice(0, 20)) await startDirect(me(alice), o);
    expect(await failure(startDirect(me(alice), others[20]!))).toMatch(/rate_limited/);
  });
});

describe('notifications', () => {
  it('notifies about new followers, and takes it back on unfollow', async () => {
    const [alice, bob] = await members('alice', 'bob');
    await t.as(me(bob), 'insert into public.follows (followee_id) values ($1)', [alice]);
    expect(await notes(me(alice))).toEqual([expect.objectContaining({ type: 'follow', actor: expect.objectContaining({ id: bob }) })]);
    await t.as(me(bob), 'delete from public.follows where followee_id = $1', [alice]);
    expect(await notes(me(alice))).toEqual([]);
  });

  it('notifies about likes (with what was liked), and takes it back on unlike', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const post = await createPost(me(alice), 'My lovely post');
    await t.as(me(bob), 'insert into public.likes (post_id) values ($1)', [post]);
    await t.as(me(alice), 'insert into public.likes (post_id) values ($1)', [post]); // own like: no notification
    expect(await notes(me(alice))).toEqual([expect.objectContaining({ type: 'like', post_id: post, excerpt: 'My lovely post' })]);
    await t.as(me(bob), 'delete from public.likes where post_id = $1', [post]);
    expect(await notes(me(alice))).toEqual([]);
  });

  it('notifies the post author about comments, and both people about replies', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const post = await createPost(me(alice), 'Discuss');
    const c1 = await comment(me(bob), post, 'Nice one');
    expect((await notes(me(alice)))[0]).toMatchObject({ type: 'comment', comment_id: c1, post_id: post, excerpt: 'Nice one' });

    const r1 = await comment(me(carol), post, 'Agreed', c1);
    expect((await notes(me(bob)))[0]).toMatchObject({ type: 'reply', comment_id: r1, excerpt: 'Agreed' });
    expect((await notes(me(alice)))[0]).toMatchObject({ type: 'comment', comment_id: r1 });

    // Alice replying on her own post notifies bob once, and not herself.
    const before = (await notes(me(alice))).length;
    await comment(me(alice), post, 'Thanks!', c1);
    expect((await notes(me(alice))).length).toBe(before);
    expect((await notes(me(bob))).filter((x) => x.type === 'reply')).toHaveLength(2);
  });

  it('notifies about reposts (taken back on undo) and quotes', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const post = await createPost(me(alice), 'Share me');
    await t.as(me(bob), 'select public.repost($1)', [post]);
    expect((await notes(me(alice)))[0]).toMatchObject({ type: 'repost', post_id: post });
    await t.as(me(bob), 'select public.undo_repost($1)', [post]);
    expect(await notes(me(alice))).toEqual([]);
    const quote = await createPost(me(bob), 'So true', post);
    expect((await notes(me(alice)))[0]).toMatchObject({ type: 'quote', post_id: quote, excerpt: 'So true' });
  });

  it('never notifies you about your own actions', async () => {
    const [alice] = await members('alice');
    const post = await createPost(me(alice), 'Solo');
    await t.as(me(alice), 'insert into public.likes (post_id) values ($1)', [post]);
    await comment(me(alice), post, 'talking to myself');
    await t.as(me(alice), 'select public.repost($1)', [post]);
    expect(await notes(me(alice))).toEqual([]);
  });

  it('keeps messages out of Notifications: they are counted on the Messages tab instead', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    await send(me(alice), conv, 'one');
    await send(me(alice), conv, 'two');
    expect(await notes(me(bob))).toEqual([]);
    expect(await t.value(me(bob), 'select public.inbox_counts()')).toEqual({ notifications: 0, messages: 1 });
    await markRead(me(bob), conv);
    expect(await t.value(me(bob), 'select public.inbox_counts()')).toEqual({ notifications: 0, messages: 0 });
  });

  it('notifies about group activity: being added and being removed (not each message)', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const conv = await createGroup(me(alice), 'Weekend plans', [bob]);
    expect((await notes(me(bob)))[0]).toMatchObject({ type: 'group_added', conversation_id: conv, title: 'Weekend plans' });

    await send(me(alice), conv, 'Saturday?');
    expect((await notes(me(bob))).map((x) => x.type)).toEqual(['group_added']);

    await addMembers(me(alice), conv, [carol]);
    await removeMember(me(alice), conv, carol);
    // Carol can still see that she was removed, and from which group, but nothing else of it.
    expect(await notes(me(carol))).toEqual([expect.objectContaining({ type: 'group_removed', title: 'Weekend plans', conversation_id: null })]);
  });

  it('shows each member only their own notifications, and only the database can write them', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    await t.as(me(bob), 'insert into public.follows (followee_id) values ($1)', [alice]);
    const [note] = await notes(me(alice));
    expect((await t.as(me(carol), 'select * from public.notifications')).rows).toEqual([]);
    expect(await notes(me(carol))).toEqual([]);
    for (const sql of [
      `insert into public.notifications (recipient_id, actor_id, type) values ('${alice}', '${carol}', 'follow')`,
      `update public.notifications set read_at = now() where id = '${note!.id}'`,
      `delete from public.notifications where id = '${note!.id}'`,
    ]) {
      expect(await failure(t.as(me(carol), sql)), sql).toMatch(/permission denied/);
      expect(await failure(t.as(me(alice), sql)), sql).toMatch(/permission denied/);
    }
    // Marking someone else's notification read does nothing.
    expect(await t.value<number>(me(carol), 'select public.mark_notifications_read($1::uuid[])', [[note!.id]])).toBe(0);
    expect((await notes(me(alice)))[0]!.read_at).toBeNull();
  });

  it('marks one, or all, notifications read, and keeps the badge count in step', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    await t.as(me(bob), 'insert into public.follows (followee_id) values ($1)', [alice]);
    await t.as(me(carol), 'insert into public.follows (followee_id) values ($1)', [alice]);
    expect((await counts(me(alice))).notifications).toBe(2);
    const [first] = await notes(me(alice));
    expect(await t.value<number>(me(alice), 'select public.mark_notifications_read($1::uuid[])', [[first!.id]])).toBe(1);
    expect((await counts(me(alice))).notifications).toBe(1);
    expect(await t.value<number>(me(alice), 'select public.mark_notifications_read()')).toBe(1);
    expect((await counts(me(alice))).notifications).toBe(0);
    expect((await notes(me(alice))).every((x) => x.read_at !== null)).toBe(true);
  });

  it('hides notifications about deleted posts and comments, and from suspended members', async () => {
    const [alice, bob, carol] = await members('alice', 'bob', 'carol');
    const post = await createPost(me(alice), 'Short-lived');
    const c = await comment(me(bob), post, 'Comment soon gone');
    await t.as(me(bob), 'select public.delete_comment($1)', [c]);
    expect(await notes(me(alice))).toEqual([]);

    await t.as(me(bob), 'insert into public.likes (post_id) values ($1)', [post]);
    await t.as(me(alice), 'select public.delete_post($1)', [post]);
    expect(await notes(me(alice))).toEqual([]);

    await t.as(me(carol), 'insert into public.follows (followee_id) values ($1)', [alice]);
    expect((await counts(me(alice))).notifications).toBe(1);
    await suspend(carol);
    expect(await notes(me(alice))).toEqual([]);
    expect((await counts(me(alice))).notifications).toBe(0);
  });

  it('pages notifications newest first', async () => {
    const [alice] = await members('alice');
    const fans = await members('f', 'f', 'f');
    for (const f of fans) {
      await tick();
      await t.as(me(f), 'insert into public.follows (followee_id) values ($1)', [alice]);
    }
    const page1 = (await t.as<{ id: string; created_at: string; actor: { id: string } }>(me(alice),
      'select * from public.my_notifications(null, null, 2)')).rows;
    expect(page1.map((x) => x.actor.id)).toEqual([fans[2], fans[1]]);
    const last = page1[1]!;
    const page2 = (await t.as<{ actor: { id: string } }>(me(alice), 'select * from public.my_notifications($1, $2, 2)',
      [last.created_at, last.id])).rows;
    expect(page2.map((x) => x.actor.id)).toEqual([fans[0]]);
  });
});

describe('rules.ts agrees with the database', () => {
  const TEXTS = ['Plain', '  padded  ', 'Emoji 🎉', 'zero\u200bwidth', '\u202eevil', 'tab\there', 'line\nbreak', 'bell\u0007',
    'x'.repeat(80), 'x'.repeat(81), 'y'.repeat(4000), 'y'.repeat(4001), '', '   '];

  it('on which messages can be sent', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await startDirect(me(alice), bob);
    for (const raw of TEXTS) {
      const ts = cleanMessageBody(raw);
      // The website sends the cleaned text; the database must accept exactly what the website accepts.
      const sent = ts.ok ? ts.value! : raw;
      const ok = await send(me(alice), conv, sent).then(() => true, () => false);
      expect(ok, JSON.stringify(raw)).toBe(ts.ok);
      if (ok) await t.as('postgres', 'delete from public.messages where sender_id = $1', [alice]); // stay under the rate limit
    }
  });

  it('on which group names are allowed', async () => {
    const [alice, bob] = await members('alice', 'bob');
    const conv = await createGroup(me(alice), 'Start', [bob]);
    for (const raw of TEXTS) {
      const ts = cleanGroupTitle(raw);
      const ok = await rename(me(alice), conv, ts.ok ? ts.value! : raw).then(() => true, () => false);
      expect(ok, JSON.stringify(raw)).toBe(ts.ok);
    }
  });
});
