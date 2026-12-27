function readString(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isValidHttpUrl(value: string): boolean {
  if (!value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const supabaseUrl = readString(import.meta.env.VITE_SUPABASE_URL);
const supabasePublishableKey = readString(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY);
const googleClientId = readString(import.meta.env.VITE_GOOGLE_CLIENT_ID);

export const appEnv = {
  supabaseUrl,
  supabasePublishableKey,
  googleClientId,
  isSupabaseConfigured: isValidHttpUrl(supabaseUrl) && supabasePublishableKey.length > 0
};