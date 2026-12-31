import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { sha256Hex } from '../_shared/crypto.ts';
import { buildCorsHeaders, createAdminClient, jsonResponse } from '../_shared/http.ts';

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'GET') {
    return jsonResponse(req, { error: 'Method not allowed.' }, 405);
  }
  try {
    const url = new URL(req.url);
    const token = (url.searchParams.get('token') ?? '').trim();
    if (!token || token.length < 20 || token.length > 200) {
      return jsonResponse(req, { error: 'Invalid share token.' }, 400);
    }

    const tokenHash = await sha256Hex(token);
    const adminClient = createAdminClient();
    const { data, error } = await adminClient
      .from('share_links')
      .select('title, version_number, summary, expires_at, revoked_at, created_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error || !data) {
      return jsonResponse(req, { error: 'Share link not found.' }, 404);
    }
    if (data.revoked_at) {
      return jsonResponse(req, { error: 'This share link has been revoked.' }, 410);
    }
    if (Date.parse(String(data.expires_at)) <= Date.now()) {
      return jsonResponse(req, { error: 'This share link has expired.' }, 410);
    }

    return jsonResponse(req, {
      title: data.title,
      versionNumber: data.version_number,
      summary: data.summary,
      expiresAt: data.expires_at,
      createdAt: data.created_at
    });
  } catch (err) {
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Unexpected server error.' }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('share-read', handler));
}
