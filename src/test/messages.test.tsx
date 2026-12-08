/**
 * Stages 7 and 9 in the website: private messages, group chats, live updates
 * and notifications, driven through the real pages against the in-memory fake
 * server. A second "device" (another member's fake api on the same server)
 * acts at the same time, the way another person would. The database rules
 * behind all of this are proven in src/test/db/messages.db.test.ts.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import { createFakeInboxApi, fakeInbox, type FakeInboxApi } from './fakeInboxApi';
import { createFakeSocialApi } from './fakeSocialApi';
import { renderApp } from './helpers';

/** alice, bob and carol; dave is suspended. */
function community() {
  const backend = new FakeBackend();
  const alice = backend.seedMember('phrase-a', 'alice', { display_name: 'Alice A' });
  const bob = backend.seedMember('phrase-b', 'bob', { display_name: 'Bob B' });
  const carol = backend.seedMember('phrase-c', 'carol');
  const dave = backend.seedMember('phrase-d', 'dave', { suspended: true });
  return { backend, inbox: fakeInbox(backend), alice, bob, carol, dave };
}

function signedIn(backend: FakeBackend, userId: string, path = '/') {
  const api = createFakeApi(backend, userId);
  const r = renderApp(path, { api });
  return { ...r, api, inbox: r.inbox as FakeInboxApi, user: userEvent.setup() };
}

/** Another member doing things from their own device, at the same time. */
function device(backend: FakeBackend, userId: string) {
  const api = createFakeApi(backend, userId);
  return { inbox: createFakeInboxApi(api), social: createFakeSocialApi(api) };
}

/** Runs something another person does, letting the page react to the live update. */
const elsewhere = (fn: () => Promise<unknown>) => act(async () => void (await fn()));

const mainNav = () => screen.getByRole('navigation', { name: 'Main' });
const log = () => screen.getByRole('log', { name: 'Messages' });
const box = () => screen.getByRole('textbox', { name: /write a message/i });

describe('guests', () => {
  it.each(['/messages', '/messages/new', '/messages/x', '/notifications'])('%s asks them to create an account', (path) => {
    const backend = new FakeBackend();
    renderApp(path, { api: createFakeApi(backend) });
    return waitFor(() => expect(screen.getByRole('link', { name: 'Create an account' })).toBeInTheDocument());
  });

  it('has no Message button on profiles', async () => {
    const { backend } = community();
    renderApp('/u/bob', { api: createFakeApi(backend) });
    await screen.findByText('Bob B');
    expect(screen.queryByRole('button', { name: /message @bob/i })).not.toBeInTheDocument();
  });
});

