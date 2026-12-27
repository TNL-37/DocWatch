import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { appEnv } from './env';

export const supabase: SupabaseClient | null = appEnv.isSupabaseConfigured
  ? createClient(appEnv.supabaseUrl, appEnv.supabasePublishableKey, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true
      }
    })
  : null;