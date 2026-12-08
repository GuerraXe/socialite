/**
 * Small helpers shared by the Edge Functions. No Deno- or npm-specific imports,
 * so the handlers can be unit-tested in Node with fake clients.
 */

/** The slice of the Supabase admin client (secret key) the functions use. */
export interface AdminClient {
  auth: {
    getUser(jwt: string): Promise<{
      data: { user: { id: string; is_anonymous?: boolean; created_at?: string } | null };
      error: unknown;
    }>;
    admin: { deleteUser(id: string): Promise<{ error: unknown }> };
  };
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{
    data: unknown;
    error: { message: string; details?: string | null } | null;
  }>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        maybeSingle(): PromiseLike<{ data: Record<string, unknown> | null; error: unknown }>;
      };
    };
  };
  storage: {
    from(bucket: string): {
      list(prefix: string, options?: { limit?: number }): Promise<{ data: { name: string }[] | null; error: unknown }>;
      remove(paths: string[]): Promise<{ error: unknown }>;
    };
  };
}

export interface CorsConfig {
  /** Exact origins allowed to call, e.g. https://name.github.io and http://localhost:5173. */
  allowedOrigins: string[];
}

/** Parses the ALLOWED_ORIGINS setting (comma separated). Defaults to the local dev server. */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return list.length ? list : ['http://localhost:5173'];
}

export function corsHeaders(req: Request, cors: CorsConfig): Record<string, string> {
  const origin = req.headers.get('origin');
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  if (origin && cors.allowedOrigins.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

export function fail(status: number, code: string, headers: Record<string, string>, details?: string): Response {
  return json(status, details ? { error: code, details } : { error: code }, headers);
}

/**
 * Handles CORS preflight, origin and method checks. Returns a Response to send
 * straight back, or null to carry on.
 */
export function preflight(req: Request, cors: CorsConfig): Response | null {
  const headers = corsHeaders(req, cors);
  const origin = req.headers.get('origin');
  if (origin && !cors.allowedOrigins.includes(origin)) return fail(403, 'origin_not_allowed', headers);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST') return fail(405, 'bad_request', headers);
  return null;
}

export type Caller = { id: string; isAnonymous: boolean; createdAt: string | null };

/**
 * Verifies the caller's login token with Supabase Auth. This is the real
 * check: the functions are deployed with verify_jwt = false (see config.toml)
 * and must never trust a token without asking Auth about it.
 */
export async function getCaller(req: Request, admin: AdminClient): Promise<Caller | null> {
  const header = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  try {
    const { data, error } = await admin.auth.getUser(match[1]);
    if (error || !data.user) return null;
    return { id: data.user.id, isAnonymous: Boolean(data.user.is_anonymous), createdAt: data.user.created_at ?? null };
  } catch {
    return null;
  }
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Cloudflare Turnstile server-side check. https://developers.cloudflare.com/turnstile/get-started/server-side-validation/ */
export async function verifyTurnstile(
  token: string,
  secret: string,
  remoteIp: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const form = new FormData();
  form.append('secret', secret);
  form.append('response', token);
  if (remoteIp) form.append('remoteip', remoteIp);
  try {
    const res = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    if (!res.ok) return false;
    const body = (await res.json()) as { success?: unknown };
    return body.success === true;
  } catch {
    return false;
  }
}

/**
 * A keyed hash (HMAC-SHA256, hex) of a network address, for the per-address
 * sign-up limit. Without the server-side key it can't be reversed by trying
 * every address, and the address itself is never stored. Web Crypto only, so it
 * runs in Deno and Node alike.
 */
export async function hashIp(ip: string, key: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(`socialite-signup:${ip}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function clientIp(req: Request): string | null {
  return req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null;
}
