import { withRequestTelemetry } from '../_shared/telemetry.ts';
import {
  extractDriveWebhookHeaders,
  isUuidLike,
  verifyWebhookTokenHash
} from '../_shared/driveWebhook.ts';
import { createAdminClient } from '../_shared/http.ts';

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed.' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const headers = extractDriveWebhookHeaders(req);
  if (!headers.channelId || !isUuidLike(headers.channelId) || !headers.channelToken) {
    return new Response(JSON.stringify({ error: 'Invalid or missing webhook headers.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  try {
    const adminClient = createAdminClient();
    const { data: channel, error: chErr } = await adminClient
      .from('drive_watch_channels')
      .select('id, user_id, google_channel_id, google_resource_id, webhook_token_hash, expires_at, status')
      .eq('google_channel_id', headers.channelId)
      .maybeSingle();

    if (chErr || !channel) {
      return new Response(JSON.stringify({ error: 'Unknown watch channel.' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const tokenValid = await verifyWebhookTokenHash(
      headers.channelToken,
      String(channel.webhook_token_hash ?? '')
    );
    if (!tokenValid) {
      return new Response(JSON.stringify({ error: 'Invalid webhook token.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const nowIso = new Date().toISOString();
    const expiresAtMs = Date.parse(String(channel.expires_at ?? ''));
    const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= Date.now();

    if (channel.status !== 'active' || expired) {
      await adminClient
        .from('drive_watch_channels')
        .update({
          status: expired ? 'expired' : channel.status,
          last_notification_at: nowIso
        })
        .eq('id', channel.id);

      return new Response(JSON.stringify({ ok: true, ignored: 'channel_inactive' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    await adminClient
      .from('drive_watch_channels')
      .update({
        google_resource_id: headers.resourceId || channel.google_resource_id || null,
        last_notification_at: nowIso
      })
      .eq('id', channel.id);

    if (headers.resourceState === 'sync') {
      return new Response(JSON.stringify({ ok: true, state: 'sync' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    const { data: files } = await adminClient
      .from('tracked_files')
      .select('id')
      .eq('user_id', channel.user_id)
      .eq('access_mode', 'oauth_drive')
      .eq('status', 'active')
      .limit(25);

    let queued = 0;
    const dedupeBucket = Math.floor(Date.now() / 60_000);
    for (const row of Array.isArray(files) ? files : []) {
      const fid = String(row.id ?? '');
      if (!fid) continue;
      await adminClient.rpc('enqueue_sync_job', {
        p_user_id: channel.user_id,
        p_file_id: fid,
        p_job_type: 'sync_file',
        p_dedupe_key: `webhook:${fid}:${dedupeBucket}`,
        p_payload: {
          origin: 'webhook',
          channelId: channel.google_channel_id,
          messageNumber: headers.messageNumber || null
        },
        p_run_after: nowIso
      });
      queued += 1;
    }

    return new Response(
      JSON.stringify({ ok: true, state: headers.resourceState || 'change', queued }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Webhook error.' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('drive-webhook', handler));
}
