/**
 * Stages 5–6 in the website: photos and video in posts (choosing, checking,
 * previews, upload progress, failures and retries), likes, comments and
 * replies, reposts and quotes, editing and deleting, single post pages and
 * share links. Driven through the real pages against the in-memory fake
 * server; the database rules behind them are proven in src/test/db.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import type { FakeSocialApi } from './fakeSocialApi';
import { renderApp } from './helpers';
import { MAGIC } from './mediaFixtures';

// jsdom can't decode pictures or play video; the real processing runs in browsers.
const processing = vi.hoisted(() => ({
  imageFails: false,
  video: { durationMs: 12_000, width: 1280, height: 720 } as { durationMs: number; width: number; height: number } | Error,
}));
vi.mock('../lib/media/process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/media/process')>()),
  preparePostImage: async () => {
    if (processing.imageFails) throw new Error("This picture couldn't be opened.");
    return { blob: new Blob(['x'.repeat(400 * 1024)], { type: 'image/webp' }), ext: 'webp', mime: 'image/webp', width: 1600, height: 1200 };
  },
  probeVideo: async () => {
    if (processing.video instanceof Error) throw processing.video;
    return processing.video;
  },
}));

beforeAll(() => {
  // jsdom has no object URLs.
  URL.createObjectURL = vi.fn(() => 'blob:preview');
  URL.revokeObjectURL = vi.fn();
});
beforeEach(() => {
  processing.imageFails = false;
  processing.video = { durationMs: 12_000, width: 1280, height: 720 };
});

const MB = 1024 * 1024;
const photo = (name = 'beach.jpg', size = 3 * MB) =>
  new File([MAGIC.jpeg, new Uint8Array(size - MAGIC.jpeg.length)], name, { type: 'image/jpeg' });
const clip = (name = 'clip.mp4') => new File([MAGIC.mp4, new Uint8Array(1000)], name, { type: 'video/mp4' });

/** alice (signed in), bob whom she follows, carol whom she doesn't. */
function community() {
  const backend = new FakeBackend();
  const alice = backend.seedMember('phrase-a', 'alice', { display_name: 'Alice A' });
  const bob = backend.seedMember('phrase-b', 'bob', { display_name: 'Bob B' });
  const carol = backend.seedMember('phrase-c', 'carol');
  backend.seedFollow(alice.id, bob.id);
  const bobPost = backend.seedPost(bob.id, 'Hello from bob', '2026-12-01T10:00:00.000Z');
  return { backend, alice, bob, carol, bobPost };
}
function signedIn(backend: FakeBackend, userId: string, path = '/') {
  const api = createFakeApi(backend, userId);
  const r = renderApp(path, { api });
  return { ...r, social: r.social as FakeSocialApi };
}
const user = () => userEvent.setup({ applyAccept: false });
const fileInput = () => screen.getByLabelText(/Add photos or a video|Add more/) as HTMLInputElement;
const card = async (text: string) => {
  const body = await screen.findByText(text);
  return body.closest('article') as HTMLElement;
};

