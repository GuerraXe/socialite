// Deno entry point for the delete-account Edge Function. Logic lives in handler.ts.
import { createAdminClient, env } from '../_shared/admin.ts';
import { parseAllowedOrigins } from '../_shared/server.ts';
import { handleDeleteAccount } from './handler.ts';

const admin = createAdminClient();
const allowedOrigins = parseAllowedOrigins(env('ALLOWED_ORIGINS'));

Deno.serve((req) => handleDeleteAccount(req, { admin, allowedOrigins }));
