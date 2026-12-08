/**
 * Private accounts, follow requests, the message banner and Sent/Seen, driven
 * through the real pages against the in-memory fake server. (The database
 * rules behind them are proven in src/test/db/private.db.test.ts.)
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import { createFakeInboxApi, fakeInbox } from './fakeInboxApi';
import { createFakeSocialApi } from './fakeSocialApi';
import { renderApp } from './helpers';

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => vi.restoreAllMocks());

/** alice and carol are public; bob is private and has one post. */
function town() {
  const backend = new FakeBackend();
  const alice = backend.seedMember('phrase-a', 'alice', { display_name: 'Alice A' });
  const bob = backend.seedMember('phrase-b', 'bob', { display_name: 'Bob B', is_private: true });
  const carol = backend.seedMember('phrase-c', 'carol');
  backend.seedPost(bob.id, 'Only for my followers');
  return { backend, inbox: fakeInbox(backend), alice, bob, carol };
}

function signedIn(backend: FakeBackend, userId: string, path = '/') {
  const api = createFakeApi(backend, userId);
  const r = renderApp(path, { api });
  return { ...r, api, user: userEvent.setup() };
}

function device(backend: FakeBackend, userId: string) {
  const api = createFakeApi(backend, userId);
  return { inbox: createFakeInboxApi(api), social: createFakeSocialApi(api) };
}

const elsewhere = (fn: () => Promise<unknown>) => act(async () => void (await fn()));
const mainNav = () => screen.getByRole('navigation', { name: 'Main' });

describe('private accounts', () => {
  it('shows the profile but locks the posts, and following sends a request', async () => {
    const { backend, alice, bob } = town();
    const { user } = signedIn(backend, alice.id, '/u/bob');
    expect(await screen.findByText('This account is private')).toBeInTheDocument();
    expect(screen.getByText('Private')).toBeInTheDocument();
    expect(screen.getByText('Bob B')).toBeInTheDocument();
    expect(screen.queryByText('Only for my followers')).not.toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: 'Follow @bob' }));
    expect(await screen.findByRole('button', { name: 'Requested: cancel your request to follow @bob' })).toBeInTheDocument();
    expect(screen.getByText(/You asked to follow @bob/)).toBeInTheDocument();
    expect(backend.followRequests).toEqual([expect.objectContaining({ requester: alice.id, target: bob.id })]);
    expect(backend.follows).toHaveLength(0);

    // Pressing "Requested" takes the request back.
    await user.click(screen.getByRole('button', { name: /Requested/ }));
    expect(await screen.findByRole('button', { name: 'Follow @bob' })).toBeInTheDocument();
    expect(backend.followRequests).toHaveLength(0);
  });

  it('lets the owner accept a request on Notifications; the follower then sees the posts', async () => {
    const { backend, alice, bob } = town();
    await device(backend, alice.id).social.follow(bob.id);

    const owner = signedIn(backend, bob.id, '/notifications');
    expect(await screen.findByRole('heading', { name: 'Follow requests (1)' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Alice A asked to follow you/ })).toBeInTheDocument();
    await owner.user.click(screen.getByRole('button', { name: 'Accept Alice A' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: /Follow requests/ })).not.toBeInTheDocument());
    expect(backend.follows).toEqual([expect.objectContaining({ follower: alice.id, followee: bob.id })]);
    owner.unmount();

    signedIn(backend, alice.id, '/u/bob');
    expect(await screen.findByText('Only for my followers')).toBeInTheDocument();
    expect(screen.queryByText('This account is private')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unfollow @bob' })).toBeInTheDocument();
  });

  it('declining removes the request without a follow', async () => {
    const { backend, alice, bob } = town();
    await device(backend, alice.id).social.follow(bob.id);
    const { user } = signedIn(backend, bob.id, '/notifications');
    await user.click(await screen.findByRole('button', { name: 'Decline Alice A' }));
    await waitFor(() => expect(backend.followRequests).toHaveLength(0));
    expect(backend.follows).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: /Follow requests/ })).not.toBeInTheDocument();
  });

  it('switching to public in Settings (after a warning) turns waiting requests into followers', async () => {
    const { backend, alice, bob } = town();
    await device(backend, alice.id).social.follow(bob.id);
    const { user } = signedIn(backend, bob.id, '/settings');
    const box = await screen.findByRole('checkbox', { name: /Private account/ });
    expect(box).toBeChecked();
    await user.click(box);
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/Make your account public\?/));
    await waitFor(() => expect(backend.accounts.get(bob.id)!.is_private).toBe(false));
    expect(backend.follows).toEqual([expect.objectContaining({ follower: alice.id, followee: bob.id })]);
  });

  it('starts public, and turning Private on needs no warning', async () => {
    const { backend, alice } = town();
    const { user } = signedIn(backend, alice.id, '/settings');
    const box = await screen.findByRole('checkbox', { name: /Private account/ });
    expect(box).not.toBeChecked();
    await user.click(box);
    await waitFor(() => expect(backend.accounts.get(alice.id)!.is_private).toBe(true));
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('search finds private accounts, says so, and lists people you follow first', async () => {
    const { backend, alice, carol } = town();
    backend.seedMember('phrase-z', 'bobcat');
    await device(backend, alice.id).social.follow(carol.id);
    const { user } = signedIn(backend, alice.id, '/explore');
    await user.type(await screen.findByRole('searchbox'), 'b');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const people = await screen.findByRole('list', { name: 'People found' });
    const rows = within(people).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(rows.find((t) => t.includes('@bob') && !t.includes('bobcat'))).toMatch(/private account/);

    await user.clear(screen.getByRole('searchbox'));
    await user.type(screen.getByRole('searchbox'), 'c');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(within(screen.getByRole('list', { name: 'People found' })).getAllByRole('listitem')[0]).toHaveTextContent(/carol.*you follow them/),
    );
  });
});

