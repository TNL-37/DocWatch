import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { gunzipBytes } from '../_shared/diffEngine.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';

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

    let body: { changeId?: unknown } = {};
    try {
      body = (await req.json()) as { changeId?: unknown };
    } catch {
      return jsonResponse(req, { error: 'Invalid JSON body.' }, 400);
    }

    const changeId = typeof body.changeId === 'string' ? body.changeId.trim() : '';
    if (!UUID_RE.test(changeId)) {
      return jsonResponse(req, { error: 'Invalid changeId.' }, 400);
    }

    const { data: changeRow, error: rowErr } = await adminClient
      .from('file_changes')
      .select('id, user_id, diff_json, diff_storage_path')
      .eq('id', changeId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (rowErr || !changeRow) {
      return jsonResponse(req, { error: 'Change entry not found.' }, 404);
    }

    if (typeof changeRow.diff_storage_path === 'string' && changeRow.diff_storage_path.startsWith(`${user.id}/`)) {
      const { data: blob, error: dlErr } = await adminClient.storage
        .from('tracked-files')
        .download(changeRow.diff_storage_path);
      if (!dlErr && blob) {
        const compressed = new Uint8Array(await blob.arrayBuffer());
        const raw = await gunzipBytes(compressed);
        const fullDiff = JSON.parse(new TextDecoder().decode(raw)) as unknown;
        return jsonResponse(req, { diff: fullDiff, isFullArchive: true });
      }
    }

    return jsonResponse(req, { diff: changeRow.diff_json, isFullArchive: false });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('files-get-diff', handler));
}
