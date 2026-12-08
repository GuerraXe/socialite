/**
 * Stage 4 in the website: profiles, follows, the chronological feeds, Explore
 * and posting, driven through the real pages against the in-memory fake
 * server. (The database rules behind them are proven in src/test/db.)
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import type { FakeSocialApi } from './fakeSocialApi';
import { renderApp } from './helpers';

vi.mock('../lib/identity/avatar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/identity/avatar')>()),
  // jsdom has no canvas; the real re-encoding is a browser feature.
  prepareHeader: async () => ({ blob: new Blob(['x'], { type: 'image/webp' }), ext: 'webp' as const }),
}));

/** A small community: alice (signed in, in most tests), bob whom she follows, and carol whom she doesn't. */
function community() {
  const backend = new FakeBackend();
  const alice = backend.seedMember('phrase-a', 'alice', { display_name: 'Alice A', bio: 'Hi, I am Alice.' });
  const bob = backend.seedMember('phrase-b', 'bob', { display_name: 'Bob B' });
  const carol = backend.seedMember('phrase-c', 'carol');
  backend.seedFollow(alice.id, bob.id);
  backend.seedPost(bob.id, 'bob first', '2026-12-01T10:00:00.000Z');
  backend.seedPost(carol.id, 'carol only', '2026-12-01T11:00:00.000Z');
  backend.seedPost(alice.id, 'alice own', '2026-12-01T12:00:00.000Z');
  backend.seedPost(bob.id, 'bob newest https://example.com/page. Ask @carol', '2026-12-01T13:00:00.000Z');
  return { backend, alice, bob, carol };
}

const bodies = (list: HTMLElement) =>
  within(list)
    .getAllByRole('article')
    .map((a) => a.querySelector('.post__body')!.textContent);

describe('browsing without an account', () => {
  it('Home shows everyone\'s posts newest first, with author, time and a link to the profile', async () => {
    const { backend } = community();
    renderApp('/', { api: createFakeApi(backend) });
    const list = await screen.findByRole('list', { name: 'All posts' });
    expect(bodies(list)).toEqual(['bob newest https://example.com/page. Ask @carol', 'alice own', 'carol only', 'bob first']);

    const first = within(list).getAllByRole('article')[0]!;
    expect(within(first).getByRole('link', { name: 'Bob B @bob' })).toHaveAttribute('href', '/u/bob');
    expect(first.querySelector('time')).toHaveAttribute('dateTime', '2026-12-01T13:00:00.000Z');
    expect(screen.getByText(/so this shows everyone's posts/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Which posts' })).not.toBeInTheDocument();
  });

  it('turns web addresses and @mentions into links, safely', async () => {
    const { backend, carol } = community();
    backend.seedPost(carol.id, 'not a link: javascript:alert(1) or www.example.com', '2026-12-02T00:00:00.000Z');
    renderApp('/', { api: createFakeApi(backend) });
    const list = await screen.findByRole('list', { name: 'All posts' });
    const link = within(list).getByRole('link', { name: 'https://example.com/page' });
    expect(link).toHaveAttribute('href', 'https://example.com/page');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow ugc');
    const bobs = within(list).getAllByRole('article').find((a) => a.textContent!.includes('bob newest'))!;
    expect(within(bobs).getByRole('link', { name: '@carol' })).toHaveAttribute('href', '/u/carol');
    expect(within(list).queryByRole('link', { name: /javascript|www\./ })).not.toBeInTheDocument();
  });

  it('shows a full public profile: names, bio, join date, counts and posts', async () => {
    const { backend } = community();
    renderApp('/u/alice', { api: createFakeApi(backend) });
    const header = await screen.findByRole('region', { name: 'Profile of @alice' });
    expect(within(header).getByText('Alice A')).toBeInTheDocument();
    expect(within(header).getByText('@alice')).toBeInTheDocument();
    expect(within(header).getByText('Hi, I am Alice.')).toBeInTheDocument();
    expect(within(header).getByText(/^Joined /)).toBeInTheDocument();
    expect(within(header).getByText('post', { exact: false })).toHaveTextContent('1 post');
    expect(within(header).getByRole('link', { name: '0 followers' })).toHaveAttribute('href', '/u/alice/followers');
    expect(within(header).getByRole('link', { name: '1 following' })).toHaveAttribute('href', '/u/alice/following');
    expect(bodies(await screen.findByRole('list', { name: 'Posts by @alice' }))).toEqual(['alice own']);
  });

  it('asks a guest to create an account when they press Follow, and follows nobody', async () => {
    const { backend } = community();
    const user = userEvent.setup();
    renderApp('/u/bob', { api: createFakeApi(backend) });
    await user.click(await screen.findByRole('button', { name: 'Follow' }));
    expect(screen.getByText('Create an account to follow @bob.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create an account' })).toHaveAttribute('href', '/account');
    expect(backend.follows).toHaveLength(1); // only the seeded one
  });

  it('asks a guest to create an account instead of showing the post editor', async () => {
    const { backend } = community();
    renderApp('/new', { api: createFakeApi(backend) });
    expect(await screen.findByText('Create an account to write a post.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('"I already have one" opens the Restore tab', async () => {
    const { backend } = community();
    const user = userEvent.setup();
    renderApp('/new', { api: createFakeApi(backend) });
    await user.click(await screen.findByRole('link', { name: 'I already have one' }));
    expect(await screen.findByRole('tab', { name: 'Restore account' })).toHaveAttribute('aria-selected', 'true');
  });

  it('lists followers and following publicly', async () => {
    const { backend } = community();
    renderApp('/u/bob/followers', { api: createFakeApi(backend) });
    const list = await screen.findByRole('list', { name: 'People following @bob' });
    expect(within(list).getByRole('link', { name: 'Alice A @alice' })).toHaveAttribute('href', '/u/alice');
    expect(within(list).getByText('0 followers · 1 post')).toBeInTheDocument();
  });

  it('says so when someone has no followers', async () => {
    const { backend } = community();
    renderApp('/u/carol/followers', { api: createFakeApi(backend) });
    expect(await screen.findByText('No followers yet')).toBeInTheDocument();
  });
});

