/**
 * Reads and checks the Supabase settings that come from environment
 * variables (see .env.example). Pure function so it can be tested.
 */

export type SupabaseConfig =
  | { status: 'ok'; url: string; key: string }
  | { status: 'missing'; missing: string[] }
  | { status: 'invalid'; problems: string[] };

export interface RawEnv {
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}

/** Decodes a JWT payload without verifying it (only to spot the wrong key). */
function jwtRole(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')));
    return typeof json.role === 'string' ? json.role : null;
  } catch {
    return null;
  }
}

export function readSupabaseConfig(env: RawEnv): SupabaseConfig {
  const url = env.VITE_SUPABASE_URL?.trim() ?? '';
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';

  const missing: string[] = [];
  if (!url) missing.push('VITE_SUPABASE_URL');
  if (!key) missing.push('VITE_SUPABASE_PUBLISHABLE_KEY');
  if (missing.length) return { status: 'missing', missing };

  const problems: string[] = [];

  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    problems.push('VITE_SUPABASE_URL is not a valid web address.');
  }
  if (parsed) {
    const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !local) {
      problems.push('VITE_SUPABASE_URL must start with https:// (http is only allowed for a local Supabase).');
    }
    if (url.includes('your-project-ref')) {
      problems.push('VITE_SUPABASE_URL is still the example value from .env.example.');
    }
  }

  // The secret key must never reach a browser. Refuse it outright.
  if (key.startsWith('sb_secret_') || jwtRole(key) === 'service_role') {
    problems.push(
      'VITE_SUPABASE_PUBLISHABLE_KEY is a SECRET key. Remove it now and use the publishable key (sb_publishable_…) instead.',
    );
  } else if (key.includes('your_key_here')) {
    problems.push('VITE_SUPABASE_PUBLISHABLE_KEY is still the example value from .env.example.');
  } else if (!key.startsWith('sb_publishable_') && jwtRole(key) !== 'anon') {
    problems.push('VITE_SUPABASE_PUBLISHABLE_KEY does not look like a publishable key (expected sb_publishable_…).');
  }

  if (problems.length) return { status: 'invalid', problems };
  return { status: 'ok', url: parsed!.origin, key };
}

export const supabaseConfig: SupabaseConfig = readSupabaseConfig(import.meta.env);

/**
 * Cloudflare Turnstile SITE key (public by design). When it is missing the
 * sign-up form shows no bot check, and the create-profile function refuses
 * sign-ups unless its own secret is configured (it fails closed).
 */
export function readTurnstileSiteKey(raw: string | undefined): string | null {
  const key = raw?.trim() ?? '';
  return key ? key : null;
}

export const turnstileSiteKey: string | null = readTurnstileSiteKey(import.meta.env.VITE_TURNSTILE_SITE_KEY);

/**
 * How people can reach the site owner (public by design): an email address or
 * an https:// web address (a contact form, a GitHub page...). Shown on the
 * Rules and Privacy pages. Anything else is ignored, so a typo can never turn
 * into a broken or unsafe link.
 */
export type Contact = { kind: 'email' | 'web'; text: string; href: string };

export function readContact(raw: string | undefined): Contact | null {
  const value = raw?.trim() ?? '';
  if (!value) return null;
  if (/^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i.test(value)) return { kind: 'email', text: value, href: `mailto:${value}` };
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return { kind: 'web', text: url.host + (url.pathname === '/' ? '' : url.pathname), href: url.href };
  } catch {
    /* not a web address */
  }
  return null;
}

export const contact: Contact | null = readContact(import.meta.env.VITE_CONTACT);
