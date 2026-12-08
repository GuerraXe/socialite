// @vitest-environment node
/**
 * The create-profile and delete-account Edge Functions, run in Node against
 * the real database rules (PGlite). Auth and Storage are simulated.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { handleCreateProfile, type CreateProfileDeps } from '../../../supabase/functions/create-profile/handler.ts';
import { handleDeleteAccount } from '../../../supabase/functions/delete-account/handler.ts';
import { parseAllowedOrigins, verifyTurnstile } from '../../../supabase/functions/_shared/server.ts';
import { createTestDb, type TestDb } from '../db/harness';
import { pgliteAdmin, type FakeAuth } from './pgliteAdmin';

const ORIGIN = 'http://localhost:5173';
let t: TestDb;
let fake: FakeAuth;
let n = 0;
const fresh = (base = 'fn') => `${base}${(++n).toString(36)}q${Math.floor(Math.random() * 1e6).toString(36)}`.slice(0, 20);

beforeAll(async () => {
  t = await createTestDb();
  fake = pgliteAdmin(t);
}, 60_000);
afterAll(async () => {
  await t?.close();
});

function request(body: unknown, opts: { token?: string; origin?: string | null; method?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return new Request('http://functions.local/fn', {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'OPTIONS' || opts.method === 'GET' ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const passTurnstile = vi.fn(async () => true);
function createDeps(over: Partial<CreateProfileDeps> = {}): CreateProfileDeps {
  return { admin: fake.admin, allowedOrigins: [ORIGIN], verifyTurnstile: passTurnstile, ...over };
}
const create = (req: Request, over: Partial<CreateProfileDeps> = {}) => handleCreateProfile(req, createDeps(over));
const del = (req: Request) => handleDeleteAccount(req, { admin: fake.admin, allowedOrigins: [ORIGIN] });

async function signedIn() {
  const id = await t.createUser();
  return { id, token: fake.tokenFor(id) };
}

describe('create-profile', () => {
  it('answers the browser preflight for allowed origins only', async () => {
    const ok = await create(request(null, { method: 'OPTIONS' }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);

    const evil = await create(request(null, { method: 'OPTIONS', origin: 'https://evil.example' }));
    expect(evil.status).toBe(403);
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('accepts only POST', async () => {
    expect((await create(request(null, { method: 'GET' }))).status).toBe(405);
  });

  it('refuses callers without a valid login token', async () => {
    expect((await create(request({ username: fresh() }))).status).toBe(401);
    expect((await create(request({ username: fresh() }, { token: 'forged' }))).status).toBe(401);
  });

  it('refuses anonymous Supabase users', async () => {
    const id = await t.createUser();
    const res = await create(request({ username: fresh(), turnstileToken: 'x' }, { token: fake.tokenFor(id, { anonymous: true }) }));
    expect(res.status).toBe(403);
  });

  it('rejects unreadable bodies and invalid fields before touching the database', async () => {
    const { token } = await signedIn();
    expect((await create(request('{not json', { token }))).status).toBe(400);
    const bad = await create(request({ username: 'No Spaces!', turnstileToken: 'x' }, { token }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'username_invalid' });
    const hidden = await create(request({ username: fresh(), displayName: 'Ali​ce', turnstileToken: 'x' }, { token }));
    expect(await hidden.json()).toEqual({ error: 'invalid_profile' });
  });

  it('refuses all sign-ups when the bot check is not configured (fails closed)', async () => {
    const { token } = await signedIn();
    const res = await create(request({ username: fresh(), turnstileToken: 'x' }, { token }), { verifyTurnstile: null });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'bot_check_not_configured' });
  });

  it('requires a passing bot check', async () => {
    const { token } = await signedIn();
    const missing = await create(request({ username: fresh() }, { token }));
    expect(await missing.json()).toEqual({ error: 'bot_check_required' });
    const failing = await create(request({ username: fresh(), turnstileToken: 'bad' }, { token }), {
      verifyTurnstile: async () => false,
    });
    expect(failing.status).toBe(403);
  });

  it('passes the visitor IP to the bot check', async () => {
    const { token } = await signedIn();
    const spy = vi.fn(async () => true);
    await create(request({ username: fresh(), turnstileToken: 'tok' }, { token, headers: { 'cf-connecting-ip': '203.0.113.7' } }), {
      verifyTurnstile: spy,
    });
    expect(spy).toHaveBeenCalledWith('tok', '203.0.113.7');
  });

  it('creates the profile for the caller and returns their account', async () => {
    const { id, token } = await signedIn();
    const name = fresh('new');
    const res = await create(request({ username: `@${name.toUpperCase()}`, displayName: ' Newbie ', bio: 'Hi!', turnstileToken: 'ok' }, { token }));
    expect(res.status).toBe(201);
    const { account } = await res.json();
    expect(account).toMatchObject({ id, username: name, display_name: 'Newbie', bio: 'Hi!' });
  });

  it('refuses a username that is taken, ignoring case (409)', async () => {
    const name = fresh('taken');
    await t.createMember(name);
    const { token } = await signedIn();
    const res = await create(request({ username: name.toUpperCase(), turnstileToken: 'ok' }, { token }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'username_taken' });
  });

  it('refuses a second profile for the same sign-in', async () => {
    const { token } = await signedIn();
    expect((await create(request({ username: fresh(), turnstileToken: 'ok' }, { token }))).status).toBe(201);
    const again = await create(request({ username: fresh(), turnstileToken: 'ok' }, { token }));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'already_has_profile' });
  });

  it('ignores any user id in the request body: you can only create your own profile', async () => {
    const victim = await t.createUser();
    const { id, token } = await signedIn();
    const res = await create(request({ username: fresh(), turnstileToken: 'ok', userId: victim, p_user_id: victim }, { token }));
    expect((await res.json()).account.id).toBe(id);
    expect(await t.value('postgres', 'select count(*)::int from public.profiles where id = $1', [victim])).toBe(0);
  });

  it('allows 3 new accounts a day per network address, storing only a keyed hash of it', async () => {
    const ip = '203.0.113.77';
    const signUp = async (fromIp: string) => {
      const { token } = await signedIn();
      return create(request({ username: fresh(), turnstileToken: 'ok' }, { token, headers: { 'cf-connecting-ip': fromIp } }), {
        ipHashKey: 'server-only-secret',
      });
    };
    for (let i = 0; i < 3; i++) expect((await signUp(ip)).status).toBe(201);
    const fourth = await signUp(ip);
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ error: 'signup_limited' });
    expect((await signUp('198.51.100.9')).status).toBe(201);

    const stored = await t.as<{ ip_hash: string }>('postgres', 'select ip_hash from private.signup_log');
    expect(stored.rows.length).toBeGreaterThanOrEqual(4);
    for (const row of stored.rows) {
      expect(row.ip_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.ip_hash).not.toContain('203.0.113');
    }
    // The same address hashes differently under another key, so the hashes can't be matched without the secret.
    const { hashIp } = await import('../../../supabase/functions/_shared/server.ts');
    expect(await hashIp(ip, 'server-only-secret')).not.toBe(await hashIp(ip, 'another-key'));
  });
});

describe('delete-account', () => {
  async function member() {
    const name = fresh('del');
    const id = await t.createMember(name);
    fake.files.set('avatars', new Set([...(fake.files.get('avatars') ?? []), `${id}/a.webp`, `${id}/b.webp`]));
    fake.files.set('headers', new Set([...(fake.files.get('headers') ?? []), `${id}/h.webp`]));
    fake.files.set('post-media', new Set([...(fake.files.get('post-media') ?? []), `${id}/p.webp`, `${id}/v.mp4`]));
    return { id, name, token: fake.tokenFor(id) };
  }
  const userExists = (id: string) => t.value<number>('postgres', 'select count(*)::int from auth.users where id = $1', [id]);

  it('refuses callers without a valid login token', async () => {
    expect((await del(request({}))).status).toBe(401);
  });

  it('requires typing the username, and deletes nothing on a mismatch', async () => {
    const m = await member();
    for (const typed of [undefined, '', 'someone_else']) {
      const res = await del(request({ confirmUsername: typed }, { token: m.token }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'confirmation_mismatch' });
    }
    expect(await userExists(m.id)).toBe(1);
    expect(fake.files.get('avatars')!.has(`${m.id}/a.webp`)).toBe(true);
  });

  it('deletes files, the auth user and the profile, then holds the username', async () => {
    const m = await member();
    const res = await del(request({ confirmUsername: `@${m.name.toUpperCase()}` }, { token: m.token }));
    expect(res.status).toBe(200);
    expect(await userExists(m.id)).toBe(0);
    expect(await t.value('postgres', 'select count(*)::int from public.profiles where id = $1', [m.id])).toBe(0);
    expect([...fake.files.get('avatars')!].filter((p) => p.startsWith(m.id))).toEqual([]);
    expect([...fake.files.get('headers')!].filter((p) => p.startsWith(m.id))).toEqual([]);
    expect([...fake.files.get('post-media')!].filter((p) => p.startsWith(m.id))).toEqual([]);
    expect(await t.value('anon', 'select public.username_status($1)', [m.name])).toBe('held');
  });

  it("only ever deletes the caller, never another account", async () => {
    const victim = await member();
    const attacker = await member();
    await del(request({ confirmUsername: victim.name, userId: victim.id }, { token: attacker.token }));
    expect(await userExists(victim.id)).toBe(1);
    expect(await userExists(attacker.id)).toBe(1);
  });

  it('removes a sign-in that never got a profile without asking for a username', async () => {
    const { id, token } = await signedIn();
    expect((await del(request({}, { token }))).status).toBe(200);
    expect(await userExists(id)).toBe(0);
  });
});

describe('verifyTurnstile', () => {
  it("posts the secret, token and IP to Cloudflare's siteverify endpoint", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ success: true })));
    expect(await verifyTurnstile('tok', 'sec', '1.2.3.4', fetchImpl as typeof fetch)).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const form = init!.body as FormData;
    expect([form.get('secret'), form.get('response'), form.get('remoteip')]).toEqual(['sec', 'tok', '1.2.3.4']);
  });

  it('fails closed on a negative answer, an HTTP error or a network error', async () => {
    expect(await verifyTurnstile('t', 's', null, (async () => new Response(JSON.stringify({ success: false }))) as typeof fetch)).toBe(false);
    expect(await verifyTurnstile('t', 's', null, (async () => new Response('x', { status: 500 })) as typeof fetch)).toBe(false);
    expect(
      await verifyTurnstile('t', 's', null, (async () => {
        throw new Error('offline');
      }) as typeof fetch),
    ).toBe(false);
  });
});

describe('parseAllowedOrigins', () => {
  it('splits, trims and drops trailing slashes, defaulting to the dev server', () => {
    expect(parseAllowedOrigins(' https://a.github.io/ , http://localhost:5173')).toEqual(['https://a.github.io', 'http://localhost:5173']);
    expect(parseAllowedOrigins(undefined)).toEqual(['http://localhost:5173']);
  });
});