describe('one-to-one messages', () => {
  it('starts a chat from a profile, sends a message, and it is saved', async () => {
    const { backend, inbox, alice, bob } = community();
    const { user, router } = signedIn(backend, alice.id, '/u/bob');
    await user.click(await screen.findByRole('button', { name: 'Message @bob' }));
    await screen.findByRole('heading', { level: 1, name: 'Bob B' });
    expect(router.state.location.pathname).toMatch(/^\/messages\/.+/);
    expect(screen.getByText('No messages yet. Say hello!')).toBeInTheDocument();

    await user.type(box(), 'Hi Bob!');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await within(log()).findByText('Hi Bob!')).toBeInTheDocument();
    expect(box()).toHaveValue('');
    // Saved on the server, as alice, in a conversation with exactly alice and bob.
    expect(inbox.messages.at(-1)).toMatchObject({ body: 'Hi Bob!', sender_id: alice.id, kind: 'text' });
    const conv = inbox.messages.at(-1)!.conversation_id;
    expect(inbox.membersOf(conv).map((m) => m.user_id).sort()).toEqual([alice.id, bob.id].sort());
    // A timestamp, readable by screen readers.
    expect(within(log()).getByText('Hi Bob!').closest('li')!.querySelector('time')).not.toBeNull();
  });

  it('opens the same chat again rather than a second one', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedDirect(alice.id, bob.id, [[bob.id, 'Earlier hello']]);
    const { user, router } = signedIn(backend, alice.id, '/u/bob');
    await user.click(await screen.findByRole('button', { name: 'Message @bob' }));
    await within(await screen.findByRole('log', { name: 'Messages' })).findByText('Earlier hello');
    expect(router.state.location.pathname).toBe(`/messages/${conv}`);
    expect(inbox.conversations).toHaveLength(1);
  });

  it('sends with Enter, keeps Shift+Enter for new lines', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedDirect(alice.id, bob.id);
    const { user } = signedIn(backend, alice.id, `/messages/${conv}`);
    await screen.findByText('No messages yet. Say hello!');
    await user.type(box(), 'line one{Shift>}{Enter}{/Shift}line two{Enter}');
    await waitFor(() => expect(inbox.messages.at(-1)?.body).toBe('line one\nline two'));
    expect(box()).toHaveValue('');
  });

  it('keeps the draft and explains when sending fails, then sends on retry', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedDirect(alice.id, bob.id);
    const { user, inbox: api } = signedIn(backend, alice.id, `/messages/${conv}`);
    await screen.findByText('No messages yet. Say hello!');
    api.failAll = true;
    await user.type(box(), 'Are you there?');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/went wrong on the server/i)).toBeInTheDocument();
    expect(box()).toHaveValue('Are you there?');
    expect(inbox.messages).toHaveLength(0);
    api.failAll = false;
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await within(log()).findByText('Are you there?')).toBeInTheDocument();
  });

  it('refuses hidden characters before sending anything', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedDirect(alice.id, bob.id);
    const { user } = signedIn(backend, alice.id, `/messages/${conv}`);
    await screen.findByText('No messages yet. Say hello!');
    await user.type(box(), 'sneaky​space');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/hidden or control characters/)).toBeInTheDocument();
    expect(inbox.messages).toHaveLength(0);
  });

  it("receives the other person's messages live, without a refresh, and marks them read while open", async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedDirect(alice.id, bob.id, [[alice.id, 'Hello?']]);
    signedIn(backend, alice.id, `/messages/${conv}`);
    await within(await screen.findByRole('log', { name: 'Messages' })).findByText('Hello?');

    const bobDevice = device(backend, bob.id);
    await elsewhere(() => bobDevice.inbox.send(conv, 'Hi Alice, just saw this'));
    expect(await within(log()).findByText('Hi Alice, just saw this')).toBeInTheDocument();
    await elsewhere(() => bobDevice.inbox.send(conv, 'How are you?'));
    expect(await within(log()).findByText('How are you?')).toBeInTheDocument();
    // Each shown once, in order.
    const texts = within(log()).getAllByRole('listitem').map((li) => li.textContent);
    expect(texts.filter((t) => t?.includes('How are you?'))).toHaveLength(1);
    // Being on the page counts as reading it.
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: 'Messages' })).toHaveAccessibleName('Messages'));
  });

  it('shows unread conversations in the list and the nav, live, until opened', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const withBob = inbox.seedDirect(alice.id, bob.id, [[alice.id, 'Hi bob']]);
    const withCarol = inbox.seedDirect(alice.id, carol.id, [[alice.id, 'Hi carol']]);
    const { user } = signedIn(backend, alice.id, '/messages');
    const list = await screen.findByRole('list', { name: 'Conversations' });
    expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual([
      expect.stringContaining('carol'),
      expect.stringContaining('Bob B'),
    ]);

    await elsewhere(() => device(backend, bob.id).inbox.send(withBob, 'Got it, thanks'));
    // Bob's chat jumps to the top, marked unread, with a preview.
    await waitFor(() => expect(within(list).getAllByRole('link')[0]).toHaveTextContent('Bob B'));
    const bobRow = within(list).getAllByRole('link')[0]!;
    expect(bobRow).toHaveTextContent('Got it, thanks');
    expect(bobRow).toHaveAccessibleName(/1 unread/);
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: /Messages, 1 unread/ })).toBeInTheDocument());

    await user.click(bobRow);
    await within(await screen.findByRole('log', { name: 'Messages' })).findByText('Got it, thanks');
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: 'Messages' })).toBeInTheDocument());
    expect(inbox.members.find((m) => m.conversation_id === withBob && m.user_id === alice.id)!.last_read_at >= inbox.messages.at(-1)!.created_at).toBe(true);
    expect(withCarol).toBeTruthy();
  });

  it('loads older messages on request, keeping them in order', async () => {
    const { backend, inbox, alice, bob } = community();
    const lines = Array.from({ length: 35 }, (_, i) => [i % 2 ? alice.id : bob.id, `message ${i + 1}`] as [string, string]);
    const conv = inbox.seedDirect(alice.id, bob.id, lines);
    const { user } = signedIn(backend, alice.id, `/messages/${conv}`);
    await within(await screen.findByRole('log', { name: 'Messages' })).findByText('message 35');
    expect(within(log()).queryByText('message 5')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Load older messages' }));
    await within(log()).findByText('message 1');
    const order = within(log())
      .getAllByText(/^message \d+$/)
      .map((el) => Number(el.textContent!.split(' ')[1]));
    expect(order).toEqual(Array.from({ length: 35 }, (_, i) => i + 1));
    expect(screen.queryByRole('button', { name: 'Load older messages' })).not.toBeInTheDocument();
  });

  it("won't open someone else's conversation by its address", async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedDirect(alice.id, bob.id, [[alice.id, 'private words']]);
    signedIn(backend, carol.id, `/messages/${conv}`);
    expect(await screen.findByText("This conversation isn't available")).toBeInTheDocument();
    expect(screen.queryByText('private words')).not.toBeInTheDocument();
  });

  it('says plainly that messages are not end-to-end encrypted', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedDirect(alice.id, bob.id);
    signedIn(backend, alice.id, `/messages/${conv}`);
    await screen.findByText('No messages yet. Say hello!');
    expect(document.body).toHaveTextContent(/not end-to-end encrypted/);
    // Never claimed the other way round.
    expect(document.body.textContent!.replace(/not end-to-end encrypted/g, '')).not.toMatch(/end-to-end encrypted/i);
  });

  it('falls back to checking when the live connection is down, and says so', async () => {
    const { backend, inbox, alice, bob } = community();
    inbox.realtimeDown = true;
    const conv = inbox.seedDirect(alice.id, bob.id, [[alice.id, 'Anyone?']]);
    signedIn(backend, alice.id, `/messages/${conv}`);
    expect(await screen.findByText(/Live updates aren't connected right now/)).toBeInTheDocument();
    await elsewhere(() => device(backend, bob.id).inbox.send(conv, 'Here!'));
    expect(within(log()).queryByText('Here!')).not.toBeInTheDocument();
    // Coming back to the tab (or the 20-second check) catches up.
    await act(async () => void window.dispatchEvent(new Event('focus')));
    expect(await within(log()).findByText('Here!')).toBeInTheDocument();
  });
});

