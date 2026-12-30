import { withRequestTelemetry } from '../_shared/telemetry.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function deleteStoragePrefix(
  adminClient: ReturnType<typeof createAdminClient>,
  prefix: string
): Promise<void> {
  let offset = 0;
  while (true) {
    const { data, error } = await adminClient.storage
      .from('tracked-files')
      .list(prefix, { limit: 100, offset });

    if (error || !Array.isArray(data) || data.length === 0) {
      break;
    }

    const toDelete = data
      .filter((item) => item.id !== null && typeof item.name === 'string')
      .map((item) => `${prefix}/${item.name}`);

    if (toDelete.length === 0) {
      break;
    }

    await adminClient.storage.from('tracked-files').remove(toDelete);
    if (data.length < 100) {
      break;
    }
    offset += 100;
  }
}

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
      return jsonResponse(req, { error: 'Invalid JSON body.' }, 400);
    }

    const fileId = typeof body.fileId === 'string' ? body.fileId.trim() : '';
    if (!UUID_RE.test(fileId)) {
      return jsonResponse(req, { error: 'Invalid fileId.' }, 400);
    }

    const { data: existing } = await adminClient
      .from('tracked_files')
      .select('id')
      .eq('id', fileId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (!existing) {
      return jsonResponse(req, { error: 'Tracked file not found.' }, 404);
    }

    const base = `${user.id}/${fileId}`;
    await deleteStoragePrefix(adminClient, `${base}/uploads`);
    await deleteStoragePrefix(adminClient, `${base}/snapshots`);
    await deleteStoragePrefix(adminClient, `${base}/diffs`);
    await deleteStoragePrefix(adminClient, base);

    const { error: deleteErr } = await adminClient
      .from('tracked_files')
      .delete()
      .eq('id', fileId)
      .eq('user_id', user.id);

    if (deleteErr) {
      return jsonResponse(req, { error: deleteErr.message }, 500);
    }

    return jsonResponse(req, { ok: true, fileId });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('files-remove', handler));
}
