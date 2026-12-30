import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { getValidGoogleAccessToken } from '../_shared/googleDrive.ts';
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

    const accessToken = await getValidGoogleAccessToken(adminClient, user.id);
    if (!accessToken) {
      return jsonResponse(
        req,
        { error: 'Connect Google Drive first to open the Google Picker.' },
        400
      );
    }

    return jsonResponse(req, {
      accessToken,
      appId: (Deno.env.get('GOOGLE_CLOUD_PROJECT_NUMBER') ?? '').trim() || null
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('google-picker-token', handler));
}
