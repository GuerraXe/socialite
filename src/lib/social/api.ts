/**
 * Posts, media, likes, comments, reposts, follows, feeds and people lists,
 * behind one interface. The real implementation calls the database functions
 * from supabase/migrations/ (20261207120000_social.sql and
 * 20261208120000_media_interactions.sql); tests use an in-memory fake.
 *
 * Every list is in time order and paged with a cursor. Nothing is ranked or recommended.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { AccountError } from '../account/api';
import { mediaPath, uploadWithProgress, UploadError } from '../media/upload';

export const PAGE_SIZE = 20;
export const MEDIA_BUCKET = 'post-media';

export interface PostAuthor {
  id: string;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
}

/** One photo or video in a post. */
export interface PostMedia {
  id: string;
  path: string;
  kind: 'image' | 'video';
  mime_type: string;
  width: number;
  height: number;
  duration_ms: number | null;
  alt_text: string | null;
}

/** A post with everything a card needs. */
export interface Post {
  id: string;
  /** May be '' for a photo-only post or a plain repost. */
  body: string;
  created_at: string;
  edited_at: string | null;
  /** A plain repost: no words of its own, it stands for `original`. */
  is_repost: boolean;
  /** The reposted or quoted post's id (null for an ordinary post). */
  repost_of_id: string | null;
  like_count: number;
  comment_count: number;
  repost_count: number;
  liked_by_me: boolean;
  reposted_by_me: boolean;
  author: PostAuthor;
  media: PostMedia[];
  /** The reposted or quoted post, or null when there is none or it has been deleted. */
  original: Post | null;
}

export interface Comment {
  id: string;
  post_id: string;
  /** null for a comment on the post; otherwise the comment this replies to. */
  parent_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  reply_count: number;
  /** Hearts on this comment, and whether you gave one. */
  like_count: number;
  liked_by_me: boolean;
  author: PostAuthor;
}

/** A row in a list of people (followers, following, newest, popular). */
export interface MemberSummary {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_path: string | null;
  created_at: string;
  post_count: number;
  follower_count: number;
  following_count: number;
  /** When they followed / were followed / joined: what the list is sorted by. */
  listed_at: string;
  /** Search results only: a private account, and whether you follow them. */
  is_private?: boolean;
  followed_by_me?: boolean;
}

/** Where you stand with another member. */
export type FollowStatus = 'none' | 'requested' | 'following';

/** Someone asking to follow your private account. */
export interface FollowRequest {
  requester: { id: string; username: string | null; display_name: string | null; avatar_path: string | null };
  created_at: string;
}

/**
 * Where the next page starts: the sort key and id of the last row shown.
 * `key` is a timestamp string (kept exactly as the database sent it, so no
 * precision is lost) or, for popular accounts, a follower count.
 */
export interface Cursor {
  key: string | number;
  id: string;
}

export interface Page<T> {
  items: T[];
  /** null when there is nothing more. */
  next: Cursor | null;
}

/** A photo or video already uploaded with uploadMedia, to attach to a new post. */
export interface NewMedia {
  path: string;
  kind: 'image' | 'video';
  width: number;
  height: number;
  duration_ms?: number;
  alt_text?: string | null;
}

export interface NewPost {
  /** Already cleaned (cleanPostBody), or '' when the post has media. */
  body: string;
  media?: NewMedia[];
  /** Quote this post (with your own words or media). */
  quoteOf?: string | null;
}

