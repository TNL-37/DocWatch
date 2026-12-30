import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { getValidGoogleAccessToken } from '../_shared/googleDrive.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';

const SUPPORTED_MIMES = [
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
];

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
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

    const accessToken = await getValidGoogleAccessToken(adminClient, user.id);
    if (!accessToken) {
      return jsonResponse(
        req,
        { error: 'Connect Google Drive in Settings first to browse your Drive files.' },
        400
      );
    }

    let body: { query?: unknown; pageToken?: unknown; scope?: unknown } = {};
    try {
      const parsed: unknown = await req.json();
      if (typeof parsed === 'object' && parsed !== null) {
        body = parsed as { query?: unknown; pageToken?: unknown; scope?: unknown };
      }
    } catch {
      body = {};
    }

    const queryText = typeof body.query === 'string' ? body.query.trim().slice(0, 120) : '';
    const pageToken = typeof body.pageToken === 'string' ? body.pageToken.trim() : '';
    const scope =
      body.scope === 'my_drive' || body.scope === 'shared' ? body.scope : 'all';

    const mimeClause = SUPPORTED_MIMES.map((m) => `mimeType = '${m}'`).join(' or ');
    const clauses = ['trashed = false', `(${mimeClause})`];
    if (queryText) {
      clauses.push(`name contains '${escapeDriveQueryValue(queryText)}'`);
    }
    if (scope === 'my_drive') {
      clauses.push(`'me' in owners`);
    } else if (scope === 'shared') {
      clauses.push(`sharedWithMe = true`);
    }

    const params = new URLSearchParams({
      q: clauses.join(' and '),
      fields:
        'nextPageToken,files(id,name,mimeType,modifiedTime,size,webViewLink,owners(displayName,emailAddress),capabilities(canReadRevisions))',
      orderBy: 'modifiedTime desc',
      pageSize: '25',
      includeItemsFromAllDrives: 'true',
      supportsAllDrives: 'true'
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const driveRes = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!driveRes.ok) {
      let msg = `Google Drive returned HTTP ${driveRes.status}.`;
      try {
        const errJson = (await driveRes.json()) as { error?: { message?: string } };
        if (errJson.error?.message) {
          msg = errJson.error.message;
        }
      } catch {
        // Ignore parse error
      }
      return jsonResponse(req, { error: msg }, driveRes.status === 401 ? 401 : 502);
    }

    const driveJson = (await driveRes.json()) as {
      nextPageToken?: string;
      files?: Array<{
        id: string;
        name: string;
        mimeType: string;
        modifiedTime?: string;
        size?: string;
        webViewLink?: string;
        owners?: Array<{ displayName?: string; emailAddress?: string }>;
        capabilities?: { canReadRevisions?: boolean };
      }>;
    };

    const files = Array.isArray(driveJson.files) ? driveJson.files : [];
    const fileIds = files.map((f) => f.id);
    const trackedMap = new Set<string>();

    if (fileIds.length > 0) {
      const { data: trackedRows } = await adminClient
        .from('tracked_files')
        .select('google_file_id')
        .eq('user_id', user.id)
        .in('google_file_id', fileIds);

      if (Array.isArray(trackedRows)) {
        for (const row of trackedRows) {
          if (typeof row.google_file_id === 'string') {
            trackedMap.add(row.google_file_id);
          }
        }
      }
    }

    return jsonResponse(req, {
      files: files.map((f) => ({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        modifiedTime: f.modifiedTime ?? null,
        size: f.size ? Number(f.size) : null,
        webViewLink: f.webViewLink ?? null,
        owner: f.owners?.[0]?.displayName ?? f.owners?.[0]?.emailAddress ?? null,
        canReadRevisions: f.capabilities?.canReadRevisions ?? null,
        alreadyTracked: trackedMap.has(f.id)
      })),
      nextPageToken: driveJson.nextPageToken ?? null
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('drive-browse', handler));
}