describe('starting conversations', () => {
  it('finds people by username and refuses unknown names and yourself', async () => {
    const { backend, alice } = community();
    const { user } = signedIn(backend, alice.id, '/messages/new');
    const field = await screen.findByRole('textbox', { name: /add people by username/i });
    await user.type(field, 'nobody_here{Enter}');
    expect(await screen.findByText('Nobody is called @nobody_here.')).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'alice{Enter}');
    expect(await screen.findByText("That's you.")).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'dave{Enter}');
    expect(await screen.findByText('Nobody is called @dave.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeDisabled();
  });

  it('one person starts a private chat', async () => {
    const { backend, inbox, alice } = community();
    const { user } = signedIn(backend, alice.id, '/messages/new');
    await user.type(await screen.findByRole('textbox', { name: /add people by username/i }), '@Bob{Enter}');
    await screen.findByRole('list', { name: 'People you picked' });
    await user.click(screen.getByRole('button', { name: 'Start chat' }));
    await screen.findByRole('heading', { level: 1, name: 'Bob B' });
    expect(inbox.conversations).toEqual([expect.objectContaining({ is_group: false })]);
  });

  it('two or more people make a named group', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const { user } = signedIn(backend, alice.id, '/messages/new');
    const field = await screen.findByRole('textbox', { name: /add people by username/i });
    await user.type(field, 'bob{Enter}');
    await screen.findByRole('button', { name: 'Remove Bob B' });
    await user.type(field, 'carol{Enter}');
    await screen.findByRole('button', { name: 'Remove @carol' });
    await user.click(screen.getByRole('button', { name: 'Create group of 3' }));
    expect(await screen.findByText('Give the group a name.')).toBeInTheDocument();
    expect(inbox.conversations).toHaveLength(0);

    await user.type(screen.getByRole('textbox', { name: /group name/i }), 'Picnic crew');
    await user.click(screen.getByRole('button', { name: 'Create group of 3' }));
    await screen.findByRole('heading', { level: 1, name: 'Picnic crew' });
    expect(screen.getByText('3 members')).toBeInTheDocument();
    expect(within(log()).getByText(/You created the group "Picnic crew"/)).toBeInTheDocument();
    expect(within(log()).getByText(/You added Bob B/)).toBeInTheDocument();
    const conv = inbox.conversations[0]!;
    expect(inbox.membersOf(conv.id).map((m) => [m.user_id, m.role]).sort()).toEqual(
      [[alice.id, 'owner'], [bob.id, 'member'], [carol.id, 'member']].sort(),
    );
  });

  it('can start with someone already picked (?to=)', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/messages/new?to=carol');
    expect(await screen.findByRole('button', { name: 'Remove @carol' })).toBeInTheDocument();
  });
});

