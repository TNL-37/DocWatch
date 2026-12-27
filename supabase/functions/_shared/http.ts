import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2';

const DEFAULT_ALLOWED_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

export function getAllowedOrigins(): string[] {
  const raw = Deno.env.get('APP_ALLOWED_ORIGINS') ?? '';
  const parsed = raw
    .split(',')
    .map((entry) => entry.trim().replace(/\/+$/, ''))
    .filter((entry) => {
      try {
        const u = new URL(entry);
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        return false;
      }
    });
  return parsed.length > 0 ? parsed : DEFAULT_ALLOWED_ORIGINS;
}

export function getDefaultReturnUrl(): string {
  const configured = (Deno.env.get('APP_DEFAULT_RETURN_URL') ?? '').trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (getAllowedOrigins().includes(parsed.origin)) {
        return parsed.toString();
      }
    } catch {
      // Fall through to first allowed origin
    }
  }
  return `${getAllowedOrigins()[0]}/settings`;
}

export function validateReturnUrl(candidate: string | null | undefined): string {
  if (!candidate) {
    return getDefaultReturnUrl();
  }
  try {
    const parsed = new URL(candidate);
    if (getAllowedOrigins().includes(parsed.origin)) {
      return parsed.toString();
    }
  } catch {
    // Fall through to default
  }
  return getDefaultReturnUrl();
}

export function validateOrigin(candidate: string | null | undefined): string {
  const allowed = getAllowedOrigins();
  if (candidate) {
    const normalized = candidate.trim().replace(/\/+$/, '');
    if (allowed.includes(normalized)) {
      return normalized;
    }
  }
  return allowed[0];
}

export function buildCorsHeaders(req: Request): Headers {
  const headers = new Headers({
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin'
  });

  const requestOrigin = (req.headers.get('origin') ?? '').trim().replace(/\/+$/, '');
  const allowed = getAllowedOrigins();
  if (requestOrigin && allowed.includes(requestOrigin)) {
    headers.set('Access-Control-Allow-Origin', requestOrigin);
  } else {
    headers.set('Access-Control-Allow-Origin', allowed[0]);
  }
  return headers;
}

export function jsonResponse(req: Request, payload: unknown, status = 200): Response {
  const headers = buildCorsHeaders(req);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(payload), { status, headers });
}

export function redirectResponse(targetUrl: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: targetUrl,
      'Cache-Control': 'no-store'
    }
  });
}

export function getSupabaseUrl(): string {
  const url = (Deno.env.get('SUPABASE_URL') ?? '').trim().replace(/\/+$/, '');
  if (!url) {
    throw new Error('SUPABASE_URL is missing.');
  }
  return url;
}

export function createAdminClient(): SupabaseClient {
  const url = getSupabaseUrl();
  const secretKey = (
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
    Deno.env.get('SB_SECRET_KEY') ??
    ''
  ).trim();

  if (!secretKey) {
    throw new Error('Server Supabase key is missing.');
  }

  return createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  });
}

export async function requireAuthenticatedUser(
  req: Request,
  adminClient: SupabaseClient
): Promise<{ user: User | null; error: string | null }> {
  const authHeader = req.headers.get('authorization') ?? '';
  if (!authHeader.toLowerCase().startsWith('bearer ')) {
    return { user: null, error: 'Missing Authorization bearer token.' };
  }
  const jwt = authHeader.slice(7).trim();
  if (!jwt) {
    return { user: null, error: 'Empty Authorization token.' };
  }
  const { data, error } = await adminClient.auth.getUser(jwt);
  if (error || !data.user) {
    return { user: null, error: error?.message ?? 'Invalid or expired session.' };
  }
  return { user: data.user, error: null };
}