describe('message banners', () => {
  it('drop down for a new message in a chat you do not have open, and open it when pressed', async () => {
    const { backend, inbox, alice, carol } = town();
    const dm = inbox.seedDirect(carol.id, alice.id);
    await device(backend, carol.id).inbox.send(dm, 'hello');
    const { user, router } = signedIn(backend, alice.id, '/messages');
    await screen.findByRole('list', { name: 'Conversations' });

    await elsewhere(() => device(backend, carol.id).inbox.send(dm, 'are you coming tonight?'));
    const banners = await screen.findByRole('region', { name: 'New messages' });
    const link = await within(banners).findByRole('link', { name: /@carol.*are you coming tonight\?/ });
    expect(within(mainNav()).getByRole('link', { name: /Messages, 1 unread/ })).toBeInTheDocument();
    expect(within(mainNav()).queryByRole('link', { name: /Notifications, \d+ unread/ })).not.toBeInTheDocument();

    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/messages/${dm}`));
    expect(within(banners).queryByRole('link')).not.toBeInTheDocument();
  });

  it('can be dismissed, and never show for the chat you are reading', async () => {
    const { backend, inbox, alice, carol } = town();
    const dm = inbox.seedDirect(carol.id, alice.id);
    await device(backend, carol.id).inbox.send(dm, 'hello');
    const { user } = signedIn(backend, alice.id, '/messages');
    await screen.findByRole('list', { name: 'Conversations' });
    await elsewhere(() => device(backend, carol.id).inbox.send(dm, 'first'));
    const banners = await screen.findByRole('region', { name: 'New messages' });
    await user.click(await within(banners).findByRole('button', { name: 'Dismiss message from @carol' }));
    expect(within(banners).queryByText('first')).not.toBeInTheDocument();

    await user.click(within(screen.getByRole('list', { name: 'Conversations' })).getByRole('link', { name: /carol/ }));
    await screen.findByRole('log', { name: 'Messages' });
    await elsewhere(() => device(backend, carol.id).inbox.send(dm, 'second'));
    expect(await within(screen.getByRole('log', { name: 'Messages' })).findByText('second')).toBeInTheDocument();
    expect(within(banners).queryByText('second')).not.toBeInTheDocument();
  });
});

describe('Sent and Seen', () => {
  async function sendFromAlice(backend: FakeBackend, dm: string, aliceId: string) {
    const { user, unmount } = signedIn(backend, aliceId, `/messages/${dm}`);
    await user.type(await screen.findByRole('textbox', { name: /write a message/i }), 'Did you get my note?');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    const bubble = await within(screen.getByRole('log', { name: 'Messages' })).findByText('Did you get my note?');
    return { user, unmount, bubble };
  }

  it('shows Sent under your last message, then Seen once they have read it, outside the bubble', async () => {
    const { backend, inbox, alice, carol } = town();
    const dm = inbox.seedDirect(alice.id, carol.id);
    const first = await sendFromAlice(backend, dm, alice.id);
    expect(await screen.findByText('Sent')).toBeInTheDocument();
    // The time and status sit under the bubble, never on top of the words.
    expect(first.bubble.closest('.bubble')!.querySelector('time')).toBeNull();
    expect(screen.getByText('Sent').closest('.bubble')).toBeNull();
    first.unmount();

    await device(backend, carol.id).inbox.markConversationRead(dm);
    signedIn(backend, alice.id, `/messages/${dm}`);
    expect(await screen.findByText('Seen')).toBeInTheDocument();
    expect(screen.queryByText('Sent')).not.toBeInTheDocument();
  });

  it('never shows Seen when the reader has turned read receipts off', async () => {
    const { backend, inbox, alice, carol } = town();
    backend.accounts.get(carol.id)!.read_receipts = false;
    const dm = inbox.seedDirect(alice.id, carol.id);
    const first = await sendFromAlice(backend, dm, alice.id);
    first.unmount();
    await device(backend, carol.id).inbox.markConversationRead(dm);
    signedIn(backend, alice.id, `/messages/${dm}`);
    expect(await screen.findByText('Sent')).toBeInTheDocument();
    expect(screen.queryByText('Seen')).not.toBeInTheDocument();
  });

  it('read receipts can be switched off in Settings', async () => {
    const { backend, alice } = town();
    const { user } = signedIn(backend, alice.id, '/settings');
    const box = await screen.findByRole('checkbox', { name: /Read receipts/ });
    expect(box).toBeChecked();
    await user.click(box);
    await waitFor(() => expect(backend.accounts.get(alice.id)!.read_receipts).toBe(false));
  });
});
