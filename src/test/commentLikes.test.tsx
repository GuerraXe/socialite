/**
 * Hearts on comments, clicked through on a post page against the in-memory
 * fake server. (The database rules are proven in src/test/db/commentLikes.db.test.ts.)
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import type { FakeSocialApi } from './fakeSocialApi';
import { renderApp } from './helpers';

function town() {
  const backend = new FakeBackend();
  const alice = backend.seedMember('phrase-a', 'alice', { display_name: 'Alice A' });
  const bob = backend.seedMember('phrase-b', 'bob', { display_name: 'Bob B' });
  const post = backend.seedPost(alice.id, 'Sunset over the lake');
  const bobs = backend.seedComment(post.id, bob.id, 'Gorgeous colours');
  const alices = backend.seedComment(post.id, alice.id, 'Thanks, it was cold!');
  return { backend, alice, bob, post, bobs, alices };
}

function signedIn(backend: FakeBackend, userId: string, path: string) {
  const r = renderApp(path, { api: createFakeApi(backend, userId) });
  return { ...r, social: r.social as FakeSocialApi, user: userEvent.setup() };
}

const commentBy = (username: string) => screen.findByRole('article', { name: `Comment by @${username}` });

describe('hearts on comments', () => {
  it('can be given to anyone\'s comment, including your own, and taken back', async () => {
    const { backend, alice, post, bobs, alices } = town();
    const { user } = signedIn(backend, alice.id, `/p/${post.id}`);

    const onBobs = within(await commentBy('bob'));
    await user.click(onBobs.getByRole('button', { name: 'Like comment by @bob, 0 likes' }));
    const pressed = onBobs.getByRole('button', { name: 'Unlike comment by @bob, 1 like' });
    expect(pressed).toHaveAttribute('aria-pressed', 'true');
    expect(pressed).toHaveTextContent('1');
    expect(backend.commentLikes).toEqual([{ user: alice.id, comment: bobs.id }]);

    const onMine = within(await commentBy('alice'));
    await user.click(onMine.getByRole('button', { name: /^Like comment by @alice/ }));
    expect(onMine.getByRole('button', { name: 'Unlike comment by @alice, 1 like' })).toBeInTheDocument();
    expect(backend.commentLikes).toContainEqual({ user: alice.id, comment: alices.id });

    await user.click(pressed);
    expect(await onBobs.findByRole('button', { name: 'Like comment by @bob, 0 likes' })).toHaveAttribute('aria-pressed', 'false');
    expect(backend.commentLikes).toEqual([{ user: alice.id, comment: alices.id }]);
  });

  it('show other people\'s hearts after a refresh, and tell the comment\'s author', async () => {
    const { backend, alice, bob, post } = town();
    const first = signedIn(backend, alice.id, `/p/${post.id}`);
    await first.user.click(within(await commentBy('bob')).getByRole('button', { name: /^Like comment by @bob/ }));
    await waitFor(() => expect(backend.commentLikes).toHaveLength(1));
    first.unmount();

    signedIn(backend, bob.id, '/notifications');
    const note = await screen.findByRole('link', { name: /Alice A liked your comment/ });
    expect(note).toHaveAttribute('href', `/p/${post.id}`);
    expect(note).toHaveTextContent('Gorgeous colours');
  });

  it('go back as they were when saving fails', async () => {
    const { backend, alice, post } = town();
    const { user, social } = signedIn(backend, alice.id, `/p/${post.id}`);
    const onBobs = within(await commentBy('bob'));
    social.failAll = true;
    await user.click(onBobs.getByRole('button', { name: /^Like comment by @bob/ }));
    expect(await onBobs.findByRole('alert')).toHaveTextContent(/Try again|went wrong|server/i);
    expect(onBobs.getByRole('button', { name: 'Like comment by @bob, 0 likes' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('ask guests to create an account', async () => {
    const { backend, post } = town();
    renderApp(`/p/${post.id}`, { api: createFakeApi(backend) });
    const onBobs = within(await commentBy('bob'));
    await userEvent.click(onBobs.getByRole('button', { name: /^Like comment by @bob/ }));
    expect(screen.getByText(/Create an account to like comments/)).toBeInTheDocument();
    expect(backend.commentLikes).toEqual([]);
  });
});