describe('posting photos', () => {
  it('previews chosen photos, shows how much they shrank, then publishes them in order', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.type(screen.getByLabelText("What's on your mind?"), 'Holiday!');
    await u.upload(fileInput(), [photo('one.jpg'), photo('two.jpg')]);

    const attached = await screen.findByRole('list', { name: 'Attached photos and video' });
    expect(within(attached).getAllByRole('listitem')).toHaveLength(2);
    expect(await within(attached).findAllByText('1600×1200 · 400 KB (was 3.0 MB)')).toHaveLength(2);
    expect(within(attached).getByRole('img', { name: 'Preview of one.jpg' })).toHaveAttribute('src', 'blob:preview');

    await u.type(within(attached).getAllByLabelText(/Description for people/)[0]!, 'Sand and sea');
    await u.click(screen.getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText('Your post is published.')).toBeInTheDocument();
    const article = await card('Holiday!');
    const imgs = within(article).getAllByRole('img').filter((i) => i.getAttribute('src')?.includes('post-media'));
    expect(imgs.map((i) => i.getAttribute('alt'))).toEqual(['Sand and sea', 'Photo 2 of 2']);
    expect(imgs[0]).toHaveAttribute('loading', 'lazy');
    const saved = backend.posts.find((p) => p.body === 'Holiday!')!;
    expect(saved.media.map((m) => m.mime_type)).toEqual(['image/webp', 'image/webp']);
    expect([...backend.mediaFiles.keys()].every((p) => p.startsWith(`${alice.id}/`))).toBe(true);
  });

  it('publishes a photo with no words, but not an empty post', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    const publish = await screen.findByRole('button', { name: 'Publish' });
    expect(publish).toBeDisabled();
    await u.upload(fileInput(), photo());
    await screen.findByText(/1600×1200/);
    expect(publish).toBeEnabled();
    await u.click(publish);
    await screen.findByText('Your post is published.');
    expect(backend.posts.at(-1)).toMatchObject({ body: '', author_id: alice.id });
  });

  it('refuses a file that is not really a picture, whatever it is called', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), new File([MAGIC.html], 'cute-cat.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByText(/"cute-cat\.jpg" isn't a photo or video SociaLite can use/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Attached photos and video' })).not.toBeInTheDocument();
  });

  it('keeps to 4 photos, never mixes photos and video, and explains why', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), [photo('1.jpg'), photo('2.jpg'), photo('3.jpg'), photo('4.jpg'), photo('5.jpg')]);
    expect(await screen.findByText('A post can have up to 4 photos, so 1 photo was left out.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Attached photos and video' })).getAllByRole('listitem')).toHaveLength(4);
    // Full: the picker is switched off.
    expect(fileInput()).toBeDisabled();
    await u.click(screen.getAllByRole('button', { name: /Remove photo/ })[0]!);
    await u.upload(fileInput(), clip());
    expect(await screen.findByText('A post can have up to 4 photos or 1 video, not both.')).toBeInTheDocument();
  });

  it('lets you remove a photo before publishing', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), [photo('keep.jpg'), photo('drop.jpg')]);
    await screen.findAllByText(/1600×1200/);
    await u.click(screen.getByRole('button', { name: 'Remove photo drop.jpg' }));
    await u.type(screen.getByLabelText("What's on your mind?"), 'Just one');
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Your post is published.');
    expect(backend.posts.at(-1)!.media).toHaveLength(1);
  });

  it('shows a picture that could not be processed, and blocks publishing until it is removed', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    processing.imageFails = true;
    await screen.findByRole('heading', { name: 'New post' });
    await u.type(screen.getByLabelText("What's on your mind?"), 'Broken');
    await u.upload(fileInput(), photo('damaged.jpg'));
    expect(await screen.findByText("This picture couldn't be opened.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
    await u.click(screen.getByRole('button', { name: 'Remove photo damaged.jpg' }));
    expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled();
  });
});