export interface UploadOptions {
  /** 0–1. */
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export interface SocialApi {
  homeFeed(cursor: Cursor | null): Promise<Page<Post>>;
  publicFeed(cursor: Cursor | null): Promise<Page<Post>>;
  profilePosts(authorId: string, cursor: Cursor | null): Promise<Page<Post>>;
  /** One post for its own page, or null if it doesn't exist or was deleted. */
  getPost(postId: string): Promise<Post | null>;
  /** Publishes a post as the signed-in member. */
  createPost(post: NewPost): Promise<{ id: string }>;
  /** Changes the words of your own post. Returns the new "edited" time. */
  editPost(postId: string, body: string): Promise<{ edited_at: string | null }>;
  /** Deletes your own post and removes its photos/video from storage. */
  deletePost(postId: string): Promise<void>;

  like(postId: string): Promise<void>;
  unlike(postId: string): Promise<void>;
  repost(postId: string): Promise<{ id: string }>;
  undoRepost(postId: string): Promise<void>;

  /** Comments on a post (parentId null) or replies to a comment, oldest first. */
  comments(postId: string, parentId: string | null, cursor: Cursor | null): Promise<Page<Comment>>;
  addComment(postId: string, body: string, parentId: string | null): Promise<Comment>;
  /** Hearts a comment (yours or anyone's). Hearting twice is fine. */
  likeComment(commentId: string): Promise<void>;
  unlikeComment(commentId: string): Promise<void>;
  editComment(commentId: string, body: string): Promise<{ edited_at: string | null }>;
  /** Deletes your own comment and the replies under it. */
  deleteComment(commentId: string): Promise<void>;

  /** A new random file name inside the member's own post-media folder. */
  newMediaPath(userId: string, ext: string): string;
  uploadMedia(path: string, file: Blob, contentType: string, opts?: UploadOptions): Promise<void>;
  /** Best effort: removes uploaded files that ended up unused. */
  removeMedia(paths: string[]): Promise<void>;
  mediaUrl(path: string): string;

  isFollowing(followerId: string, followeeId: string): Promise<boolean>;
  /** Following, asked to follow (private account), or neither. */
  followStatus(followerId: string, followeeId: string): Promise<FollowStatus>;
  /** Follows a public account straight away; sends a request to a private one. */
  follow(followeeId: string): Promise<'following' | 'requested'>;
  unfollow(followerId: string, followeeId: string): Promise<void>;
  cancelFollowRequest(followeeId: string): Promise<void>;
  /** Requests waiting for your answer, newest first. */
  followRequests(cursor: Cursor | null): Promise<Page<FollowRequest>>;
  answerFollowRequest(requesterId: string, accept: boolean): Promise<void>;
  followers(userId: string, cursor: Cursor | null): Promise<Page<MemberSummary>>;
  following(userId: string, cursor: Cursor | null): Promise<Page<MemberSummary>>;
  newestMembers(cursor: Cursor | null): Promise<Page<MemberSummary>>;
  popularMembers(cursor: Cursor | null): Promise<Page<MemberSummary>>;
  /** People whose username or display name contains the text (at most 50, best matches first). */
  searchMembers(query: string): Promise<MemberSummary[]>;
  /** Posts containing every word, newest first. */
  searchPosts(query: string, cursor: Cursor | null): Promise<Page<Post>>;
}

type Json = Record<string, unknown>;

const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

function authorFrom(j: Json): PostAuthor {
  return {
    id: String(j.id),
    username: String(j.username),
    display_name: strOrNull(j.display_name),
    avatar_path: strOrNull(j.avatar_path),
  };
}

/** Turns the JSON card from public.post_card() into a Post. */
export function postFromCard(card: Json): Post {
  return {
    id: String(card.id),
    body: String(card.body ?? ''),
    created_at: String(card.created_at),
    edited_at: strOrNull(card.edited_at),
    is_repost: card.is_repost === true,
    repost_of_id: strOrNull(card.repost_of_id),
    like_count: num(card.like_count),
    comment_count: num(card.comment_count),
    repost_count: num(card.repost_count),
    liked_by_me: card.liked_by_me === true,
    reposted_by_me: card.reposted_by_me === true,
    author: authorFrom((card.author ?? {}) as Json),
    media: ((card.media ?? []) as Json[]).map((m) => ({
      id: String(m.id),
      path: String(m.path),
      kind: m.kind === 'video' ? 'video' : 'image',
      mime_type: String(m.mime_type),
      width: num(m.width),
      height: num(m.height),
      duration_ms: m.duration_ms === null || m.duration_ms === undefined ? null : num(m.duration_ms),
      alt_text: strOrNull(m.alt_text),
    })),
    original: card.original ? postFromCard(card.original as Json) : null,
  };
}

interface FeedRow {
  id: string;
  created_at: string;
  card: Json;
}

interface CommentRow {
  id: string;
  post_id: string;
  parent_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
  reply_count: number;
  author_id: string;
  author_username: string;
  author_display_name: string | null;
  author_avatar_path: string | null;
  like_count?: number;
  liked_by_me?: boolean;
}

export function commentFromRow(r: CommentRow): Comment {
  return {
    id: r.id,
    post_id: r.post_id,
    parent_id: r.parent_id,
    body: r.body,
    created_at: r.created_at,
    edited_at: r.edited_at,
    reply_count: num(r.reply_count),
    like_count: num(r.like_count ?? 0),
    liked_by_me: !!r.liked_by_me,
    author: { id: r.author_id, username: r.author_username, display_name: r.author_display_name, avatar_path: r.author_avatar_path },
  };
}

/**
 * Asks for one more row than a page holds: if it comes back, there is
 * another page, and the cursor points at the last row actually shown.
 */
export function toPage<T>(rows: T[], cursorOf: (row: T) => Cursor, size = PAGE_SIZE): Page<T> {
  const items = rows.slice(0, size);
  const last = items[items.length - 1];
  return { items, next: rows.length > size && last ? cursorOf(last) : null };
}

type DbError = { code?: string; message: string; details?: string | null } | null;

const CODES = [
  'rate_limited',
  'duplicate_content',
  'too_many_links',
  'post_not_found',
  'comment_not_found',
  'media_invalid',
  'media_not_uploaded',
  'invalid_post',
  'not_signed_in',
  'not_allowed',
] as const;

/** Turns a Postgres/PostgREST error into a plain-words AccountError. */
export function socialFailure(error: NonNullable<DbError>): AccountError {
  const msg = error.message ?? '';
  for (const code of CODES) if (msg.includes(code)) return new AccountError(code);
  if (error.code === '23514') return new AccountError(msg.includes('comments_') ? 'invalid_comment' : 'invalid_post');
  // 42501: permission denied, or a row-level security check failed (no profile, suspended, post gone...).
  if (error.code === '42501') return new AccountError('not_allowed');
  return new AccountError('server_error');
}

const postCursor = (p: { created_at: string; id: string }): Cursor => ({ key: p.created_at, id: p.id });
const listedCursor = (m: MemberSummary): Cursor => ({ key: m.listed_at, id: m.id });
const popularCursor = (m: MemberSummary): Cursor => ({ key: m.follower_count, id: m.id });

export interface StorageConfig {
  /** The Supabase project URL and publishable key, for uploads with progress. */
  url: string;
  key: string;
}

export function createSupabaseSocialApi(client: SupabaseClient, storage?: StorageConfig): SocialApi {
  const timeArgs = (cursor: Cursor | null) => ({
    p_before_time: cursor ? String(cursor.key) : null,
    p_before_id: cursor?.id ?? null,
    p_limit: PAGE_SIZE + 1,
  });
  const media = () => client.storage.from(MEDIA_BUCKET);

  async function posts(fn: string, args: Record<string, unknown>): Promise<Page<Post>> {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw socialFailure(error);
    const rows = (data ?? []) as FeedRow[];
    // Paging uses the row's own created_at text, which keeps every digit the database sent.
    const page = toPage(rows, postCursor);
    return { items: page.items.map((r) => postFromCard(r.card)), next: page.next };
  }

  async function members(fn: string, args: Record<string, unknown>, cursorOf = listedCursor): Promise<Page<MemberSummary>> {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw socialFailure(error);
    return toPage((data ?? []) as MemberSummary[], cursorOf);
  }

  async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw socialFailure(error);
    return data as T;
  }