describe('group chats', () => {
  it('shows every member the messages, with who sent each', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id, carol.id]);
    signedIn(backend, carol.id, `/messages/${conv}`);
    await screen.findByRole('heading', { level: 1, name: 'Book club' });
    await elsewhere(() => device(backend, bob.id).inbox.send(conv, 'Chapter 3 tonight?'));
    const msg = await within(log()).findByText('Chapter 3 tonight?');
    expect(msg.closest('li')).toHaveTextContent('Bob B');
  });

  it('lets the owner add, remove and rename; everyone sees it happen', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id]);
    const { user } = signedIn(backend, alice.id, `/messages/${conv}`);
    await user.click(await screen.findByRole('button', { name: 'Group info' }));
    const info = screen.getByRole('region', { name: 'Group info' });

    await user.type(within(info).getByRole('textbox', { name: /add people/i }), 'carol{Enter}');
    await user.click(await within(info).findByRole('button', { name: 'Add @carol to the group' }));
    await waitFor(() => expect(within(info).getByRole('list', { name: 'Members' })).toHaveTextContent('@carol'));
    expect(await within(log()).findByText(/You added @carol/)).toBeInTheDocument();
    expect(inbox.isMember(conv, carol.id)).toBe(true);

    await user.click(within(info).getByRole('button', { name: 'Remove Bob B' }));
    await user.click(within(info).getByRole('button', { name: 'Yes, remove' }));
    await waitFor(() => expect(within(info).getByRole('list', { name: 'Members' })).not.toHaveTextContent('Bob B'));
    expect(await within(log()).findByText(/You removed Bob B/)).toBeInTheDocument();
    expect(inbox.isMember(conv, bob.id)).toBe(false);

    const name = within(info).getByRole('textbox', { name: 'Group name' });
    await user.clear(name);
    await user.type(name, 'Readers');
    await user.click(within(info).getByRole('button', { name: 'Rename' }));
    await screen.findByRole('heading', { level: 1, name: 'Readers' });
    expect(await within(log()).findByText(/You renamed the group to "Readers"/)).toBeInTheDocument();
  });

  it('gives other members no way to add, remove or rename', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id, carol.id]);
    const { user } = signedIn(backend, bob.id, `/messages/${conv}`);
    await user.click(await screen.findByRole('button', { name: 'Group info' }));
    const info = screen.getByRole('region', { name: 'Group info' });
    expect(within(info).getByText(/Only the group's owner \(Alice A\)/)).toBeInTheDocument();
    expect(within(info).queryByRole('button', { name: /remove/i })).not.toBeInTheDocument();
    expect(within(info).queryByRole('button', { name: 'Rename' })).not.toBeInTheDocument();
    expect(within(info).queryByRole('textbox')).not.toBeInTheDocument();
    // And the server refuses them anyway.
    await expect(device(backend, bob.id).inbox.removeMember(conv, carol.id)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(device(backend, bob.id).inbox.addMembers(conv, [carol.id])).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('lets a member leave, after confirming; they lose access and others see it', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id, carol.id]);
    const { user, router } = signedIn(backend, bob.id, `/messages/${conv}`);
    await user.click(await screen.findByRole('button', { name: 'Group info' }));
    await user.click(screen.getByRole('button', { name: 'Leave group' }));
    expect(screen.getByText(/lose access to its history/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Yes, leave the group' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/messages'));
    expect(inbox.isMember(conv, bob.id)).toBe(false);
    expect(inbox.messages.at(-1)).toMatchObject({ kind: 'left', sender_id: bob.id });
    await expect(device(backend, bob.id).inbox.messages(conv, null)).resolves.toMatchObject({ items: [] });
    expect(carol).toBeTruthy();
  });

  it('when the owner leaves, the longest-standing member takes over', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id, carol.id]);
    await device(backend, alice.id).inbox.leaveGroup(conv);
    expect(inbox.membersOf(conv).find((m) => m.role === 'owner')?.user_id).toBe(bob.id);
  });

  it('closes the conversation for someone removed while they have it open', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id]);
    signedIn(backend, bob.id, `/messages/${conv}`);
    await screen.findByRole('heading', { level: 1, name: 'Book club' });
    await elsewhere(() => device(backend, alice.id).inbox.removeMember(conv, bob.id));
    expect(await screen.findByText("This conversation isn't available")).toBeInTheDocument();
  });

  it("shows someone added later only what's said after they joined", async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const conv = inbox.seedGroup(alice.id, 'Book club', [bob.id]);
    inbox.insertMessage(conv, bob.id, 'text', 'before carol');
    await device(backend, alice.id).inbox.addMembers(conv, [carol.id]);
    inbox.insertMessage(conv, bob.id, 'text', 'after carol');
    signedIn(backend, carol.id, `/messages/${conv}`);
    expect(await within(await screen.findByRole('log', { name: 'Messages' })).findByText('after carol')).toBeInTheDocument();
    expect(screen.queryByText('before carol')).not.toBeInTheDocument();
    expect(within(log()).getByText(/Alice A added you/)).toBeInTheDocument();
  });
});

