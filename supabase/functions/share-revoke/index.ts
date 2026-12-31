import { withRequestTelemetry } from '../_shared/telemetry.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed.' }, 405);
  }
  try {
    const adminClient = createAdminClient();
    const { user, error } = await requireAuthenticatedUser(req, adminClient);
    if (!user || error) {
      return jsonResponse(req, { error: error ?? 'Unauthorized.' }, 401);
    }

    const body = (await req.json().catch(() => ({}))) as { id?: unknown };
    const id = typeof body.id === 'string' ? body.id.trim() : '';
    if (!id) {
      return jsonResponse(req, { error: 'Share link id is required.' }, 400);
    }

    const { error: updErr } = await adminClient
      .from('share_links')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', user.id)
      .is('revoked_at', null);

    if (updErr) {
      return jsonResponse(req, { error: updErr.message || 'Could not revoke share link.' }, 500);
    }

    return jsonResponse(req, { ok: true });
  } catch (err) {
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Unexpected server error.' }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('share-revoke', handler));
}
