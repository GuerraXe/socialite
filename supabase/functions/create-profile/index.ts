// Deno entry point for the create-profile Edge Function. Logic lives in handler.ts.
import { createAdminClient, env } from '../_shared/admin.ts';
import { parseAllowedOrigins, verifyTurnstile } from '../_shared/server.ts';
import { handleCreateProfile } from './handler.ts';

const admin = createAdminClient();
const allowedOrigins = parseAllowedOrigins(env('ALLOWED_ORIGINS'));
const turnstileSecret = env('TURNSTILE_SECRET_KEY');

Deno.serve((req) =>
  handleCreateProfile(req, {
    admin,
    allowedOrigins,
    verifyTurnstile: turnstileSecret ? (token, ip) => verifyTurnstile(token, turnstileSecret, ip) : null,
    // The Turnstile secret doubles as the key for hashing addresses: it is already
    // a server-only secret, and sign-ups are refused without it anyway.
    ipHashKey: turnstileSecret || null,
  }),
);
