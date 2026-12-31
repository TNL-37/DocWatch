import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { sha256Hex } from '../_shared/crypto.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';

function generateOpaqueToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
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

    const body = (await req.json().catch(() => ({}))) as {
      fileId?: unknown;
      versionNumber?: unknown;
      summary?: unknown;
      expiresInHours?: unknown;
    };

    const fileId = typeof body.fileId === 'string' ? body.fileId.trim() : '';
    if (!fileId) {
      return jsonResponse(req, { error: 'fileId is required.' }, 400);
    }

    const { data: fileRow, error: fileErr } = await adminClient
      .from('tracked_files')
      .select('id, title, latest_version_number')
      .eq('id', fileId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (fileErr || !fileRow) {
      return jsonResponse(req, { error: 'File not found.' }, 404);
    }

    const versionNumber =
      typeof body.versionNumber === 'number' && Number.isFinite(body.versionNumber) && body.versionNumber >= 1
        ? Math.floor(body.versionNumber)
        : Math.max(1, Number(fileRow.latest_version_number ?? 1));
    const summary =
      typeof body.summary === 'string' && body.summary.trim()
        ? body.summary.trim().slice(0, 500)
        : null;
    const hoursRaw =
      typeof body.expiresInHours === 'number' && Number.isFinite(body.expiresInHours)
        ? body.expiresInHours
        : 24 * 7;
    const hours = Math.min(24 * 90, Math.max(1, Math.floor(hoursRaw)));
    const expiresAt = new Date(Date.now() + hours * 3600_000).toISOString();

    const token = generateOpaqueToken();
    const tokenHash = await sha256Hex(token);

    const { data: inserted, error: insErr } = await adminClient
      .from('share_links')
      .insert({
        user_id: user.id,
        file_id: fileRow.id,
        token_hash: tokenHash,
        title: String(fileRow.title).slice(0, 140),
        version_number: versionNumber,
        summary,
        expires_at: expiresAt
      })
      .select('id, expires_at')
      .single();

    if (insErr || !inserted) {
      return jsonResponse(req, { error: insErr?.message ?? 'Could not create share link.' }, 500);
    }

    return jsonResponse(req, {
      id: inserted.id,
      token,
      expiresAt: inserted.expires_at
    }, 201);
  } catch (err) {
    return jsonResponse(req, { error: err instanceof Error ? err.message : 'Unexpected server error.' }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('share-create', handler));
}
