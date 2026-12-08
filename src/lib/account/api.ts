/**
 * Every account operation the website performs, behind one interface.
 * The real implementation talks to Supabase; tests use an in-memory fake.
 *
 * The browser only ever holds the PUBLISHABLE key. Anything privileged
 * (creating a profile, deleting an account) goes through an Edge Function,
 * and the database's own rules decide what each signed-in user may change.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { errorText, normalizeUsername, type UsernameStatus } from '../../../supabase/functions/_shared/rules.ts';
import { avatarPath, type PreparedAvatar, type PreparedImage } from '../identity/avatar';
import { createSignInProof } from '../identity/signin';

/** Who may start a new chat with a member, or add them to a group. */
export type MessagePolicy = 'everyone' | 'following' | 'nobody';
export type StaffRole = 'moderator' | 'admin';

/** The signed-in user's own account (from public.my_account()). */
export interface Account {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_path: string | null;
  header_path: string | null;
  created_at: string;
  username_changed_at: string | null;
  next_username_change_at: string | null;
  recovery_confirmed_at: string | null;
  /** Suspended or banned: can read, appeal and delete the account, but not post or interact. */
  suspended: boolean;
  /** When a suspension ends (null for a ban, or when not suspended). */
  suspension_ends_at: string | null;
  suspension_reason: string | null;
  banned: boolean;
  /** Privacy settings (private: only the member sees them). */
  visible_to_guests: boolean;
  show_follow_lists: boolean;
  message_policy: MessagePolicy;
  /** Private account: only approved followers see posts and follow lists. */
  is_private: boolean;
  /** Others see when you've read their messages ("Seen"), and you see theirs. */
  read_receipts: boolean;
  /** Moderator or admin; null for everyone else. Only decides what the site shows: the database checks again. */
  staff_role: StaffRole | null;
}

/** What anyone may see about a member. */
export interface PublicProfile {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  avatar_path: string | null;
  header_path: string | null;
  created_at: string;
  post_count: number;
  follower_count: number;
  following_count: number;
  /** false: their follower and following lists are private (the counts stay public). */
  show_follow_lists: boolean;
  /** Private account: posts and follow lists are for approved followers only. */
  is_private: boolean;
}

export const PUBLIC_PROFILE_COLUMNS =
  'id, username, display_name, bio, avatar_path, header_path, created_at, post_count, follower_count, following_count, show_follow_lists, is_private';

/** An error with a code from rules.ts ERROR_TEXT, shown to people as plain words. */
export class AccountError extends Error {
  constructor(
    readonly code: string,
    message?: string,
    readonly details?: string,
  ) {
    super(message ?? errorText(code));
    this.name = 'AccountError';
  }
}

export interface NewProfile {
  username: string;
  displayName: string | null;
  bio: string | null;
  turnstileToken: string | null;
}

export interface ProfilePatch {
  display_name?: string | null;
  bio?: string | null;
}

export interface AccountApi {
  /** The signed-in user id saved on this device, or null. */
  currentUserId(): Promise<string | null>;
  /** Calls back whenever the signed-in user changes (sign in, sign out, other tabs). */
  onUserChange(callback: (userId: string | null) => void): () => void;
  usernameStatus(username: string): Promise<UsernameStatus>;
  /** Signs in with a recovery key. Creates the auth user if the key is new. */
  signInWithPhrase(phrase: string): Promise<{ userId: string; createdAt: string | null }>;
  createProfile(input: NewProfile): Promise<Account>;
  myAccount(): Promise<Account | null>;
  updateProfile(userId: string, patch: ProfilePatch): Promise<void>;
  /** Uploads a new picture (or removes it when `picture` is null) and deletes the old file. */
  setAvatar(userId: string, oldPath: string | null, picture: PreparedAvatar | null): Promise<string | null>;
  changeUsername(username: string): Promise<Account>;
  confirmRecoverySaved(): Promise<Account>;
  publicProfile(username: string): Promise<PublicProfile | null>;
  avatarUrl(path: string): string;
  /** Uploads a new header image (or removes it when `picture` is null) and deletes the old file. */
  setHeader(userId: string, oldPath: string | null, picture: PreparedImage | null): Promise<string | null>;
  headerUrl(path: string): string;
  /** Deletes the signed-in account (server side) and signs this device out. */
  deleteAccount(confirmUsername: string | null): Promise<void>;
  /** Signs out on this device only. */
  signOut(): Promise<void>;
}

type RpcError = { message: string; details?: string | null } | null;

function rpcFailure(error: NonNullable<RpcError>): AccountError {
  return new AccountError(error.message in KNOWN_CODES ? error.message : 'server_error', undefined, error.details ?? undefined);
}
const KNOWN_CODES: Record<string, true> = Object.fromEntries(
  [
    'username_invalid',
    'username_reserved',
    'username_taken',
    'username_too_similar',
    'username_held',
    'username_rate_limited',
    'already_has_profile',
    'invalid_profile',
    'not_signed_in',
    'no_profile',
    'suspended',
  ].map((c) => [c, true]),
);