describe('uploading', () => {
  it('shows upload progress while files are being sent', async () => {
    const { backend, alice } = community();
    const { social } = signedIn(backend, alice.id, '/new');
    const u = user();
    social.holdUploads = true;
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), photo());
    await screen.findByText(/1600×1200/);
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Uploading… 50%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Uploading beach.jpg' })).toHaveAttribute('value', '50');
    expect(screen.getByRole('button', { name: 'Uploading…' })).toBeDisabled();
    await act(async () => social.releaseUploads());
    expect(await screen.findByText('Your post is published.')).toBeInTheDocument();
  });

  it('retries only the files that failed, then publishes', async () => {
    const { backend, alice } = community();
    const { social } = signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), [photo('a.jpg'), photo('b.jpg')]);
    await screen.findAllByText(/1600×1200/);
    social.failUploads = 1; // the first file fails, the second succeeds
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText(/1 file didn't upload\. Press Publish to try again, or remove it\./)).toBeInTheDocument();
    expect(screen.getByText('The connection was lost during the upload.')).toBeInTheDocument();
    expect(screen.getByText('Uploaded')).toBeInTheDocument();
    expect(social.calls.filter((c) => c === 'uploadMedia')).toHaveLength(2);
    expect(social.calls).not.toContain('createPost');

    await u.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText('Your post is published.');
    expect(social.calls.filter((c) => c === 'uploadMedia')).toHaveLength(3);
    expect(backend.posts.at(-1)!.media).toHaveLength(2);
  });

  it('can cancel an upload; nothing is published', async () => {
    const { backend, alice } = community();
    const { social } = signedIn(backend, alice.id, '/new');
    const u = user();
    social.holdUploads = true;
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), photo());
    await screen.findByText(/1600×1200/);
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await u.click(await screen.findByRole('button', { name: 'Cancel upload' }));
    expect(await screen.findByRole('button', { name: 'Publish' })).toBeEnabled();
    expect(social.calls).not.toContain('createPost');
    expect(backend.mediaFiles.size).toBe(0);
  });

  it('keeps uploaded files when publishing fails, and does not upload them twice', async () => {
    const { backend, alice } = community();
    const { social } = signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), photo());
    await screen.findByText(/1600×1200/);
    social.failNextCreate = 'rate_limited';
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText(/You're doing that too often/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Your post is published.');
    expect(social.calls.filter((c) => c === 'uploadMedia')).toHaveLength(1);
  });

  it('deletes uploaded files that never made it into a post when you leave', async () => {
    const { backend, alice } = community();
    const { social, router } = signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), [photo('a.jpg'), photo('b.jpg')]);
    await screen.findAllByText(/1600×1200/);
    social.failUploads = 1;
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText(/didn't upload/);
    expect(backend.mediaFiles.size).toBe(1);
    await act(() => router.navigate('/'));
    await waitFor(() => expect(backend.mediaFiles.size).toBe(0));
  });
});

