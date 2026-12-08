/**
 * delete-account: permanently deletes the caller's account.
 *
 *  1. Verifies the caller's login token with Supabase Auth.
 *  2. If they have a profile, requires them to type their username to confirm.
 *     (A sign-in with no profile, e.g. an unknown recovery key that was just
 *     tried, may be removed without confirmation: there is nothing to lose.)
 *  3. Removes their files from Storage (avatars/, headers/ and post-media/<id>/...).
 *  4. Deletes the auth user. The database cascades to the profile, posts and
 *     follows (fixing everyone else's counts), and a
 *     trigger holds the username for 30 days against impersonation.
 *
 * Request:  POST { confirmUsername? }  (Authorization: Bearer <token>)
 * Response: 200 { deleted: true } | 4xx/5xx { error: <code> }
 */
import { normalizeUsername } from '../_shared/rules.ts';
import { corsHeaders, fail, getCaller, json, preflight, readJson, type AdminClient, type CorsConfig } from '../_shared/server.ts';

export interface DeleteAccountDeps extends CorsConfig {
  admin: AdminClient;
}

/** Buckets that keep files in a folder named after the user id (message media joins in Stage 9). */
export const USER_FOLDER_BUCKETS = ['avatars', 'headers', 'post-media'];

export async function handleDeleteAccount(req: Request, deps: DeleteAccountDeps): Promise<Response> {
  const early = preflight(req, deps);
  if (early) return early;
  const headers = corsHeaders(req, deps);

  const caller = await getCaller(req, deps.admin);
  if (!caller) return fail(401, 'not_signed_in', headers);

  const body = (await readJson(req)) ?? {};

  const { data: profile, error: lookupError } = await deps.admin
    .from('profiles')
    .select('username')
    .eq('id', caller.id)
    .maybeSingle();
  if (lookupError) return fail(500, 'server_error', headers);

  if (profile) {
    const typed = typeof body.confirmUsername === 'string' ? normalizeUsername(body.confirmUsername) : '';
    if (typed !== String(profile.username).toLowerCase()) return fail(400, 'confirmation_mismatch', headers);
  }

  for (const bucket of USER_FOLDER_BUCKETS) {
    const store = deps.admin.storage.from(bucket);
    // Loop because list() returns at most `limit` names per call.
    for (let round = 0; round < 50; round++) {
      const { data: files, error } = await store.list(caller.id, { limit: 100 });
      if (error) return fail(500, 'server_error', headers);
      if (!files || files.length === 0) break;
      const { error: removeError } = await store.remove(files.map((f) => `${caller.id}/${f.name}`));
      if (removeError) return fail(500, 'server_error', headers);
    }
  }

  const { error } = await deps.admin.auth.admin.deleteUser(caller.id);
  if (error) {
    console.error('deleteUser failed', error);
    return fail(500, 'server_error', headers);
  }
  return json(200, { deleted: true }, headers);
}
