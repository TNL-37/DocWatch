import { withRequestTelemetry } from '../_shared/telemetry.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';
import { syncTrackedFileById, type SyncFileResult } from '../_shared/syncCore.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

    let body: { fileId?: unknown } = {};
    try {
      const parsed: unknown = await req.json();
      if (typeof parsed === 'object' && parsed !== null) {
        body = parsed as { fileId?: unknown };
      }
    } catch {
      body = {};
    }

    if (typeof body.fileId === 'string' && body.fileId.trim()) {
      const fileId = body.fileId.trim();
      if (!UUID_RE.test(fileId)) {
        return jsonResponse(req, { error: 'Invalid fileId.' }, 400);
      }
      const result = await syncTrackedFileById(adminClient, fileId, user.id, 'live_poll');
      return jsonResponse(req, { results: [result] });
    }

    const { data: candidates } = await adminClient
      .from('tracked_files')
      .select('id')
      .eq('user_id', user.id)
      .in('access_mode', ['oauth_drive', 'public_link'])
      .neq('status', 'paused')
      .order('last_checked_at', { ascending: true, nullsFirst: true })
      .limit(12);

    const results: SyncFileResult[] = [];
    for (const row of Array.isArray(candidates) ? candidates : []) {
      results.push(await syncTrackedFileById(adminClient, row.id as string, user.id, 'live_poll'));
    }

    return jsonResponse(req, { results });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected sync error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('files-sync-now', handler));
}
