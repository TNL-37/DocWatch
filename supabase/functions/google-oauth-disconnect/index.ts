import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { decryptSecret } from '../_shared/crypto.ts';
import { stopDriveWatchChannel } from '../_shared/driveWebhook.ts';
import { revokeGoogleToken } from '../_shared/googleOAuth.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';

interface TokenRow {
  encrypted_refresh_token: string;
  refresh_token_iv: string;
  encrypted_access_token: string | null;
  access_token_iv: string | null;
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

    const { data: tokenRows } = await adminClient.rpc('get_google_tokens', {
      p_user_id: user.id
    });

    const row: TokenRow | null = Array.isArray(tokenRows)
      ? ((tokenRows[0] as TokenRow | undefined) ?? null)
      : ((tokenRows as TokenRow | null) ?? null);

    const { data: activeChannels } = await adminClient
      .from('drive_watch_channels')
      .select('google_channel_id, google_resource_id')
      .eq('user_id', user.id)
      .eq('status', 'active');

    if (row) {
      try {
        if (row.encrypted_access_token && row.access_token_iv && Array.isArray(activeChannels)) {
          const accessToken = await decryptSecret(row.encrypted_access_token, row.access_token_iv);
          for (const ch of activeChannels) {
            if (ch.google_channel_id && ch.google_resource_id) {
              await stopDriveWatchChannel(
                accessToken,
                String(ch.google_channel_id),
                String(ch.google_resource_id)
              );
            }
          }
        }
      } catch {
        // Ignore stop errors during disconnect
      }
      try {
        const refreshToken = await decryptSecret(row.encrypted_refresh_token, row.refresh_token_iv);
        await revokeGoogleToken(refreshToken);
      } catch {
        // Proceed with local cleanup even if Google token was already revoked
      }
    }

    await adminClient
      .from('drive_watch_channels')
      .update({ status: 'stopped' })
      .eq('user_id', user.id)
      .eq('status', 'active');

    await adminClient.rpc('delete_google_tokens', { p_user_id: user.id });

    await adminClient.from('google_connections').upsert(
      {
        user_id: user.id,
        google_sub: null,
        google_email: null,
        scopes: [],
        status: 'disconnected',
        has_drive_readonly: false,
        last_error: null,
        connected_at: null
      },
      { onConflict: 'user_id' }
    );

    return jsonResponse(req, { ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('google-oauth-disconnect', handler));
}
