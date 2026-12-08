/**
 * create-profile: turns a fresh Web3 sign-in into a SociaLite member.
 *
 *  1. Verifies the caller's login token with Supabase Auth.
 *  2. Validates the username, display name and bio.
 *  3. Verifies the Cloudflare Turnstile bot check.
 *  4. Calls public.admin_create_profile() with the secret key; the database
 *     re-checks every rule and enforces uniqueness, plus the sign-up limits:
 *     3 new accounts a day per network address (sent only as a keyed hash) and
 *     100 an hour across the whole site.
 *
 * Request:  POST { username, displayName?, bio?, turnstileToken? }  (Authorization: Bearer <token>)
 * Response: 201 { account } | 4xx/5xx { error: <code> }
 */
import { cleanBio, cleanDisplayName, normalizeUsername, usernameFormatError } from '../_shared/rules.ts';
import { clientIp, corsHeaders, fail, getCaller, hashIp, json, preflight, readJson, type AdminClient, type CorsConfig } from '../_shared/server.ts';

export interface CreateProfileDeps extends CorsConfig {
  admin: AdminClient;
  /** null when TURNSTILE_SECRET_KEY is not set: sign-ups are then refused (fail closed). */
  verifyTurnstile: ((token: string, ip: string | null) => Promise<boolean>) | null;
  /** Secret key for hashing network addresses (the per-address sign-up limit). null = no per-address limit. */
  ipHashKey?: string | null;
}

const CONFLICT_CODES = new Set([
  'username_taken',
  'username_too_similar',
  'username_held',
  'username_reserved',
  'already_has_profile',
]);

export async function handleCreateProfile(req: Request, deps: CreateProfileDeps): Promise<Response> {
  const early = preflight(req, deps);
  if (early) return early;
  const headers = corsHeaders(req, deps);

  const caller = await getCaller(req, deps.admin);
  if (!caller) return fail(401, 'not_signed_in', headers);
  if (caller.isAnonymous) return fail(403, 'not_signed_in', headers);

  const body = await readJson(req);
  if (!body || typeof body.username !== 'string') return fail(400, 'bad_request', headers);

  const username = normalizeUsername(body.username);
  if (usernameFormatError(username)) return fail(400, 'username_invalid', headers);

  const displayName = cleanDisplayName(typeof body.displayName === 'string' ? body.displayName : null);
  const bio = cleanBio(typeof body.bio === 'string' ? body.bio : null);
  if (!displayName.ok || !bio.ok) return fail(400, 'invalid_profile', headers);

  if (!deps.verifyTurnstile) return fail(503, 'bot_check_not_configured', headers);
  const token = typeof body.turnstileToken === 'string' ? body.turnstileToken : '';
  if (!token) return fail(400, 'bot_check_required', headers);
  if (!(await deps.verifyTurnstile(token, clientIp(req)))) return fail(403, 'bot_check_failed', headers);

  const ip = clientIp(req);
  const { data, error } = await deps.admin.rpc('admin_create_profile', {
    p_user_id: caller.id,
    p_username: username,
    p_display_name: displayName.value,
    p_bio: bio.value,
    p_ip_hash: ip && deps.ipHashKey ? await hashIp(ip, deps.ipHashKey) : null,
  });
  if (error) {
    if (CONFLICT_CODES.has(error.message)) return fail(409, error.message, headers);
    if (error.message === 'signup_limited') return fail(429, error.message, headers);
    if (error.message === 'signups_busy') return fail(503, error.message, headers);
    if (error.message === 'username_invalid' || error.message === 'invalid_profile') return fail(400, error.message, headers);
    console.error('admin_create_profile failed', error.message);
    return fail(500, 'server_error', headers);
  }
  return json(201, { account: data }, headers);
}