describe('notifications', () => {
  it('lists follows, likes, comments, replies, reposts, quotes and group activity, with links, but never messages', async () => {
    const { backend, inbox, alice, bob, carol } = community();
    const post = backend.seedPost(alice.id, 'My first post');
    const bobs = device(backend, bob.id);
    const carols = device(backend, carol.id);
    await bobs.social.follow(alice.id);
    await bobs.social.like(post.id);
    const comment = await bobs.social.addComment(post.id, 'Lovely!', null);
    const aliceComment = backend.seedComment(post.id, alice.id, 'Thanks');
    await carols.social.addComment(post.id, 'Agreed', aliceComment.id);
    await bobs.social.repost(post.id);
    await carols.social.createPost({ body: 'Look at this', quoteOf: post.id });
    const dm = inbox.seedDirect(bob.id, alice.id);
    await bobs.inbox.send(dm, 'psst');
    await bobs.inbox.send(dm, 'psst again');
    const group = await carols.inbox.createGroup('Weekend', [alice.id]);
    expect(comment).toBeTruthy();

    signedIn(backend, alice.id, '/notifications');
    const list = await screen.findByRole('list', { name: 'Notifications' });
    const text = (name: RegExp) => within(list).getByRole('link', { name });
    expect(text(/Bob B followed you/)).toHaveAttribute('href', '/u/bob');
    expect(text(/Bob B liked your post/)).toHaveAttribute('href', `/p/${post.id}`);
    expect(text(/Bob B commented on your post/)).toHaveTextContent('"Lovely!"');
    expect(text(/@carol replied to your comment/)).toHaveTextContent('"Agreed"');
    expect(text(/Bob B reposted your post/)).toBeInTheDocument();
    expect(text(/@carol quoted your post/)).toHaveTextContent('"Look at this"');
    // Messages are counted on the Messages tab (the chat with Bob and the new group) and announced by a banner, never listed here.
    expect(within(list).queryByText(/sent you/)).not.toBeInTheDocument();
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: /Messages, 2 unread/ })).toBeInTheDocument());
    expect(dm).toBeTruthy();
    expect(text(/@carol added you to "Weekend"/)).toHaveAttribute('href', `/messages/${group}`);
    expect(within(mainNav()).getByRole('link', { name: /Notifications, 7 unread/ })).toBeInTheDocument();
  });

  it('marks one read, then all, and keeps the badge in step', async () => {
    const { backend, alice, bob, carol } = community();
    await device(backend, bob.id).social.follow(alice.id);
    await device(backend, carol.id).social.follow(alice.id);
    const { user, inbox } = signedIn(backend, alice.id, '/notifications');
    await screen.findByRole('list', { name: 'Notifications' });
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: /Notifications, 2 unread/ })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Mark read: Bob B followed you' }));
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: /Notifications, 1 unread/ })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Mark read: Bob B followed you' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(within(mainNav()).getByRole('link', { name: 'Notifications' })).toBeInTheDocument());
    expect(screen.queryByText(/\(unread\)/)).not.toBeInTheDocument();
    expect(inbox.store.notifications.every((n) => n.read_at)).toBe(true);
  });

  it('opening a notification marks it read and goes to what it is about', async () => {
    const { backend, alice, bob } = community();
    const post = backend.seedPost(alice.id, 'Nice day');
    await device(backend, bob.id).social.like(post.id);
    const { user, router, inbox } = signedIn(backend, alice.id, '/notifications');
    await user.click(await screen.findByRole('link', { name: /Bob B liked your post/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/p/${post.id}`));
    await waitFor(() => expect(inbox.store.notifications[0]!.read_at).not.toBeNull());
  });

  it('arrives live while the page is open, and on the badge anywhere', async () => {
    const { backend, alice, bob } = community();
    signedIn(backend, alice.id, '/notifications');
    expect(await screen.findByText('Nothing yet')).toBeInTheDocument();
    await elsewhere(() => device(backend, bob.id).social.follow(alice.id));
    expect(await screen.findByRole('link', { name: /Bob B followed you/ })).toBeInTheDocument();
    expect(within(mainNav()).getByRole('link', { name: /Notifications, 1 unread/ })).toBeInTheDocument();
  });

  it('takes a like back when it is undone', async () => {
    const { backend, alice, bob } = community();
    const post = backend.seedPost(alice.id, 'Hm');
    const bobs = device(backend, bob.id);
    await bobs.social.like(post.id);
    signedIn(backend, alice.id, '/notifications');
    await screen.findByRole('link', { name: /Bob B liked your post/ });
    await elsewhere(() => bobs.social.unlike(post.id));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Bob B liked your post/ })).not.toBeInTheDocument());
  });

  it('tells a removed member which group, without linking into it', async () => {
    const { backend, inbox, alice, bob } = community();
    const conv = inbox.seedGroup(alice.id, 'Secret plans', [bob.id]);
    await device(backend, alice.id).inbox.removeMember(conv, bob.id);
    signedIn(backend, bob.id, '/notifications');
    const item = await screen.findByText(/Alice A removed you from "Secret plans"/);
    expect(item.closest('a')).toBeNull();
    expect(screen.queryByText(/added you/)).not.toBeInTheDocument();
  });
});