/** Reads the { error } body of a failed Edge Function call. */
async function functionFailure(error: unknown): Promise<AccountError> {
  const context = (error as { context?: unknown })?.context;
  if (context instanceof Response) {
    try {
      const body = (await context.clone().json()) as { error?: string };
      if (body?.error) return new AccountError(body.error);
    } catch {
      // fall through
    }
  }
  return new AccountError('server_error');
}

export function createSupabaseAccountApi(client: SupabaseClient): AccountApi {
  const avatars = () => client.storage.from('avatars');

  /** Uploads into bucket/<userId>/, points the profile column at it, then removes the old file. */
  async function replaceImage(
    bucket: 'avatars' | 'headers',
    column: 'avatar_path' | 'header_path',
    userId: string,
    oldPath: string | null,
    picture: PreparedImage | null,
  ): Promise<string | null> {
    const store = client.storage.from(bucket);
    const label = bucket === 'avatars' ? 'picture' : 'header image';
    let newPath: string | null = null;
    if (picture) {
      newPath = avatarPath(userId, picture.ext);
      const { error } = await store.upload(newPath, picture.blob, {
        contentType: picture.ext === 'webp' ? 'image/webp' : 'image/jpeg',
        cacheControl: '31536000',
        upsert: false,
      });
      if (error) throw new AccountError('upload_failed', `The ${label} could not be uploaded: ${error.message}`);
    }
    const { data, error } = await client.from('profiles').update({ [column]: newPath }).eq('id', userId).select('id');
    if (error || !data?.length) {
      if (newPath) await store.remove([newPath]);
      throw new AccountError('server_error', `The ${label} could not be saved to your profile.`);
    }
    if (oldPath) await store.remove([oldPath]); // best effort: an orphaned old file is harmless
    return newPath;
  }

  return {
    async currentUserId() {
      const { data } = await client.auth.getSession();
      return data.session?.user.id ?? null;
    },

    onUserChange(callback) {
      const { data } = client.auth.onAuthStateChange((_event, session) => callback(session?.user.id ?? null));
      return () => data.subscription.unsubscribe();
    },

    async usernameStatus(username) {
      const { data, error } = await client.rpc('username_status', { p_username: username });
      if (error) throw rpcFailure(error);
      return data as UsernameStatus;
    },

    async signInWithPhrase(phrase) {
      const proof = await createSignInProof(phrase);
      const { data, error } = await client.auth.signInWithWeb3({
        chain: 'ethereum',
        message: proof.message,
        signature: proof.signature,
      });
      if (error || !data.user) {
        throw new AccountError(
          'sign_in_failed',
          `Supabase did not accept the sign-in${error?.message ? `: ${error.message}` : '.'}`,
        );
      }
      return { userId: data.user.id, createdAt: data.user.created_at ?? null };
    },

    async createProfile(input) {
      const { data, error } = await client.functions.invoke('create-profile', {
        body: {
          username: input.username,
          displayName: input.displayName,
          bio: input.bio,
          turnstileToken: input.turnstileToken,
        },
      });
      if (error) throw await functionFailure(error);
      return (data as { account: Account }).account;
    },

    async myAccount() {
      const { data, error } = await client.rpc('my_account');
      if (error) throw rpcFailure(error);
      return (data as Account | null) ?? null;
    },

    async updateProfile(userId, patch) {
      const { data, error } = await client.from('profiles').update(patch).eq('id', userId).select('id');
      if (error) throw new AccountError(error.code === '23514' ? 'invalid_profile' : 'server_error');
      if (!data || data.length === 0) throw new AccountError('suspended', 'Your profile could not be changed.');
    },

    setAvatar: (userId, oldPath, picture) => replaceImage('avatars', 'avatar_path', userId, oldPath, picture),

    setHeader: (userId, oldPath, picture) => replaceImage('headers', 'header_path', userId, oldPath, picture),

    headerUrl(path) {
      return client.storage.from('headers').getPublicUrl(path).data.publicUrl;
    },

    async changeUsername(username) {
      const { data, error } = await client.rpc('change_username', { p_new_username: username });
      if (error) throw rpcFailure(error);
      return data as Account;
    },

    async confirmRecoverySaved() {
      const { data, error } = await client.rpc('confirm_recovery_saved');
      if (error) throw rpcFailure(error);
      return data as Account;
    },

    async publicProfile(username) {
      const { data, error } = await client
        .from('profiles')
        .select(PUBLIC_PROFILE_COLUMNS)
        .eq('username', normalizeUsername(username))
        .maybeSingle();
      if (error) throw new AccountError('server_error');
      return (data as PublicProfile | null) ?? null;
    },

    avatarUrl(path) {
      return avatars().getPublicUrl(path).data.publicUrl;
    },

    async deleteAccount(confirmUsername) {
      const { error } = await client.functions.invoke('delete-account', { body: { confirmUsername } });
      if (error) throw await functionFailure(error);
      // The server has already invalidated the account; this just forgets the local session.
      await client.auth.signOut({ scope: 'local' });
    },

    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw new AccountError('server_error', 'Could not sign out. Try again.');
    },
  };
}
