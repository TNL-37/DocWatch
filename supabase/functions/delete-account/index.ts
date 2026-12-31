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

async function listUserStoragePaths(
  adminClient: ReturnType<typeof createAdminClient>,
  prefix: string
): Promise<string[]> {
  const paths: string[] = [];
  const { data, error } = await adminClient.storage
    .from('tracked-files')
    .list(prefix, { limit: 1000 });
  if (error || !Array.isArray(data)) {
    return paths;
  }
  for (const item of data) {
    if (!item?.name) continue;
    const fullPath = `${prefix}/${item.name}`;
    if (item.id === null) {
      const nested = await listUserStoragePaths(adminClient, fullPath);
      paths.push(...nested);
    } else {
      paths.push(fullPath);
    }
  }
  return paths;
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

    let body: unknown = null;
    try {
      body = await req.json();
    } catch {
      body = null;
    }
    const confirm =
      typeof body === 'object' && body !== null && 'confirm' in body
        ? String((body as { confirm: unknown }).confirm ?? '')
        : '';
    if (confirm !== 'DELETE') {
      return jsonResponse(
        req,
        { error: 'Please send { "confirm": "DELETE" } to permanently delete your account.' },
        400
      );
    }

    // 1. Best-effort stop Drive watch channels and revoke Google OAuth token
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
        // Proceed with deletion even if stopping channels fails
      }
      try {
        const refreshToken = await decryptSecret(row.encrypted_refresh_token, row.refresh_token_iv);
        await revokeGoogleToken(refreshToken);
      } catch {
        // Proceed with deletion even if Google token was already revoked
      }
    }

    // 2. Remove all objects stored under this user's prefix in tracked-files
    try {
      const userPaths = await listUserStoragePaths(adminClient, user.id);
      for (let i = 0; i < userPaths.length; i += 100) {
        const chunk = userPaths.slice(i, i + 100);
        if (chunk.length > 0) {
          await adminClient.storage.from('tracked-files').remove(chunk);
        }
      }
    } catch {
      // Proceed to delete auth user even if bucket is empty or partially cleaned
    }

    // 3. Delete auth user (cascades through profiles, tracked_files, tokens, and watch channels)
    const { error: deleteErr } = await adminClient.auth.admin.deleteUser(user.id);
    if (deleteErr) {
      return jsonResponse(req, { error: deleteErr.message || 'Could not delete account.' }, 500);
    }

    return jsonResponse(req, { ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('delete-account', handler));
}