describe('Home feed for members', () => {
  it('shows only people you follow plus your own posts, newest first', async () => {
    const { backend, alice } = community();
    renderApp('/', { api: createFakeApi(backend, alice.id) });
    const list = await screen.findByRole('list', { name: 'Your feed' });
    expect(bodies(list)).toEqual(['bob newest https://example.com/page. Ask @carol', 'alice own', 'bob first']);
    expect(screen.getByRole('link', { name: 'Following' })).toHaveAttribute('aria-current', 'page');
  });

  it('offers an "Everyone" view with all public posts', async () => {
    const { backend, alice } = community();
    const user = userEvent.setup();
    const { router } = renderApp('/', { api: createFakeApi(backend, alice.id) });
    await screen.findByRole('list', { name: 'Your feed' });
    await user.click(screen.getByRole('link', { name: 'Everyone' }));
    const list = await screen.findByRole('list', { name: 'All posts' });
    expect(bodies(list)).toContain('carol only');
    expect(router.state.location.search).toBe('?view=everyone');
  });

  it('explains an empty feed and points to Explore', async () => {
    const backend = new FakeBackend();
    const loner = backend.seedMember('p', 'loner');
    renderApp('/', { api: createFakeApi(backend, loner.id) });
    expect(await screen.findByText('Your feed is empty')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find people to follow' })).toHaveAttribute('href', '/explore?tab=people');
  });

  it('loads older posts in pages, without repeating or skipping any', async () => {
    const backend = new FakeBackend();
    const writer = backend.seedMember('p', 'writer');
    // 45 posts; several share a timestamp, so paging must break ties correctly.
    for (let i = 0; i < 45; i++) {
      backend.seedPost(writer.id, `post ${i}`, new Date(Date.UTC(2026, 0, 1, 0, Math.floor(i / 4))).toISOString());
    }
    const user = userEvent.setup();
    renderApp('/', { api: createFakeApi(backend) });
    let list = await screen.findByRole('list', { name: 'All posts' });
    expect(within(list).getAllByRole('article')).toHaveLength(20);
    await user.click(screen.getByRole('button', { name: 'Load older' }));
    await waitFor(() => expect(within(list).getAllByRole('article')).toHaveLength(40));
    await user.click(screen.getByRole('button', { name: 'Load older' }));
    list = screen.getByRole('list', { name: 'All posts' });
    await waitFor(() => expect(within(list).getAllByRole('article')).toHaveLength(45));
    expect(screen.queryByRole('button', { name: 'Load older' })).not.toBeInTheDocument();
    const seen = bodies(list);
    expect(new Set(seen).size).toBe(45);
    expect(screen.getByText(/all caught up/)).toBeInTheDocument();
  });

  it('shows an error with a retry button when the feed can\'t load', async () => {
    const { backend, alice } = community();
    const api = createFakeApi(backend, alice.id);
    const user = userEvent.setup();
    const { social } = renderApp('/', { api });
    // The first load already started; make it fail by rendering again with a failing server.
    (social as FakeSocialApi).failAll = true;
    await user.click(await screen.findByRole('link', { name: 'Everyone' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this');
    (social as FakeSocialApi).failAll = false;
    await user.click(screen.getByRole('button', { name: /Try again/ }));
    expect(await screen.findByRole('list', { name: 'All posts' })).toBeInTheDocument();
  });
});

describe('posting', () => {
  it('publishes a post, then shows it at the top of Home', async () => {
    const { backend, alice } = community();
    const user = userEvent.setup();
    const { router } = renderApp('/new', { api: createFakeApi(backend, alice.id) });
    const box = await screen.findByRole('textbox', { name: "What's on your mind?" });
    await user.type(box, '  Hello world  ');
    expect(screen.getByText('15 / 5,000')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText('Your post is published.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    const list = await screen.findByRole('list', { name: 'Your feed' });
    expect(bodies(list)[0]).toBe('Hello world');
    expect(backend.posts.at(-1)).toMatchObject({ author_id: alice.id, body: 'Hello world' });
  });

  it('keeps Publish disabled until something is written, and refuses over-long posts', async () => {
    const { backend, alice } = community();
    const user = userEvent.setup();
    renderApp('/new', { api: createFakeApi(backend, alice.id) });
    const box = await screen.findByRole('textbox', { name: "What's on your mind?" });
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    await user.click(box);
    await user.paste('x'.repeat(5001));
    expect(box).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(screen.getByText('Your post can be at most 5000 characters.')).toBeInTheDocument();
    expect(backend.posts).toHaveLength(4);
  });

  it('lets you delete your own post after confirming, and not other people\'s', async () => {
    const { backend, alice } = community();
    const user = userEvent.setup();
    renderApp('/', { api: createFakeApi(backend, alice.id) });
    const list = await screen.findByRole('list', { name: 'Your feed' });
    const [bobsPost, mine] = within(list).getAllByRole('article');
    expect(within(bobsPost!).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();

    await user.click(within(mine!).getByRole('button', { name: 'Delete' }));
    await user.click(within(mine!).getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(bodies(list)).not.toContain('alice own'));
    expect(backend.posts.find((p) => p.body === 'alice own')?.deleted).toBe(true);
  });
});

describe('following', () => {
  it('follows and unfollows from a profile, updating the follower count', async () => {
    const { backend, alice, carol } = community();
    const user = userEvent.setup();
    renderApp('/u/carol', { api: createFakeApi(backend, alice.id) });
    const header = await screen.findByRole('region', { name: 'Profile of @carol' });
    expect(within(header).getByRole('link', { name: '0 followers' })).toBeInTheDocument();

    await user.click(await within(header).findByRole('button', { name: 'Follow @carol' }));
    expect(await within(header).findByRole('link', { name: '1 follower' })).toBeInTheDocument();
    expect(within(header).getByText('You follow @carol')).toBeInTheDocument();
    expect(backend.follows.some((f) => f.follower === alice.id && f.followee === carol.id)).toBe(true);

    await user.click(within(header).getByRole('button', { name: 'Unfollow @carol' }));
    expect(await within(header).findByRole('link', { name: '0 followers' })).toBeInTheDocument();
    expect(backend.follows.some((f) => f.follower === alice.id && f.followee === carol.id)).toBe(false);
  });

  it('a newly followed person\'s posts appear in Home', async () => {
    const { backend, alice } = community();
    const user = userEvent.setup();
    renderApp('/u/carol', { api: createFakeApi(backend, alice.id) });
    await user.click(await screen.findByRole('button', { name: 'Follow @carol' }));
    await screen.findByText('You follow @carol');
    await user.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Home' }));
    expect(bodies(await screen.findByRole('list', { name: 'Your feed' }))).toContain('carol only');
  });

  it('shows your own profile with Edit profile instead of Follow', async () => {
    const { backend, alice } = community();
    renderApp('/profile', { api: createFakeApi(backend, alice.id) });
    const header = await screen.findByRole('region', { name: 'Profile of @alice' });
    expect(within(header).getByRole('link', { name: 'Edit profile' })).toHaveAttribute('href', '/settings');
    expect(within(header).queryByRole('button', { name: /follow/i })).not.toBeInTheDocument();
    expect(bodies(await screen.findByRole('list', { name: 'Posts by @alice' }))).toEqual(['alice own']);
  });
});

describe('Explore', () => {
  it('shows recent public posts by default', async () => {
    const { backend } = community();
    renderApp('/explore', { api: createFakeApi(backend) });
    const list = await screen.findByRole('list', { name: 'Recent posts' });
    expect(bodies(list)[0]).toMatch(/^bob newest/);
  });

  it('lists new members, newest first', async () => {
    const backend = new FakeBackend();
    backend.seedMember('1', 'oldtimer', { created_at: '2026-01-01T00:00:00.000Z' });
    backend.seedMember('2', 'newcomer', { created_at: '2026-12-01T00:00:00.000Z' });
    renderApp('/explore?tab=people', { api: createFakeApi(backend) });
    const list = await screen.findByRole('list', { name: 'New members' });
    expect(within(list).getAllByRole('link').map((a) => a.textContent)).toEqual(['@newcomer', '@oldtimer']);
  });

  it('ranks "Most followed" only by follower count, shows the count, and explains it', async () => {
    const backend = new FakeBackend();
    const [a, b, c, d] = ['ann', 'ben', 'cat', 'dan'].map((n) => backend.seedMember(n, n));
    backend.seedFollow(a!.id, c!.id);
    backend.seedFollow(b!.id, c!.id);
    backend.seedFollow(a!.id, b!.id);
    renderApp('/explore?tab=popular', { api: createFakeApi(backend) });
    const list = await screen.findByRole('list', { name: 'Most followed accounts' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => within(r).getAllByRole('link')[0]!.getAttribute('href'))).toEqual(['/u/cat', '/u/ben']);
    expect(within(rows[0]!).getByText(/^2 followers · 0 posts$/)).toBeInTheDocument();
    expect(screen.getByText(/sorted by one thing only: how many followers they have/)).toBeInTheDocument();
    expect(within(list).queryByText(/@dan/)).not.toBeInTheDocument(); // no followers, not listed
    void d;
  });
});

describe('editing your profile', () => {
  it('sets and removes a header image, shown on the profile', async () => {
    const { backend, alice } = community();
    const user = userEvent.setup();
    renderApp('/settings', { api: createFakeApi(backend, alice.id) });
    const input = await screen.findByLabelText(/Header image/);
    await user.upload(input, new File(['img'], 'banner.png', { type: 'image/png' }));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
    const path = backend.accounts.get(alice.id)!.header_path!;
    expect(path).toMatch(new RegExp(`^${alice.id}/.+\\.webp$`));
    expect(backend.headerFiles.has(path)).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Remove header' }));
    expect(await screen.findByText('Header image removed.')).toBeInTheDocument();
    expect(backend.accounts.get(alice.id)!.header_path).toBeNull();
    expect(backend.headerFiles.size).toBe(0);
  });

  it('shows the header image at the top of the profile', async () => {
    const { backend, alice } = community();
    backend.accounts.get(alice.id)!.header_path = `${alice.id}/banner.webp`;
    renderApp('/u/alice', { api: createFakeApi(backend) });
    const header = await screen.findByRole('region', { name: 'Profile of @alice' });
    expect(header.querySelector('.profile-header__image')).toHaveAttribute(
      'src',
      `https://storage.test/headers/${alice.id}/banner.webp`,
    );
  });
});
