/**
 * In-memory stand-in for the posts/media/likes/comments/follows database
 * functions, sharing one FakeBackend with the fake account api so a test's
 * members, posts and follows all live in the same "server". It mirrors the
 * database rules that the website relies on; the rules themselves are proven
 * against the real migrations in src/test/db.
 */
import { AccountError } from '../lib/account/api';
import { memberSearchText, postMatches, searchWords } from '../lib/social/search';
import {
  PAGE_SIZE,
  toPage,
  type Comment,
  type Cursor,
  type FollowRequest,
  type FollowStatus,
  type MemberSummary,
  type NewPost,
  type Page,
  type Post,
  type SocialApi,
  type UploadOptions,
} from '../lib/social/api';
import type { FakeApi, FakeBackend, FakeComment, FakePost } from './fakeAccountApi';
import { fakeInbox } from './fakeInboxApi';

export interface FakeSocialApi extends SocialApi {
  calls: string[];
  /** Makes every call fail, as if the network were down. */
  failAll: boolean;
  /** Makes the next N uploads fail partway through. */
  failUploads: number;
  /** When set, uploads stop at 50% until the test calls this to let them finish. */
  holdUploads: boolean;
  releaseUploads(): void;
  /** Makes the next createPost fail with this code (after the uploads succeeded). */
  failNextCreate: string | null;
}

/** Newest first; ties broken by the larger id first, like `order by created_at desc, id desc`. */
const desc = (a: { k: string | number; id: string }, b: { k: string | number; id: string }) =>
  a.k < b.k ? 1 : a.k > b.k ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;

function olderThan(cursor: Cursor | null, k: string | number, id: string) {
  if (!cursor) return true;
  return k < cursor.key || (k === cursor.key && id < cursor.id);
}
function newerThan(cursor: Cursor | null, k: string, id: string) {
  if (!cursor) return true;
  return k > String(cursor.key) || (k === cursor.key && id > cursor.id);
}

