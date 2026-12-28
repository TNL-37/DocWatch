import { assertEquals } from 'jsr:@std/assert@1';
import { sha256Hex } from './crypto.ts';
import {
  extractDriveWebhookHeaders,
  isDriveWebhooksEnabled,
  isUuidLike,
  shouldRenewWatchChannel,
  verifyWebhookTokenHash
} from './driveWebhook.ts';

Deno.test('extractDriveWebhookHeaders normalizes Google push headers', () => {
  const req = new Request('https://example.com/functions/v1/drive-webhook', {
    method: 'POST',
    headers: {
      'x-goog-channel-id': ' 11111111-1111-4111-8111-111111111111 ',
      'x-goog-resource-id': ' res-123 ',
      'x-goog-resource-state': 'UPDATE',
      'x-goog-channel-token': ' secret-tok ',
      'x-goog-message-number': '4'
    }
  });
  const h = extractDriveWebhookHeaders(req);
  assertEquals(h.channelId, '11111111-1111-4111-8111-111111111111');
  assertEquals(h.resourceId, 'res-123');
  assertEquals(h.resourceState, 'update');
  assertEquals(h.channelToken, 'secret-tok');
  assertEquals(h.messageNumber, '4');
});

Deno.test('verifyWebhookTokenHash validates SHA-256 token match safely', async () => {
  const hash = await sha256Hex('my-channel-token');
  assertEquals(await verifyWebhookTokenHash('my-channel-token', hash), true);
  assertEquals(await verifyWebhookTokenHash('wrong-token', hash), false);
  assertEquals(await verifyWebhookTokenHash('', hash), false);
  assertEquals(isUuidLike('11111111-1111-4111-8111-111111111111'), true);
  assertEquals(isUuidLike('not-a-uuid'), false);
});

Deno.test('shouldRenewWatchChannel and ENABLE_DRIVE_WEBHOOKS behave cleanly', () => {
  const now = 1_000_000_000_000;
  const twoHoursLater = new Date(now + 2 * 60 * 60 * 1000).toISOString();
  const twelveHoursLater = new Date(now + 12 * 60 * 60 * 1000).toISOString();
  assertEquals(shouldRenewWatchChannel(twoHoursLater, now), true);
  assertEquals(shouldRenewWatchChannel(twelveHoursLater, now), false);
  assertEquals(shouldRenewWatchChannel(null, now), true);
  assertEquals(shouldRenewWatchChannel('bad-date', now), true);

  const prev = Deno.env.get('ENABLE_DRIVE_WEBHOOKS');
  try {
    Deno.env.delete('ENABLE_DRIVE_WEBHOOKS');
    assertEquals(isDriveWebhooksEnabled(), true);
    Deno.env.set('ENABLE_DRIVE_WEBHOOKS', 'false');
    assertEquals(isDriveWebhooksEnabled(), false);
  } finally {
    if (prev === undefined) Deno.env.delete('ENABLE_DRIVE_WEBHOOKS');
    else Deno.env.set('ENABLE_DRIVE_WEBHOOKS', prev);
  }
});
