/**
 * The real Supabase adapter (createSupabaseSocialApi), checked against a stub
 * client: right database functions, right arguments, correct paging, and
 * errors in plain words.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { vi } from 'vitest';
import { AccountError } from '../lib/account/api';
import { createSupabaseSocialApi, PAGE_SIZE, postFromCard, toPage } from '../lib/social/api';

const card = (i: number) => ({
  id: `id-${i}`,
  body: `post ${i}`,
  created_at: `2026-12-01T00:00:${String(59 - i).padStart(2, '0')}.123456+00:00`,
  edited_at: null,
  is_repost: false,
  repost_of_id: null,
  like_count: 2,
  comment_count: 1,
  repost_count: 0,
  liked_by_me: true,
  reposted_by_me: false,
  author: { id: 'a1', username: 'alice', display_name: null, avatar_path: null },
  media: [],
  original: null,
});
const row = (i: number) => ({ id: `id-${i}`, created_at: card(i).created_at, card: card(i) });

function stub(result: { data?: unknown; error?: unknown } = {}) {
  const rpc = vi.fn(async () => ({ data: "data" in result ? result.data : [], error: result.error ?? null }));
  const remove = vi.fn(async () => ({ data: [], error: null }));
  const storage = { from: vi.fn(() => ({ remove, getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn/${p}` } }) })) };
  const client = { rpc, from: vi.fn(), storage } as unknown as SupabaseClient;
  return { client, rpc, remove, storage };
}

describe('Supabase social adapter', () => {
  it('asks for one extra row to know whether an older page exists', async () => {
    const { client, rpc } = stub({ data: Array.from({ length: PAGE_SIZE + 1 }, (_, i) => row(i)) });
    const page = await createSupabaseSocialApi(client).publicFeed(null);
    expect(rpc).toHaveBeenCalledWith('public_feed', { p_before_time: null, p_before_id: null, p_limit: PAGE_SIZE + 1 });
    expect(page.items).toHaveLength(PAGE_SIZE);
    expect(page.items[0]).toEqual(card(0));
    // The cursor keeps the database's exact timestamp (microseconds included).
    expect(page.next).toEqual({ key: row(PAGE_SIZE - 1).created_at, id: `id-${PAGE_SIZE - 1}` });
  });

  it('passes the cursor back for the next page, and reports the end', async () => {
    const { client, rpc } = stub({ data: [row(1)] });
    const page = await createSupabaseSocialApi(client).profilePosts('a1', { key: 'T', id: 'X' });
    expect(rpc).toHaveBeenCalledWith('profile_posts', { p_author_id: 'a1', p_before_time: 'T', p_before_id: 'X', p_limit: PAGE_SIZE + 1 });
    expect(page.next).toBeNull();
  });

  it('pages popular accounts by follower count', async () => {
    const { client, rpc } = stub();
    await createSupabaseSocialApi(client).popularMembers({ key: 7, id: 'u9' });
    expect(rpc).toHaveBeenCalledWith('popular_members', { p_before_count: 7, p_before_id: 'u9', p_limit: PAGE_SIZE + 1 });
  });

  it('uses home_feed for Home', async () => {
    const { client, rpc } = stub();
    await createSupabaseSocialApi(client).homeFeed(null);
    expect(rpc).toHaveBeenCalledWith('home_feed', expect.anything());
  });

  it('turns database errors into plain words', async () => {
    const cases: [unknown, string][] = [
      [{ message: 'rate_limited', code: 'P0001' }, 'rate_limited'],
      [{ message: 'post_not_found', code: 'P0001' }, 'post_not_found'],
      [{ message: 'comment_not_found', code: 'P0001' }, 'comment_not_found'],
      [{ message: 'media_invalid', code: 'P0001' }, 'media_invalid'],
      [{ message: 'media_not_uploaded', code: 'P0001' }, 'media_not_uploaded'],
      [{ message: 'not_allowed', code: 'P0001' }, 'not_allowed'],
      [{ message: 'new row violates row-level security policy', code: '42501' }, 'not_allowed'],
      [{ message: 'violates check constraint "posts_body_valid"', code: '23514' }, 'invalid_post'],
      [{ message: 'violates check constraint "comments_body_valid"', code: '23514' }, 'invalid_comment'],
      [{ message: 'boom', code: 'XX000' }, 'server_error'],
    ];
    for (const [error, code] of cases) {
      const { client } = stub({ error });
      const err = await createSupabaseSocialApi(client).publicFeed(null).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AccountError);
      expect((err as AccountError).code).toBe(code);
    }
  });

  it('creates posts through create_post with the words, media list and quoted post', async () => {
    const { client, rpc } = stub({ data: 'new-id' });
    const api = createSupabaseSocialApi(client);
    expect(await api.createPost({ body: 'hello' })).toEqual({ id: 'new-id' });
    expect(rpc).toHaveBeenLastCalledWith('create_post', { p_body: 'hello', p_media: [], p_quote_of: null });
    const media = [{ path: 'u1/a.webp', kind: 'image' as const, width: 10, height: 20, alt_text: 'cat' }];
    await api.createPost({ body: '', media, quoteOf: 'p9' });
    expect(rpc).toHaveBeenLastCalledWith('create_post', { p_body: '', p_media: media, p_quote_of: 'p9' });
  });

  it('deletes a post, then removes its files from storage', async () => {
    const { client, rpc, remove, storage } = stub({ data: ['u1/a.webp', 'u1/b.webp'] });
    await createSupabaseSocialApi(client).deletePost('p1');
    expect(rpc).toHaveBeenCalledWith('delete_post', { p_post_id: 'p1' });
    expect(storage.from).toHaveBeenCalledWith('post-media');
    expect(remove).toHaveBeenCalledWith(['u1/a.webp', 'u1/b.webp']);
  });

  it('does not touch storage when a deleted post had no files', async () => {
    const { client, remove } = stub({ data: [] });
    await createSupabaseSocialApi(client).deletePost('p1');
    expect(remove).not.toHaveBeenCalled();
  });

  it('uses the right functions for editing, reposting, single posts and comments', async () => {
    const { client, rpc } = stub({ data: null });
    const api = createSupabaseSocialApi(client);
    await api.editPost('p1', 'new words');
    await api.repost('p1');
    await api.undoRepost('p1');
    expect(await api.getPost('p1')).toBeNull();
    await api.comments('p1', null, null);
    await api.comments('p1', 'c1', { key: 'T', id: 'c0' });
    await api.deleteComment('c1');
    expect(rpc.mock.calls).toEqual([
      ['edit_post', { p_post_id: 'p1', p_body: 'new words' }],
      ['repost', { p_post_id: 'p1' }],
      ['undo_repost', { p_post_id: 'p1' }],
      ['get_post', { p_post_id: 'p1' }],
      ['post_comments', { p_post_id: 'p1', p_parent_id: null, p_after_time: null, p_after_id: null, p_limit: PAGE_SIZE + 1 }],
      ['post_comments', { p_post_id: 'p1', p_parent_id: 'c1', p_after_time: 'T', p_after_id: 'c0', p_limit: PAGE_SIZE + 1 }],
      ['delete_comment', { p_comment_id: 'c1' }],
    ]);
  });

  it('likes with only the post id (the database fills in who), and treats "already liked" as success', async () => {
    const insert = vi.fn(async () => ({ error: { code: '23505', message: 'duplicate key' } }));
    const client = { from: vi.fn(() => ({ insert })) } as unknown as SupabaseClient;
    await expect(createSupabaseSocialApi(client).like('p1')).resolves.toBeUndefined();
    expect(insert).toHaveBeenCalledWith({ post_id: 'p1' });
  });

  it('reports a refused like in plain words', async () => {
    const insert = vi.fn(async () => ({ error: { code: '42501', message: 'row-level security' } }));
    const client = { from: vi.fn(() => ({ insert })) } as unknown as SupabaseClient;
    const err = await createSupabaseSocialApi(client).like('p1').catch((e: unknown) => e);
    expect((err as AccountError).code).toBe('not_allowed');
  });

  it('says a comment is gone when editing changes no row (not yours, or deleted)', async () => {
    const select = vi.fn(async () => ({ data: [], error: null }));
    const eq = vi.fn(() => ({ select }));
    const update = vi.fn(() => ({ eq }));
    const client = { from: vi.fn(() => ({ update })) } as unknown as SupabaseClient;
    const err = await createSupabaseSocialApi(client).editComment('c1', 'x').catch((e: unknown) => e);
    expect(update).toHaveBeenCalledWith({ body: 'x' });
    expect((err as AccountError).code).toBe('comment_not_found');
  });

  it('follows through follow_member, which says whether it became a follow or a request', async () => {
    const rpc = vi.fn(async (_name: string, args: { p_target: string }) => ({
      data: args.p_target === 'private' ? 'requested' : 'following',
      error: null,
    }));
    const api = createSupabaseSocialApi({ rpc } as unknown as SupabaseClient);
    await expect(api.follow('u2')).resolves.toBe('following');
    await expect(api.follow('private')).resolves.toBe('requested');
    expect(rpc).toHaveBeenCalledWith('follow_member', { p_target: 'u2' });
  });

  it('builds public media links and random file names in the member\'s folder', () => {
    const { client } = stub();
    const api = createSupabaseSocialApi(client);
    expect(api.mediaUrl('u1/a.webp')).toBe('https://cdn/u1/a.webp');
    const a = api.newMediaPath('u1', 'webp');
    const b = api.newMediaPath('u1', 'webp');
    expect(a).toMatch(/^u1\/[0-9a-f]{32}\.webp$/);
    expect(a).not.toBe(b);
  });

  it('refuses to upload when signed out', async () => {
    const client = {
      auth: { getSession: async () => ({ data: { session: null } }) },
      storage: { from: vi.fn() },
    } as unknown as SupabaseClient;
    const err = await createSupabaseSocialApi(client, { url: 'https://x.supabase.co', key: 'k' })
      .uploadMedia('u1/a.webp', new Blob(['x']), 'image/webp')
      .catch((e: unknown) => e);
    expect((err as AccountError).code).toBe('not_signed_in');
  });
});

describe('postFromCard', () => {
  it('reads a repost with its original, media and missing fields safely', () => {
    const post = postFromCard({
      ...card(1),
      is_repost: true,
      body: '',
      repost_of_id: 'id-2',
      like_count: '3',
      original: { ...card(2), media: [{ id: 'm1', path: 'u/x.mp4', kind: 'video', mime_type: 'video/mp4', width: 640, height: 360, duration_ms: 5000 }] },
    });
    expect(post.is_repost).toBe(true);
    expect(post.like_count).toBe(3);
    expect(post.original!.media[0]).toEqual({
      id: 'm1',
      path: 'u/x.mp4',
      kind: 'video',
      mime_type: 'video/mp4',
      width: 640,
      height: 360,
      duration_ms: 5000,
      alt_text: null,
    });
  });
});

describe('toPage', () => {
  it('returns no cursor when the page is not full', () => {
    expect(toPage([1, 2], (n) => ({ key: n, id: String(n) }), 3)).toEqual({ items: [1, 2], next: null });
    expect(toPage([1, 2, 3, 4], (n) => ({ key: n, id: String(n) }), 3)).toEqual({ items: [1, 2, 3], next: { key: 3, id: '3' } });
  });
});