export function createFakeSocialApi(device: FakeApi): FakeSocialApi {
  const backend: FakeBackend = device.backend;
  // Notifications are written the way the database triggers write them.
  const inbox = fakeInbox(backend);
  const calls: string[] = [];
  let held: (() => void)[] = [];
  const api = {
    calls,
    failAll: false,
    failUploads: 0,
    holdUploads: false,
    failNextCreate: null,
    releaseUploads() {
      const waiting = held;
      held = [];
      for (const release of waiting) release();
    },
  } as unknown as FakeSocialApi;

  const guard = (name: string) => {
    calls.push(name);
    if (api.failAll) throw new AccountError('server_error');
  };
  const me = () => device.sessionUserId();
  const activeMember = () => {
    const id = me();
    const acct = id ? backend.accounts.get(id) : undefined;
    if (!acct || acct.suspended) throw new AccountError('not_allowed');
    return acct;
  };
  /** The profiles row rules: suspended members, blocks (both ways) and guest-only profiles. */
  const visible = (authorId: string) => backend.canSee(me(), authorId);
  const visiblePost = (id: string | null) => {
    const p = id ? backend.posts.find((x) => x.id === id) : undefined;
    return p && !p.deleted && visible(p.author_id) && backend.canSeePosts(me(), p.author_id) ? p : undefined;
  };
  /** A plain repost stands for its original. */
  const resolve = (id: string) => {
    const p = visiblePost(id);
    if (!p) return undefined;
    return p.is_repost ? visiblePost(p.repost_of_id) : p;
  };
  const liveComments = (postId: string) => backend.comments.filter((c) => c.post_id === postId && !c.deleted && visible(c.author_id));

  const author = (id: string) => {
    const a = backend.accounts.get(id)!;
    return { id: a.id, username: a.username, display_name: a.display_name, avatar_path: a.avatar_path };
  };
  const flat = (p: FakePost): Post => ({
    id: p.id,
    body: p.body,
    created_at: p.created_at,
    edited_at: p.edited_at,
    is_repost: p.is_repost,
    repost_of_id: p.repost_of_id,
    like_count: backend.likes.filter((l) => l.post === p.id).length,
    comment_count: liveComments(p.id).length,
    repost_count: backend.posts.filter((r) => r.repost_of_id === p.id && !r.deleted).length,
    liked_by_me: backend.likes.some((l) => l.post === p.id && l.user === me()),
    reposted_by_me: backend.posts.some((r) => r.repost_of_id === p.id && r.is_repost && !r.deleted && r.author_id === me()),
    author: author(p.author_id),
    media: p.media.map((m) => ({ ...m })),
    original: null,
  });
  /** A plain repost embeds the reposted post with its own quoted post (like public.post_card). */
  const toPost = (p: FakePost): Post => {
    const o = visiblePost(p.repost_of_id);
    return { ...flat(p), original: o ? (p.is_repost ? toPost(o) : flat(o)) : null };
  };
  const shown = (p: FakePost) =>
    !p.deleted && visible(p.author_id) && backend.canSeePosts(me(), p.author_id) && (!p.is_repost || !!visiblePost(p.repost_of_id));
  const feed = (cursor: Cursor | null, include: (p: FakePost) => boolean): Page<Post> => {
    const rows = backend.posts
      .filter((p) => shown(p) && include(p) && olderThan(cursor, p.created_at, p.id))
      .sort((a, b) => desc({ k: a.created_at, id: a.id }, { k: b.created_at, id: b.id }))
      .slice(0, PAGE_SIZE + 1)
      .map(toPost);
    return toPage(rows, (p) => ({ key: p.created_at, id: p.id }));
  };
  const toComment = (c: FakeComment): Comment => ({
    id: c.id,
    post_id: c.post_id,
    parent_id: c.parent_id,
    body: c.body,
    created_at: c.created_at,
    edited_at: c.edited_at,
    reply_count: backend.comments.filter((r) => r.parent_id === c.id && !r.deleted && visible(r.author_id)).length,
    like_count: backend.commentLikes.filter((l) => l.comment === c.id).length,
    liked_by_me: backend.commentLikes.some((l) => l.comment === c.id && l.user === me()),
    author: author(c.author_id),
  });
  const summary = (id: string, listedAt: string): MemberSummary => {
    const a = backend.accounts.get(id)!;
    return {
      id: a.id,
      username: a.username,
      display_name: a.display_name,
      bio: a.bio,
      avatar_path: a.avatar_path,
      created_at: a.created_at,
      ...backend.counts(id),
      listed_at: listedAt,
    };
  };
  /** The follows row rule: visible to the two members, or when both show their lists. */
  const followShown = (f: FakeBackend['follows'][number]) => {
    const viewer = me();
    if (viewer === f.follower || viewer === f.followee) return true;
    return (
      !!backend.accounts.get(f.follower)?.show_follow_lists &&
      !!backend.accounts.get(f.followee)?.show_follow_lists &&
      backend.canSeePosts(viewer, f.follower) &&
      backend.canSeePosts(viewer, f.followee)
    );
  };
  const followList = (cursor: Cursor | null, pick: (f: FakeBackend['follows'][number]) => string | null) => {
    const rows = backend.follows
      .filter(followShown)
      .map((f) => ({ id: pick(f), at: f.at }))
      .filter((r): r is { id: string; at: string } => r.id !== null && visible(r.id) && olderThan(cursor, r.at, r.id))
      .sort((a, b) => desc({ k: a.at, id: a.id }, { k: b.at, id: b.id }))
      .slice(0, PAGE_SIZE + 1)
      .map((r) => summary(r.id, r.at));
    return toPage(rows, (m) => ({ key: m.listed_at, id: m.id }));
  };
  const cleanText = (text: string, max: number) => !!text && [...text].length <= max && text === text.trim();

  Object.assign(api, {
    async homeFeed(cursor: Cursor | null) {
      guard('homeFeed');
      const id = me();
      if (!id) throw new AccountError('not_allowed');
      const followed = new Set(backend.follows.filter((f) => f.follower === id).map((f) => f.followee));
      return feed(cursor, (p) => p.author_id === id || followed.has(p.author_id));
    },
    async publicFeed(cursor: Cursor | null) {
      guard('publicFeed');
      return feed(cursor, () => true);
    },
    async profilePosts(authorId: string, cursor: Cursor | null) {
      guard('profilePosts');
      return feed(cursor, (p) => p.author_id === authorId);
    },
    async getPost(postId: string) {
      guard('getPost');
      const p = visiblePost(postId);
      return p ? toPost(p) : null;
    },
    async createPost(post: NewPost) {
      guard('createPost');
      const acct = activeMember();
      if (api.failNextCreate) {
        const code = api.failNextCreate;
        api.failNextCreate = null;
        throw new AccountError(code);
      }
      const media = post.media ?? [];
      if (post.body && !cleanText(post.body, 5000)) throw new AccountError('invalid_post');
      if (!post.body && media.length === 0) throw new AccountError('invalid_post');
      const images = media.filter((m) => m.kind === 'image').length;
      const videos = media.filter((m) => m.kind === 'video').length;
      if (images > 4 || videos > 1 || (images && videos)) throw new AccountError('media_invalid');
      for (const m of media) {
        if (!backend.mediaFiles.has(m.path)) throw new AccountError('media_not_uploaded');
        if (!m.path.startsWith(`${acct.id}/`)) throw new AccountError('media_invalid');
        if (backend.posts.some((p) => p.media.some((x) => x.path === m.path))) throw new AccountError('media_invalid');
      }
      let quote: FakePost | undefined;
      if (post.quoteOf) {
        quote = resolve(post.quoteOf);
        if (!quote) throw new AccountError('post_not_found');
        if (backend.accounts.get(quote.author_id)?.is_private && quote.author_id !== acct.id) throw new AccountError('not_allowed');
      }
      const created = backend.seedPost(acct.id, post.body, undefined, {
        repost_of_id: quote?.id ?? null,
        media: media.map((m) => ({
          id: backend.newId(),
          path: m.path,
          kind: m.kind,
          mime_type: backend.mediaFiles.get(m.path)!,
          width: m.width,
          height: m.height,
          duration_ms: m.kind === 'video' ? (m.duration_ms ?? null) : null,
          alt_text: m.alt_text ?? null,
        })),
      });
      if (quote) inbox.notify(quote.author_id, acct.id, 'quote', { post_id: created.id });
      return { id: created.id };
    },
    async editPost(postId: string, body: string) {
      guard('editPost');
      const acct = activeMember();
      const p = backend.posts.find((x) => x.id === postId && x.author_id === acct.id && !x.deleted && !x.is_repost);
      if (!p) throw new AccountError('post_not_found');
      if (p.body === body) return { edited_at: p.edited_at };
      if ((body && !cleanText(body, 5000)) || (!body && p.media.length === 0)) throw new AccountError('invalid_post');
      p.body = body;
      p.edited_at = backend.stamp();
      return { edited_at: p.edited_at };
    },
    async deletePost(postId: string) {
      guard('deletePost');
      const id = me();
      if (!id) throw new AccountError('not_signed_in');
      const p = backend.posts.find((x) => x.id === postId && x.author_id === id && !x.deleted);
      if (!p) throw new AccountError('post_not_found');
      p.deleted = true;
      for (const m of p.media) backend.mediaFiles.delete(m.path);
    },
    async like(postId: string) {
      guard('like');
      const acct = activeMember();
      const p = visiblePost(postId);
      if (!p || p.is_repost) throw new AccountError('not_allowed');
      if (!backend.likes.some((l) => l.user === acct.id && l.post === postId)) {
        backend.likes.push({ user: acct.id, post: postId });
        inbox.notify(p.author_id, acct.id, 'like', { post_id: postId });
      }
    },
    async likeComment(commentId: string) {
      guard('likeComment');
      const acct = activeMember();
      // Like the comment_likes rules: only a comment you can see (live, visible author, visible post).
      const c = backend.comments.find((x) => x.id === commentId && !x.deleted && visible(x.author_id) && !!visiblePost(x.post_id));
      if (!c) throw new AccountError('not_allowed');
      if (!backend.commentLikes.some((l) => l.user === acct.id && l.comment === commentId)) {
        backend.commentLikes.push({ user: acct.id, comment: commentId });
        inbox.notify(c.author_id, acct.id, 'comment_like', { post_id: c.post_id, comment_id: c.id });
      }
    },
    async unlikeComment(commentId: string) {
      guard('unlikeComment');
      const id = me();
      backend.commentLikes = backend.commentLikes.filter((l) => !(l.user === id && l.comment === commentId));
      inbox.unnotify((n) => n.type === 'comment_like' && n.actor_id === id && n.comment_id === commentId);
    },
    async unlike(postId: string) {
      guard('unlike');
      const id = me();
      backend.likes = backend.likes.filter((l) => !(l.user === id && l.post === postId));
      inbox.unnotify((n) => n.type === 'like' && n.actor_id === id && n.post_id === postId);
    },
    async repost(postId: string) {
      guard('repost');
      const acct = activeMember();
      const target = resolve(postId);
      if (!target) throw new AccountError('post_not_found');
      if (backend.accounts.get(target.author_id)?.is_private && target.author_id !== acct.id) throw new AccountError('not_allowed');
      const existing = backend.posts.find((r) => r.author_id === acct.id && r.repost_of_id === target.id && r.is_repost && !r.deleted);
      if (existing) return { id: existing.id };
      const created = backend.seedPost(acct.id, '', undefined, { repost_of_id: target.id, is_repost: true });
      inbox.notify(target.author_id, acct.id, 'repost', { post_id: target.id });
      return { id: created.id };
    },
    async undoRepost(postId: string) {
      guard('undoRepost');
      const id = me();
      const p = backend.posts.find((x) => x.id === postId);
      const target = p?.is_repost ? p.repost_of_id : postId;
      for (const r of backend.posts) if (r.author_id === id && r.is_repost && r.repost_of_id === target) r.deleted = true;
      inbox.unnotify((n) => n.type === 'repost' && n.actor_id === id && n.post_id === target);
    },
    async comments(postId: string, parentId: string | null, cursor: Cursor | null) {
      guard('comments');
      if (!visiblePost(postId)) return { items: [], next: null };
      const rows = liveComments(postId)
        .filter((c) => c.parent_id === parentId && newerThan(cursor, c.created_at, c.id))
        .sort((a, b) => -desc({ k: a.created_at, id: a.id }, { k: b.created_at, id: b.id }))
        .slice(0, PAGE_SIZE + 1)
        .map(toComment);
      return toPage(rows, (c) => ({ key: c.created_at, id: c.id }));
    },
    async addComment(postId: string, body: string, parentId: string | null) {
      guard('addComment');
      const acct = activeMember();
      const p = visiblePost(postId);
      if (!p || p.is_repost) throw new AccountError('not_allowed');
      if (!cleanText(body, 2000)) throw new AccountError('invalid_comment');
      if (parentId) {
        const parent = backend.comments.find((c) => c.id === parentId);
        if (!parent || parent.deleted || parent.post_id !== postId || parent.parent_id) throw new AccountError('comment_not_found');
      }
      const created = backend.seedComment(postId, acct.id, body, parentId);
      if (!parentId) {
        inbox.notify(p.author_id, acct.id, 'comment', { post_id: postId, comment_id: created.id });
      } else {
        const parentAuthor = backend.comments.find((c) => c.id === parentId)!.author_id;
        inbox.notify(parentAuthor, acct.id, 'reply', { post_id: postId, comment_id: created.id });
        if (p.author_id !== parentAuthor) inbox.notify(p.author_id, acct.id, 'comment', { post_id: postId, comment_id: created.id });
      }
      return toComment(created);
    },
    async editComment(commentId: string, body: string) {
      guard('editComment');
      const acct = activeMember();
      const c = backend.comments.find((x) => x.id === commentId && x.author_id === acct.id && !x.deleted);
      if (!c) throw new AccountError('comment_not_found');
      if (!cleanText(body, 2000)) throw new AccountError('invalid_comment');
      if (c.body !== body) {
        c.body = body;
        c.edited_at = backend.stamp();
      }
      return { edited_at: c.edited_at };
    },
    async deleteComment(commentId: string) {
      guard('deleteComment');
      const id = me();
      const c = backend.comments.find((x) => x.id === commentId && x.author_id === id && !x.deleted);
      if (!c) throw new AccountError('comment_not_found');
      c.deleted = true;
      for (const r of backend.comments) if (r.parent_id === commentId) r.deleted = true;
    },
    newMediaPath(userId: string, ext: string) {
      return `${userId}/${backend.newId().slice(-8)}.${ext}`;
    },
    async uploadMedia(path: string, _file: Blob, contentType: string, opts: UploadOptions = {}) {
      guard('uploadMedia');
      const acct = activeMember();
      if (!path.startsWith(`${acct.id}/`)) throw new AccountError('upload_failed');
      if (opts.signal?.aborted) throw new AccountError('cancelled', 'Upload cancelled.');
      opts.onProgress?.(0.5);
      if (api.failUploads > 0) {
        api.failUploads--;
        throw new AccountError('upload_failed', 'The connection was lost during the upload.');
      }
      if (api.holdUploads) {
        await new Promise<void>((resolve, reject) => {
          held.push(resolve);
          opts.signal?.addEventListener('abort', () => reject(new AccountError('cancelled', 'Upload cancelled.')));
        });
      }
      backend.mediaFiles.set(path, contentType);
      opts.onProgress?.(1);
    },
    async removeMedia(paths: string[]) {
      calls.push('removeMedia');
      const id = me();
      for (const p of paths) if (p.startsWith(`${id}/`)) backend.mediaFiles.delete(p);
    },
    mediaUrl(path: string) {
      return `https://storage.test/post-media/${path}`;
    },
    async isFollowing(followerId: string, followeeId: string) {
      guard('isFollowing');
      return backend.follows.some((f) => f.follower === followerId && f.followee === followeeId);
    },
    async followStatus(followerId: string, followeeId: string): Promise<FollowStatus> {
      guard('followStatus');
      if (backend.follows.some((f) => f.follower === followerId && f.followee === followeeId)) return 'following';
      return backend.followRequests.some((r) => r.requester === followerId && r.target === followeeId) ? 'requested' : 'none';
    },
    async follow(followeeId: string): Promise<'following' | 'requested'> {
      guard('follow');
      const acct = activeMember();
      if (acct.id === followeeId || !visible(followeeId)) throw new AccountError('not_allowed');
      if (backend.follows.some((f) => f.follower === acct.id && f.followee === followeeId)) return 'following';
      if (!backend.accounts.get(followeeId)?.is_private) {
        backend.seedFollow(acct.id, followeeId);
        inbox.notify(followeeId, acct.id, 'follow');
        return 'following';
      }
      if (!backend.followRequests.some((r) => r.requester === acct.id && r.target === followeeId)) {
        backend.followRequests.push({ requester: acct.id, target: followeeId, at: backend.stamp() });
        inbox.notify(followeeId, acct.id, 'follow_request');
      }
      return 'requested';
    },
    async cancelFollowRequest(followeeId: string) {
      guard('cancelFollowRequest');
      const id = me();
      backend.followRequests = backend.followRequests.filter((r) => !(r.requester === id && r.target === followeeId));
      inbox.unnotify((n) => n.type === 'follow_request' && n.actor_id === id && n.recipient_id === followeeId);
    },
    async followRequests(cursor: Cursor | null): Promise<Page<FollowRequest>> {
      guard('followRequests');
      const id = me();
      const rows = backend.followRequests
        .filter((r) => r.target === id && visible(r.requester) && olderThan(cursor, r.at, r.requester))
        .sort((a, b) => desc({ k: a.at, id: a.requester }, { k: b.at, id: b.requester }))
        .slice(0, PAGE_SIZE + 1);
      const page = toPage(rows, (r) => ({ key: r.at, id: r.requester }));
      return {
        items: page.items.map((r) => {
          const a = backend.accounts.get(r.requester)!;
          return { requester: { id: a.id, username: a.username, display_name: a.display_name, avatar_path: a.avatar_path }, created_at: r.at };
        }),
        next: page.next,
      };
    },
    async answerFollowRequest(requesterId: string, accept: boolean) {
      guard('answerFollowRequest');
      const id = me();
      if (!backend.followRequests.some((r) => r.requester === requesterId && r.target === id)) throw new AccountError('not_allowed');
      if (accept) inbox.acceptFollowRequest(requesterId, id!);
      else {
        backend.followRequests = backend.followRequests.filter((r) => !(r.requester === requesterId && r.target === id));
        inbox.unnotify((n) => n.type === 'follow_request' && n.actor_id === requesterId && n.recipient_id === id);
      }
    },
    async unfollow(followerId: string, followeeId: string) {
      guard('unfollow');
      const acct = activeMember();
      if (acct.id !== followerId) return; // the database silently deletes nothing
      backend.follows = backend.follows.filter((f) => !(f.follower === followerId && f.followee === followeeId));
      inbox.unnotify((n) => n.type === 'follow' && n.actor_id === followerId && n.recipient_id === followeeId);
    },
    async followers(userId: string, cursor: Cursor | null) {
      guard('followers');
      return followList(cursor, (f) => (f.followee === userId ? f.follower : null));
    },
    async following(userId: string, cursor: Cursor | null) {
      guard('following');
      return followList(cursor, (f) => (f.follower === userId ? f.followee : null));
    },
    async newestMembers(cursor: Cursor | null) {
      guard('newestMembers');
      const rows = [...backend.accounts.values()]
        .filter((a) => visible(a.id) && olderThan(cursor, a.created_at, a.id))
        .sort((a, b) => desc({ k: a.created_at, id: a.id }, { k: b.created_at, id: b.id }))
        .slice(0, PAGE_SIZE + 1)
        .map((a) => summary(a.id, a.created_at));
      return toPage(rows, (m) => ({ key: m.listed_at, id: m.id }));
    },
    async popularMembers(cursor: Cursor | null) {
      guard('popularMembers');
      const rows = [...backend.accounts.values()]
        .filter((a) => visible(a.id))
        .map((a) => summary(a.id, a.created_at))
        .filter((m) => m.follower_count > 0 && olderThan(cursor, m.follower_count, m.id))
        .sort((a, b) => desc({ k: a.follower_count, id: a.id }, { k: b.follower_count, id: b.id }))
        .slice(0, PAGE_SIZE + 1);
      return toPage(rows, (m) => ({ key: m.follower_count, id: m.id }));
    },
    async searchMembers(query: string) {
      guard('searchMembers');
      const q = memberSearchText(query);
      if (!q) return [];
      const rank = (a: { username: string; display_name: string | null }) => {
        const name = (a.display_name ?? '').toLowerCase();
        return a.username === q ? 0 : a.username.startsWith(q) ? 1 : name.startsWith(q) ? 2 : 3;
      };
      const viewer = me();
      const followed = (id: string) => backend.follows.some((f) => f.follower === viewer && f.followee === id);
      return [...backend.accounts.values()]
        .filter((a) => visible(a.id) && (a.username.includes(q) || (a.display_name ?? '').toLowerCase().includes(q)))
        .map((a) => ({
          rank: rank(a),
          m: { ...summary(a.id, a.created_at), is_private: a.is_private, followed_by_me: followed(a.id) },
        }))
        .sort(
          (a, b) =>
            Number(b.m.followed_by_me) - Number(a.m.followed_by_me) ||
            a.rank - b.rank ||
            b.m.follower_count - a.m.follower_count ||
            a.m.username.localeCompare(b.m.username),
        )
        .slice(0, 50)
        .map((r) => r.m);
    },
    async searchPosts(query: string, cursor: Cursor | null) {
      guard('searchPosts');
      const words = searchWords(query);
      return feed(cursor, (p) => postMatches(p.body, words));
    },
  } satisfies SocialApi);

  return api;
}
