import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { sha256Hex, timingSafeEqual } from './crypto.ts';
import { getValidGoogleAccessToken } from './googleDrive.ts';
import { getSupabaseUrl } from './http.ts';

export const DEFAULT_WATCH_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_RENEW_LEAD_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_RETRY_COOLDOWN_MS = 60 * 60 * 1000;

export interface DriveWebhookHeaders {
  channelId: string;
  resourceId: string;
  resourceState: string;
  channelToken: string;
  messageNumber: string;
}

export interface WatchMaintenanceResult {
  registered: number;
  renewed: number;
  errors: number;
}

export function extractDriveWebhookHeaders(req: Request): DriveWebhookHeaders {
  return {
    channelId: (req.headers.get('x-goog-channel-id') ?? '').trim(),
    resourceId: (req.headers.get('x-goog-resource-id') ?? '').trim(),
    resourceState: (req.headers.get('x-goog-resource-state') ?? '').trim().toLowerCase(),
    channelToken: (req.headers.get('x-goog-channel-token') ?? '').trim(),
    messageNumber: (req.headers.get('x-goog-message-number') ?? '').trim()
  };
}

export async function verifyWebhookTokenHash(
  providedToken: string,
  expectedHashHex: string
): Promise<boolean> {
  if (!providedToken || !expectedHashHex) {
    return false;
  }
  const actualHash = (await sha256Hex(providedToken)).toLowerCase();
  return timingSafeEqual(actualHash, expectedHashHex.trim().toLowerCase());
}

export function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function getDriveWebhookAddress(): string {
  return `${getSupabaseUrl()}/functions/v1/drive-webhook`;
}

export function shouldRenewWatchChannel(
  expiresAtIso: string | null | undefined,
  nowMs = Date.now(),
  renewLeadMs = DEFAULT_RENEW_LEAD_MS
): boolean {
  if (!expiresAtIso) {
    return true;
  }
  const expMs = Date.parse(expiresAtIso);
  if (!Number.isFinite(expMs)) {
    return true;
  }
  return expMs - nowMs <= renewLeadMs;
}

export function isDriveWebhooksEnabled(): boolean {
  const raw = (Deno.env.get('ENABLE_DRIVE_WEBHOOKS') ?? '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') {
    return false;
  }
  return true;
}

function randomTokenHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function stopDriveWatchChannel(
  accessToken: string,
  googleChannelId: string,
  googleResourceId: string
): Promise<boolean> {
  if (!accessToken || !googleChannelId || !googleResourceId) {
    return false;
  }
  try {
    const res = await fetch('https://www.googleapis.com/drive/v3/channels/stop', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: googleChannelId,
        resourceId: googleResourceId
      })
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function registerDriveChangesWatch(
  adminClient: SupabaseClient,
  userId: string,
  accessToken: string,
  existingChannel?: { id: string; google_channel_id: string; google_resource_id: string | null } | null
): Promise<'registered' | 'renewed'> {
  const startRes = await fetch(
    'https://www.googleapis.com/drive/v3/changes/startPageToken?supportsAllDrives=true',
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!startRes.ok) {
    throw new Error(`startPageToken failed (HTTP ${startRes.status})`);
  }
  const startJson = (await startRes.json()) as { startPageToken?: string };
  const pageToken = (startJson.startPageToken ?? '').trim();
  if (!pageToken) {
    throw new Error('Google Drive returned empty startPageToken');
  }

  const channelUuid = crypto.randomUUID();
  const rawToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresMs = Date.now() + DEFAULT_WATCH_TTL_MS;
  const address = getDriveWebhookAddress();

  const watchRes = await fetch(
    `https://www.googleapis.com/drive/v3/changes/watch?pageToken=${encodeURIComponent(pageToken)}&includeItemsFromAllDrives=true&supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: channelUuid,
        type: 'web_hook',
        address,
        token: rawToken,
        expiration: String(expiresMs)
      })
    }
  );
  if (!watchRes.ok) {
    const errText = await watchRes.text().catch(() => '');
    throw new Error(`changes.watch failed (HTTP ${watchRes.status}): ${errText.slice(0, 140)}`);
  }

  const watchJson = (await watchRes.json()) as {
    resourceId?: string;
    expiration?: string;
  };
  const resolvedExpMs = watchJson.expiration ? Number(watchJson.expiration) : expiresMs;
  const expiresAtIso = new Date(
    Number.isFinite(resolvedExpMs) && resolvedExpMs > Date.now() ? resolvedExpMs : expiresMs
  ).toISOString();

  const { error: insertErr } = await adminClient.from('drive_watch_channels').insert({
    user_id: userId,
    channel_type: 'account_changes',
    google_channel_id: channelUuid,
    google_resource_id: watchJson.resourceId ?? null,
    page_token: pageToken,
    webhook_token_hash: tokenHash,
    expires_at: expiresAtIso,
    status: 'active'
  });
  if (insertErr) {
    if (watchJson.resourceId) {
      await stopDriveWatchChannel(accessToken, channelUuid, watchJson.resourceId);
    }
    throw new Error(`Could not save watch channel: ${insertErr.message}`);
  }

  if (existingChannel) {
    await adminClient
      .from('drive_watch_channels')
      .update({ status: 'renewed' })
      .eq('id', existingChannel.id);
    if (existingChannel.google_resource_id) {
      await stopDriveWatchChannel(
        accessToken,
        existingChannel.google_channel_id,
        existingChannel.google_resource_id
      );
    }
    return 'renewed';
  }

  return 'registered';
}

export async function maintainDriveWatchChannels(
  adminClient: SupabaseClient,
  maxPerRun = 5
): Promise<WatchMaintenanceResult> {
  if (!isDriveWebhooksEnabled()) {
    return { registered: 0, renewed: 0, errors: 0 };
  }

  const outcome: WatchMaintenanceResult = { registered: 0, renewed: 0, errors: 0 };
  const { data: activeFiles, error: filesErr } = await adminClient
    .from('tracked_files')
    .select('user_id')
    .eq('access_mode', 'oauth_drive')
    .eq('status', 'active')
    .limit(200);

  if (filesErr || !Array.isArray(activeFiles) || activeFiles.length === 0) {
    return outcome;
  }

  const userIds = Array.from(
    new Set(
      activeFiles
        .map((r) => String(r.user_id ?? '').trim())
        .filter((id) => id.length > 0)
    )
  );
  if (userIds.length === 0) {
    return outcome;
  }

  const { data: existingRows } = await adminClient
    .from('drive_watch_channels')
    .select('id, user_id, google_channel_id, google_resource_id, expires_at, status, created_at')
    .in('user_id', userIds)
    .in('status', ['active', 'failed'])
    .order('created_at', { ascending: false });

  const rows = Array.isArray(existingRows) ? existingRows : [];
  const activeByUser = new Map<
    string,
    { id: string; google_channel_id: string; google_resource_id: string | null; expires_at: string }
  >();
  const recentFailUsers = new Set<string>();
  const nowMs = Date.now();

  for (const row of rows) {
    const uid = String(row.user_id ?? '');
    if (row.status === 'active' && !activeByUser.has(uid)) {
      activeByUser.set(uid, {
        id: String(row.id),
        google_channel_id: String(row.google_channel_id),
        google_resource_id: row.google_resource_id ? String(row.google_resource_id) : null,
        expires_at: String(row.expires_at ?? '')
      });
    } else if (row.status === 'failed') {
      const createdMs = Date.parse(String(row.created_at ?? ''));
      if (Number.isFinite(createdMs) && nowMs - createdMs < DEFAULT_RETRY_COOLDOWN_MS) {
        recentFailUsers.add(uid);
      }
    }
  }

  let processed = 0;
  for (const userId of userIds) {
    if (processed >= maxPerRun) {
      break;
    }
    const existing = activeByUser.get(userId) ?? null;
    if (existing && !shouldRenewWatchChannel(existing.expires_at, nowMs)) {
      continue;
    }
    if (!existing && recentFailUsers.has(userId)) {
      continue;
    }

    processed += 1;
    try {
      const accessToken = await getValidGoogleAccessToken(adminClient, userId);
      if (!accessToken) {
        continue;
      }
      const action = await registerDriveChangesWatch(adminClient, userId, accessToken, existing);
      if (action === 'renewed') {
        outcome.renewed += 1;
      } else {
        outcome.registered += 1;
      }
    } catch (err) {
      outcome.errors += 1;
      console.warn(
        JSON.stringify({
          event: 'drive_watch_register_failed',
          userId,
          message: err instanceof Error ? err.message : 'Unknown error'
        })
      );
      if (!existing) {
        await adminClient.from('drive_watch_channels').insert({
          user_id: userId,
          channel_type: 'account_changes',
          google_channel_id: crypto.randomUUID(),
          webhook_token_hash: 'failed',
          expires_at: new Date(nowMs).toISOString(),
          status: 'failed'
        });
      }
    }
  }

  return outcome;
}
