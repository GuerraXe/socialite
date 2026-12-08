import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabaseConfig } from './config';

/**
 * The one shared Supabase client, or null when the environment is not
 * configured. Every caller must handle null and show the "not connected"
 * state instead of failing.
 */
export const supabase: SupabaseClient | null =
  supabaseConfig.status === 'ok'
    ? createClient(supabaseConfig.url, supabaseConfig.key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
      })
    : null;