describe('posting video', () => {
  it('checks the video, warns that its location is not removed, and publishes it', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.type(screen.getByLabelText("What's on your mind?"), 'Watch this');
    await u.upload(fileInput(), clip());
    expect(await screen.findByText(/0:12 · 1 KB/)).toBeInTheDocument();
    expect(screen.getByText(/Videos are uploaded exactly as they are/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Your post is published.');
    const article = await card('Watch this');
    const video = article.querySelector('video')!;
    expect(video).toHaveAttribute('controls');
    expect(video).not.toHaveAttribute('autoplay');
    expect(video).toHaveAttribute('aria-label', 'Video, 0:12');
    expect(backend.posts.at(-1)!.media[0]).toMatchObject({ kind: 'video', duration_ms: 12_000, mime_type: 'video/mp4' });
  });

  it('refuses a video that is too long', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    processing.video = new Error('This video is 95 seconds long. Videos can be up to 60 seconds.');
    await screen.findByRole('heading', { name: 'New post' });
    await u.type(screen.getByLabelText("What's on your mind?"), 'Long one');
    await u.upload(fileInput(), clip());
    expect(await screen.findByText(/Videos can be up to 60 seconds/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDisabled();
  });

  it('refuses QuickTime and oversized videos before doing anything', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.upload(fileInput(), new File([MAGIC.mov], 'IMG_0001.MOV', { type: 'video/quicktime' }));
    expect(await screen.findByText(/QuickTime \(\.mov\) video/)).toBeInTheDocument();
    const huge = new File([MAGIC.mp4, new Uint8Array(46 * MB)], 'huge.mp4', { type: 'video/mp4' });
    await u.upload(fileInput(), huge);
    expect(await screen.findByText(/"huge\.mp4" is 46 MB\. Videos can be up to 45 MB/)).toBeInTheDocument();
  });
});

describe('likes', () => {
  it('likes and unlikes a post; the count and your like are saved', async () => {
    const { backend, alice, carol, bobPost } = community();
    backend.likes.push({ user: carol.id, post: bobPost.id });
    signedIn(backend, alice.id);
    const u = user();
    const article = await card('Hello from bob');
    const like = within(article).getByRole('button', { name: 'Like, 1 like' });
    expect(like).toHaveAttribute('aria-pressed', 'false');
    await u.click(like);
    const unlike = await within(article).findByRole('button', { name: 'Unlike, 2 likes' });
    expect(unlike).toHaveAttribute('aria-pressed', 'true');
    expect(backend.likes).toContainEqual({ user: alice.id, post: bobPost.id });
    await u.click(unlike);
    await within(article).findByRole('button', { name: 'Like, 1 like' });
    expect(backend.likes).not.toContainEqual({ user: alice.id, post: bobPost.id });
  });

  it('puts the like back as it was when saving fails', async () => {
    const { backend, alice } = community();
    const { social } = signedIn(backend, alice.id);
    const u = user();
    const article = await card('Hello from bob');
    social.failAll = true;
    await u.click(within(article).getByRole('button', { name: 'Like, 0 likes' }));
    expect(await within(article).findByRole('alert')).toHaveTextContent('Something went wrong on the server');
    expect(within(article).getByRole('button', { name: 'Like, 0 likes' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('asks guests to create an account instead of liking', async () => {
    const { backend } = community();
    renderApp('/', { api: createFakeApi(backend) });
    const u = user();
    const article = await card('Hello from bob');
    await u.click(within(article).getByRole('button', { name: 'Like, 0 likes' }));
    expect(within(article).getByText('Create an account to like posts.')).toBeInTheDocument();
    expect(backend.likes).toEqual([]);
  });
});

describe('comments and replies', () => {
  it('comments on a post from its page; the count updates and the comment is saved', async () => {
    const { backend, alice, bobPost } = community();
    signedIn(backend, alice.id, `/p/${bobPost.id}`);
    const u = user();
    expect(await screen.findByText('No comments yet')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Add a comment'), 'Nice one!');
    await u.click(screen.getByRole('button', { name: 'Comment' }));
    const comments = await screen.findByRole('list', { name: 'Comments' });
    expect(within(comments).getByText('Nice one!')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Comments, 1 comment' })).toBeInTheDocument();
    expect(backend.comments).toMatchObject([{ post_id: bobPost.id, author_id: alice.id, body: 'Nice one!', parent_id: null }]);
    expect(screen.getByLabelText('Add a comment')).toHaveValue('');
  });

  it('lists comments oldest first and loads more on request', async () => {
    const { backend, alice, bob, bobPost } = community();
    for (let i = 0; i < 25; i++) backend.seedComment(bobPost.id, bob.id, `comment ${i}`);
    signedIn(backend, alice.id, `/p/${bobPost.id}`);
    const u = user();
    const list = await screen.findByRole('list', { name: 'Comments' });
    const texts = () => within(list).getAllByRole('article').map((a) => a.querySelector('.comment__body')!.textContent);
    expect(texts()).toHaveLength(20);
    expect(texts()[0]).toBe('comment 0');
    await u.click(screen.getByRole('button', { name: 'Show more comments' }));
    await waitFor(() => expect(texts()).toHaveLength(25));
    expect(texts().at(-1)).toBe('comment 24');
  });

  it('replies to a comment, and replying to a reply stays in the same thread', async () => {
    const { backend, alice, bob, carol, bobPost } = community();
    const c = backend.seedComment(bobPost.id, bob.id, 'Thoughts?');
    backend.seedComment(bobPost.id, carol.id, 'I agree', c.id);
    signedIn(backend, alice.id, `/p/${bobPost.id}`);
    const u = user();
    const top = await card('Thoughts?');
    await u.click(within(top).getByRole('button', { name: 'View 1 reply' }));
    const replies = await within(top).findByRole('list', { name: 'Replies to @bob' });
    const carolsReply = within(replies).getByText('I agree').closest('article')!;
    await u.click(within(carolsReply).getByRole('button', { name: 'Reply' }));
    const box = within(top).getByLabelText('Reply to @bob');
    expect(box).toHaveValue('@carol ');
    await u.type(box, 'me too');
    await u.click(within(box.closest('form')!).getByRole('button', { name: 'Reply' }));
    expect(await within(replies).findByText(/me too/)).toBeInTheDocument();
    expect(backend.comments.at(-1)).toMatchObject({ parent_id: c.id, body: '@carol me too', author_id: alice.id });
    expect(screen.getByRole('link', { name: 'Comments, 3 comments' })).toBeInTheDocument();
  });

  it('edits your own comment (marked edited) and offers no edit or delete on other people\'s', async () => {
    const { backend, alice, bob, bobPost } = community();
    backend.seedComment(bobPost.id, bob.id, 'Bob says hi');
    backend.seedComment(bobPost.id, alice.id, 'Tpyo here');
    signedIn(backend, alice.id, `/p/${bobPost.id}`);
    const u = user();
    const bobs = await card('Bob says hi');
    expect(within(bobs).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(bobs).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    const mine = await card('Tpyo here');
    await u.click(within(mine).getByRole('button', { name: 'Edit' }));
    const box = within(mine).getByLabelText('Edit your comment');
    await u.clear(box);
    await u.type(box, 'Typo here');
    await u.click(within(mine).getByRole('button', { name: 'Save' }));
    expect(await within(mine).findByText('Typo here')).toBeInTheDocument();
    expect(within(mine).getByText('· edited')).toBeInTheDocument();
    expect(backend.comments.find((c) => c.author_id === alice.id)!.body).toBe('Typo here');
  });

  it('deletes your own comment and its replies after confirming', async () => {
    const { backend, alice, bob, bobPost } = community();
    const mine = backend.seedComment(bobPost.id, alice.id, 'Delete me');
    backend.seedComment(bobPost.id, bob.id, 'A reply', mine.id);
    signedIn(backend, alice.id, `/p/${bobPost.id}`);
    const u = user();
    const article = await card('Delete me');
    await u.click(within(article).getByRole('button', { name: 'Delete' }));
    expect(within(article).getByText('Delete this comment and its 1 reply?')).toBeInTheDocument();
    await u.click(within(article).getByRole('button', { name: 'Yes, delete' }));
    expect(await screen.findByText('No comments yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Comments, 0 comments' })).toBeInTheDocument();
    expect(backend.comments.every((c) => c.deleted)).toBe(true);
  });

  it('lets guests read comments, and asks them to join to write one', async () => {
    const { backend, bob, bobPost } = community();
    backend.seedComment(bobPost.id, bob.id, 'Public comment');
    renderApp(`/p/${bobPost.id}`, { api: createFakeApi(backend) });
    expect(await screen.findByText('Public comment')).toBeInTheDocument();
    expect(screen.getByText('Create an account to comment.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Add a comment')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reply' })).not.toBeInTheDocument();
  });
});

describe('reposts and quotes', () => {
  it('reposts a post: it shows on your profile as "You reposted", and can be undone', async () => {
    const { backend, alice, bobPost } = community();
    const { router } = signedIn(backend, alice.id);
    const u = user();
    const article = await card('Hello from bob');
    await u.click(within(article).getByRole('button', { name: 'Repost, 0 reposts' }));
    await u.click(within(article).getByRole('button', { name: 'Repost' }));
    expect(await within(article).findByRole('button', { name: 'Repost, 1 repost' })).toBeInTheDocument();
    expect(backend.posts.filter((p) => p.is_repost && p.repost_of_id === bobPost.id && !p.deleted)).toHaveLength(1);

    await act(() => router.navigate('/u/alice'));
    const list = await screen.findByRole('list', { name: 'Posts by @alice' });
    expect(within(list).getByText('You reposted')).toBeInTheDocument();
    const reposted = within(list).getByText('Hello from bob').closest('article')!;
    await u.click(within(reposted).getByRole('button', { name: 'Repost, 1 repost' }));
    await u.click(within(reposted).getByRole('button', { name: 'Undo repost' }));
    await waitFor(() => expect(within(list).queryByText('Hello from bob')).not.toBeInTheDocument());
    expect(backend.posts.filter((p) => p.is_repost && !p.deleted)).toHaveLength(0);
  });

  it('shows reposts by people you follow in Home, with who reposted it', async () => {
    const { backend, alice, bob, carol } = community();
    const carols = backend.seedPost(carol.id, 'Carol original', '2026-12-01T09:00:00.000Z');
    backend.seedPost(bob.id, '', '2026-12-01T11:00:00.000Z', { is_repost: true, repost_of_id: carols.id });
    signedIn(backend, alice.id);
    const article = await card('Carol original');
    expect(within(article).getByRole('link', { name: 'Bob B' })).toHaveAttribute('href', '/u/bob');
    expect(within(article).getByText(/reposted/)).toBeInTheDocument();
  });

  it('quotes a post with your own words', async () => {
    const { backend, alice, bobPost } = community();
    signedIn(backend, alice.id);
    const u = user();
    const article = await card('Hello from bob');
    await u.click(within(article).getByRole('button', { name: 'Repost, 0 reposts' }));
    await u.click(within(article).getByRole('link', { name: 'Quote with your own words' }));
    expect(await screen.findByRole('heading', { name: 'Quote a post' })).toBeInTheDocument();
    expect(screen.getByText('Hello from bob')).toBeInTheDocument();
    await u.type(screen.getByLabelText('Add your words'), 'So true');
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Your post is published.');
    const quote = await card('So true');
    expect(within(quote).getByText('Hello from bob')).toBeInTheDocument();
    expect(within(quote).getByRole('link', { name: 'Open the quoted post' })).toHaveAttribute('href', `/p/${bobPost.id}`);
    expect(backend.posts.at(-1)).toMatchObject({ body: 'So true', repost_of_id: bobPost.id, is_repost: false });
  });

  it('says so when the quoted post was deleted', async () => {
    const { backend, alice, bob } = community();
    const gone = backend.seedPost(bob.id, 'Soon gone', '2026-12-01T08:00:00.000Z');
    backend.seedPost(alice.id, 'Quoting it', '2026-12-01T12:00:00.000Z', { repost_of_id: gone.id });
    gone.deleted = true;
    signedIn(backend, alice.id);
    const article = await card('Quoting it');
    expect(within(article).getByText('The quoted post is no longer available.')).toBeInTheDocument();
  });

  it('asks guests to create an account instead of reposting', async () => {
    const { backend } = community();
    renderApp('/', { api: createFakeApi(backend) });
    const u = user();
    const article = await card('Hello from bob');
    await u.click(within(article).getByRole('button', { name: 'Repost, 0 reposts' }));
    expect(within(article).getByText('Create an account to repost.')).toBeInTheDocument();
  });
});

describe('editing and deleting posts', () => {
  it('edits your own post; it shows as edited and the change is saved', async () => {
    const { backend, alice } = community();
    backend.seedPost(alice.id, 'Frist post', '2026-12-01T12:00:00.000Z');
    signedIn(backend, alice.id);
    const u = user();
    const article = await card('Frist post');
    await u.click(within(article).getByRole('button', { name: 'Edit' }));
    const box = within(article).getByLabelText('Edit your post');
    await u.clear(box);
    await u.type(box, 'First post');
    await u.click(within(article).getByRole('button', { name: 'Save' }));
    expect(await within(article).findByText('First post')).toBeInTheDocument();
    expect(within(article).getByText('· edited')).toBeInTheDocument();
    expect(backend.posts.find((p) => p.author_id === alice.id)!.body).toBe('First post');
  });

  it('won\'t empty a text-only post', async () => {
    const { backend, alice } = community();
    backend.seedPost(alice.id, 'Words', '2026-12-01T12:00:00.000Z');
    signedIn(backend, alice.id);
    const u = user();
    const article = await card('Words');
    await u.click(within(article).getByRole('button', { name: 'Edit' }));
    await u.clear(within(article).getByLabelText('Edit your post'));
    await u.click(within(article).getByRole('button', { name: 'Save' }));
    expect(within(article).getByText('Write something first.')).toBeInTheDocument();
  });

  it('offers no Edit or Delete on other people\'s posts', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id);
    const article = await card('Hello from bob');
    expect(within(article).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(within(article).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('deleting a post with photos also removes the files', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/new');
    const u = user();
    await screen.findByRole('heading', { name: 'New post' });
    await u.type(screen.getByLabelText("What's on your mind?"), 'Short-lived');
    await u.upload(fileInput(), photo());
    await screen.findByText(/1600×1200/);
    await u.click(screen.getByRole('button', { name: 'Publish' }));
    await screen.findByText('Your post is published.');
    const article = await card('Short-lived');
    expect(backend.mediaFiles.size).toBe(1);
    await u.click(within(article).getByRole('button', { name: 'Delete' }));
    await u.click(within(article).getByRole('button', { name: 'Yes, delete' }));
    await waitFor(() => expect(screen.queryByText('Short-lived')).not.toBeInTheDocument());
    expect(backend.mediaFiles.size).toBe(0);
  });
});

describe('single post pages and share links', () => {
  it('anyone can open a post\'s link, without an account', async () => {
    const { backend, bobPost } = community();
    renderApp(`/p/${bobPost.id}`, { api: createFakeApi(backend) });
    expect(await screen.findByText('Hello from bob')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Post' })).toBeInTheDocument();
    expect(document.title).toBe('Post by @bob · SociaLite');
  });

  it('copies a post\'s public link', async () => {
    const { backend, alice, bobPost } = community();
    signedIn(backend, alice.id);
    const u = user();
    const article = await card('Hello from bob');
    await u.click(within(article).getByRole('button', { name: 'Copy link to this post' }));
    expect(await navigator.clipboard.readText()).toBe(`http://localhost:3000/#/p/${bobPost.id}`);
    expect(within(article).getByText('Copied')).toBeInTheDocument();
  });

  it('shows the link to copy by hand when the clipboard is not available', async () => {
    const { backend, alice, bobPost } = community();
    signedIn(backend, alice.id);
    const u = user();
    const article = await card('Hello from bob');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    await u.click(within(article).getByRole('button', { name: 'Copy link to this post' }));
    expect(within(article).getByLabelText(/Copy this link to share the post/)).toHaveValue(`http://localhost:3000/#/p/${bobPost.id}`);
  });

  it('the time on a post opens its page', async () => {
    const { backend, alice, bobPost } = community();
    signedIn(backend, alice.id);
    const article = await card('Hello from bob');
    expect(within(article).getByRole('link', { name: /open this post/ })).toHaveAttribute('href', `/p/${bobPost.id}`);
  });

  it('says plainly when a post doesn\'t exist or was deleted', async () => {
    const { backend, bobPost } = community();
    bobPost.deleted = true;
    renderApp(`/p/${bobPost.id}`, { api: createFakeApi(backend) });
    expect(await screen.findByText("This post isn't here")).toBeInTheDocument();
  });

  it('a plain repost\'s link opens the original post', async () => {
    const { backend, bob, carol, bobPost } = community();
    const r = backend.seedPost(carol.id, '', undefined, { is_repost: true, repost_of_id: bobPost.id });
    const { router } = renderApp(`/p/${r.id}`, { api: createFakeApi(backend) });
    expect(await screen.findByText('Hello from bob')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/p/${bobPost.id}`);
    expect(bob.id).toBeTruthy();
  });

  it('deleting a post from its own page goes back to Home', async () => {
    const { backend, alice } = community();
    const mine = backend.seedPost(alice.id, 'Mine to delete');
    signedIn(backend, alice.id, `/p/${mine.id}`);
    const u = user();
    const article = await card('Mine to delete');
    await u.click(await within(article).findByRole('button', { name: 'Delete' }));
    await u.click(within(article).getByRole('button', { name: 'Yes, delete' }));
    expect(await screen.findByText('Your post was deleted.')).toBeInTheDocument();
  });
});