  const api: SocialApi = {
    homeFeed: (cursor) => posts('home_feed', timeArgs(cursor)),
    publicFeed: (cursor) => posts('public_feed', timeArgs(cursor)),
    profilePosts: (authorId, cursor) => posts('profile_posts', { p_author_id: authorId, ...timeArgs(cursor) }),

    async getPost(postId) {
      const card = await rpc<Json | null>('get_post', { p_post_id: postId });
      return card ? postFromCard(card) : null;
    },

    async createPost(post) {
      // The author, id and time are filled in by the database from the login token.
      const id = await rpc<string>('create_post', {
        p_body: post.body,
        p_media: post.media ?? [],
        p_quote_of: post.quoteOf ?? null,
      });
      return { id };
    },

    async editPost(postId, body) {
      const edited = await rpc<string | null>('edit_post', { p_post_id: postId, p_body: body });
      return { edited_at: edited };
    },

    async deletePost(postId) {
      const paths = await rpc<string[] | null>('delete_post', { p_post_id: postId });
      if (paths?.length) await api.removeMedia(paths);
    },

    async like(postId) {
      const { error } = await client.from('likes').insert({ post_id: postId });
      // 23505: already liked (another tab, a double click). That's the wanted outcome.
      if (error && error.code !== '23505') throw socialFailure(error);
    },

    async unlike(postId) {
      // The rules only let you delete your own like, so this can't touch anyone else's.
      const { error } = await client.from('likes').delete().eq('post_id', postId);
      if (error) throw socialFailure(error);
    },

    async repost(postId) {
      return { id: await rpc<string>('repost', { p_post_id: postId }) };
    },

    async undoRepost(postId) {
      await rpc('undo_repost', { p_post_id: postId });
    },

    async comments(postId, parentId, cursor) {
      const rows = await rpc<CommentRow[] | null>('post_comments', {
        p_post_id: postId,
        p_parent_id: parentId,
        p_after_time: cursor ? String(cursor.key) : null,
        p_after_id: cursor?.id ?? null,
        p_limit: PAGE_SIZE + 1,
      });
      const page = toPage(rows ?? [], postCursor);
      return { items: page.items.map(commentFromRow), next: page.next };
    },

    async addComment(postId, body, parentId) {
      const { data, error } = await client
        .from('comments')
        .insert({ post_id: postId, body, parent_id: parentId })
        .select('id, post_id, parent_id, body, created_at, edited_at, reply_count, like_count, author:profiles!comments_author_id_fkey(id, username, display_name, avatar_path)')
        .single();
      if (error) throw socialFailure(error);
      const row = data as unknown as Omit<Comment, 'author' | 'liked_by_me'> & { author: Json };
      return { ...row, reply_count: num(row.reply_count), like_count: num(row.like_count), liked_by_me: false, author: authorFrom(row.author) };
    },

    async likeComment(commentId) {
      const { error } = await client.from('comment_likes').insert({ comment_id: commentId });
      // 23505: already hearted (another tab, a double click). That's the wanted outcome.
      if (error && error.code !== '23505') throw socialFailure(error);
    },

    async unlikeComment(commentId) {
      // The rules only let you delete your own heart.
      const { error } = await client.from('comment_likes').delete().eq('comment_id', commentId);
      if (error) throw socialFailure(error);
    },

    async editComment(commentId, body) {
      const { data, error } = await client.from('comments').update({ body }).eq('id', commentId).select('edited_at');
      if (error) throw socialFailure(error);
      // No row back: not yours, deleted, or you're suspended.
      if (!data?.length) throw new AccountError('comment_not_found');
      return { edited_at: (data[0] as { edited_at: string | null }).edited_at };
    },

    async deleteComment(commentId) {
      await rpc('delete_comment', { p_comment_id: commentId });
    },

    newMediaPath: (userId, ext) => mediaPath(userId, ext),

    async uploadMedia(path, file, contentType, opts = {}) {
      const { data } = await client.auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new AccountError('not_signed_in');
      if (!storage) {
        // No project details for the progress-reporting upload: fall back to supabase-js.
        const { error } = await media().upload(path, file, { contentType, cacheControl: '31536000', upsert: false });
        if (error) throw new AccountError('upload_failed');
        opts.onProgress?.(1);
        return;
      }
      try {
        await uploadWithProgress({
          supabaseUrl: storage.url,
          publishableKey: storage.key,
          accessToken: token,
          bucket: MEDIA_BUCKET,
          path,
          body: file,
          contentType,
          onProgress: opts.onProgress,
          signal: opts.signal,
        });
      } catch (err) {
        if (err instanceof UploadError) throw new AccountError(err.reason === 'cancelled' ? 'cancelled' : 'upload_failed', err.message);
        throw err;
      }
    },

    async removeMedia(paths) {
      if (!paths.length) return;
      // Best effort: an orphaned file costs a little storage but harms nobody.
      await media()
        .remove(paths)
        .catch(() => undefined);
    },

    mediaUrl: (path) => media().getPublicUrl(path).data.publicUrl,

    async isFollowing(followerId, followeeId) {
      const { data, error } = await client
        .from('follows')
        .select('followee_id')
        .eq('follower_id', followerId)
        .eq('followee_id', followeeId)
        .maybeSingle();
      if (error) throw socialFailure(error);
      return data !== null;
    },

    async followStatus(followerId, followeeId) {
      if (await api.isFollowing(followerId, followeeId)) return 'following';
      const { data, error } = await client
        .from('follow_requests')
        .select('target_id')
        .eq('requester_id', followerId)
        .eq('target_id', followeeId)
        .maybeSingle();
      if (error) throw socialFailure(error);
      return data ? 'requested' : 'none';
    },

    async follow(followeeId) {
      return (await rpc<string>('follow_member', { p_target: followeeId })) === 'requested' ? 'requested' : 'following';
    },

    async cancelFollowRequest(followeeId) {
      await rpc('cancel_follow_request', { p_target: followeeId });
    },

    async followRequests(cursor) {
      const rows = await rpc<{ requester: FollowRequest['requester']; requester_id: string; created_at: string }[]>(
        'my_follow_requests',
        timeArgs(cursor),
      );
      const page = toPage(rows ?? [], (r) => ({ key: r.created_at, id: r.requester_id }));
      return { items: page.items.map((r) => ({ requester: r.requester, created_at: r.created_at })), next: page.next };
    },

    async answerFollowRequest(requesterId, accept) {
      await rpc('answer_follow_request', { p_requester: requesterId, p_accept: accept });
    },

    async unfollow(followerId, followeeId) {
      const { error } = await client.from('follows').delete().eq('follower_id', followerId).eq('followee_id', followeeId);
      if (error) throw socialFailure(error);
    },

    followers: (userId, cursor) => members('followers_of', { p_user_id: userId, ...timeArgs(cursor) }),
    following: (userId, cursor) => members('following_of', { p_user_id: userId, ...timeArgs(cursor) }),
    newestMembers: (cursor) => members('newest_members', timeArgs(cursor)),
    popularMembers: (cursor) =>
      members(
        'popular_members',
        { p_before_count: cursor ? Number(cursor.key) : null, p_before_id: cursor?.id ?? null, p_limit: PAGE_SIZE + 1 },
        popularCursor,
      ),
    async searchMembers(query) {
      const { data, error } = await client.rpc('search_members', { p_query: query, p_limit: 50 });
      if (error) throw socialFailure(error);
      return (data ?? []) as MemberSummary[];
    },
    searchPosts: (query, cursor) => posts('search_posts', { p_query: query, ...timeArgs(cursor) }),
  };
  return api;
}
