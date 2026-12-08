/**
 * Stage 8 in the website: the search box on Explore, people and post results,
 * and #hashtag links, driven through the real pages against the in-memory fake
 * server. (The database rules behind search are proven in src/test/db/search.db.test.ts.)
 */
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import { renderApp } from './helpers';
import { memberSearchText, postMatches, searchWords } from '../lib/social/search';
import { splitText } from '../lib/social/format';

function town() {
  const backend = new FakeBackend();
  const painter = backend.seedMember('p1', 'painter', { display_name: 'Pat Brush' });
  const fan = backend.seedMember('p2', 'paintball_fan', { display_name: 'Robin' });
  backend.seedMember('p3', 'quiet_one', { display_name: 'Painting Polly' });
  backend.seedPost(painter.id, 'Painting the old bridge at sunset #Art', '2026-12-01T10:00:00.000Z');
  backend.seedPost(fan.id, 'Sunset run along the river', '2026-12-02T10:00:00.000Z');
  backend.seedPost(fan.id, 'Nothing to see here', '2026-12-03T10:00:00.000Z');
  return backend;
}
const bodies = (list: HTMLElement) => within(list).getAllByRole('article').map((a) => a.querySelector('.post__body')!.textContent);

describe('search rules', () => {
  it('splits words like the database does', () => {
    expect(searchWords('  #Art, painting!  ')).toEqual(['art', 'painting']);
    expect(searchWords('!!! ...')).toEqual([]);
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8);
    expect(memberSearchText('  @@Painter ')).toBe('painter');
  });

  it('matches every word from its start', () => {
    expect(postMatches('Painting at sunset', ['paint', 'sun'])).toBe(true);
    expect(postMatches('Painting at sunset', ['int'])).toBe(false);
    expect(postMatches('Painting at sunset', ['paint', 'moon'])).toBe(false);
    expect(postMatches('anything', [])).toBe(false);
  });

  it('turns #hashtags into tag pieces, but not inside addresses or after letters', () => {
    expect(splitText('Love #Art and #café_2!')).toEqual([
      { kind: 'text', text: 'Love ' },
      { kind: 'tag', text: '#Art', tag: 'art' },
      { kind: 'text', text: ' and ' },
      { kind: 'tag', text: '#café_2', tag: 'café_2' },
      { kind: 'text', text: '!' },
    ]);
    expect(splitText('see https://x.com/#top and a#b and #1st and &#39;').every((p) => p.kind !== 'tag')).toBe(true);
  });
});

describe('searching on Explore', () => {
  it('finds people (best match first) and posts containing every word', async () => {
    renderApp('/explore', { api: createFakeApi(town()) });
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search people and posts' }), 'paint');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));

    const people = await screen.findByRole('list', { name: 'People found' });
    expect(within(people).getAllByRole('link', { name: /@/ }).map((a) => a.getAttribute('href'))).toEqual([
      '/u/paintball_fan',
      '/u/painter',
      '/u/quiet_one',
    ]);
    const posts = await screen.findByRole('list', { name: 'Posts found' });
    expect(bodies(posts)).toEqual(['Painting the old bridge at sunset #Art']);
    expect(screen.getByRole('link', { name: 'Search results' })).toHaveAttribute('aria-current', 'page');
  });

  it('opens straight from an address, so results survive a refresh', async () => {
    renderApp('/explore?tab=search&q=sunset', { api: createFakeApi(town()) });
    const posts = await screen.findByRole('list', { name: 'Posts found' });
    expect(bodies(posts)).toEqual(['Sunset run along the river', 'Painting the old bridge at sunset #Art']);
    expect(screen.getByRole('searchbox')).toHaveValue('sunset');
    expect(await screen.findByText(/Nobody's username or name contains/)).toBeInTheDocument();
  });

  it('says plainly when nothing matches', async () => {
    renderApp('/explore?tab=search&q=zebra', { api: createFakeApi(town()) });
    expect(await screen.findByText('No posts found')).toBeInTheDocument();
    expect(screen.getByText(/Nobody's username or name contains “zebra”/)).toBeInTheDocument();
  });

  it('follows a #hashtag in a post to the posts with that tag', async () => {
    renderApp('/explore', { api: createFakeApi(town()) });
    const recent = await screen.findByRole('list', { name: 'Recent posts' });
    await userEvent.click(within(recent).getByRole('link', { name: '#Art' }));
    const posts = await screen.findByRole('list', { name: 'Posts found' });
    expect(bodies(posts)).toEqual(['Painting the old bridge at sunset #Art']);
    expect(screen.getByRole('searchbox')).toHaveValue('#art');
    expect(screen.queryByRole('heading', { name: 'People' })).not.toBeInTheDocument();
  });

  it('shows the first 5 people, then all of them on request', async () => {
    const backend = town();
    for (let i = 0; i < 7; i++) backend.seedMember(`s${i}`, `sam_${i}`);
    renderApp('/explore?tab=search&q=sam', { api: createFakeApi(backend) });
    const people = await screen.findByRole('list', { name: 'People found' });
    expect(within(people).getAllByRole('listitem')).toHaveLength(5);
    await userEvent.click(screen.getByRole('button', { name: 'Show all 7 people' }));
    expect(within(screen.getByRole('list', { name: 'People found' })).getAllByRole('listitem')).toHaveLength(7);
  });
});
