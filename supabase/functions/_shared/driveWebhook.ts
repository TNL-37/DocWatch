import { sha256Hex, timingSafeEqual } from './crypto.ts';

export interface DriveWebhookHeaders {
  channelId: string;
  resourceId: string;
  resourceState: string;
  channelToken: string;
  messageNumber: string;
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
