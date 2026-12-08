// Deno-only: builds the admin (secret key) Supabase client for the Edge Functions.
// Not imported by the website or by the Node tests.
import { createClient } from 'npm:@supabase/supabase-js@2';
import type { AdminClient } from './server.ts';

export function env(name: string): string {
  return Deno.env.get(name) ?? '';
}

export function createAdminClient(): AdminClient {
  const url = env('SUPABASE_URL');
  // Supabase injects the secret key into every Edge Function automatically.
  // It never appears in the website or in GitHub.
  const key = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SECRET_KEY');
  if (!url || !key) throw new Error('SUPABASE_URL and the service key must be available to the function.');
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }) as unknown as AdminClient;
}
