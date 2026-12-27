import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { bytesToBase64Url } from './crypto.ts';

const encoder = new TextEncoder();

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

interface PushSubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth_key: string;
}

function decodeBase64Flexible(value: string): Uint8Array {
  const cleaned = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + '='.repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) {
    total += p.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, toArrayBuffer(data));
  return new Uint8Array(sig);
}

async function hkdfExpandSingle(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const input = concatBytes([info, new Uint8Array([1])]);
  const full = await hmacSha256(prk, input);
  return full.slice(0, length);
}

async function createVapidJwt(
  audience: string,
  subject: string,
  publicKeyB64Url: string,
  privateKeyDB64Url: string
): Promise<string> {
  const pubRaw = decodeBase64Flexible(publicKeyB64Url);
  if (pubRaw.byteLength !== 65 || pubRaw[0] !== 4) {
    throw new Error('VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 key.');
  }
  const x = bytesToBase64Url(pubRaw.slice(1, 33));
  const y = bytesToBase64Url(pubRaw.slice(33, 65));

  const signingKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      d: privateKeyDB64Url.trim(),
      ext: true
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const headerB64 = bytesToBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const payloadB64 = bytesToBase64Url(
    encoder.encode(JSON.stringify({ aud: audience, exp, sub: subject }))
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    toArrayBuffer(encoder.encode(signingInput))
  );
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

async function encryptWebPushPayload(
  uaPublicKeyB64: string,
  authSecretB64: string,
  payloadText: string
): Promise<Uint8Array> {
  const uaPublic = decodeBase64Flexible(uaPublicKeyB64);
  const authSecret = decodeBase64Flexible(authSecretB64);
  if (uaPublic.byteLength !== 65 || authSecret.byteLength !== 16) {
    throw new Error('Invalid push subscription encryption keys.');
  }

  const uaCryptoKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublic),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeyPair.publicKey));
  const ecdhBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaCryptoKey },
    asKeyPair.privateKey,
    256
  );
  const ecdhSecret = new Uint8Array(ecdhBits);

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  const prkKey = await hmacSha256(authSecret, ecdhSecret);
  const keyInfo = concatBytes([encoder.encode('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = await hkdfExpandSingle(prkKey, keyInfo, 32);

  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpandSingle(prk, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpandSingle(prk, encoder.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );

  const plaintext = encoder.encode(payloadText);
  const padded = concatBytes([plaintext, new Uint8Array([2])]);

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(nonce) },
      aesKey,
      toArrayBuffer(padded)
    )
  );

  const header = new Uint8Array(21 + asPublic.byteLength);
  header.set(salt, 0);
  const view = new DataView(header.buffer);
  view.setUint32(16, 4096, false);
  header[20] = asPublic.byteLength;
  header.set(asPublic, 21);

  return concatBytes([header, ciphertext]);
}

export function isVapidConfigured(): boolean {
  const pub = (Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim();
  const priv = (Deno.env.get('VAPID_PRIVATE_KEY') ?? '').trim();
  return pub.length > 0 && priv.length > 0;
}

export async function sendPushToUser(
  adminClient: SupabaseClient,
  userId: string,
  payload: PushPayload
): Promise<{ sent: number; failed: number; deactivated: number; skippedReason?: string }> {
  const pub = (Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim();
  const priv = (Deno.env.get('VAPID_PRIVATE_KEY') ?? '').trim();
  const subject = (Deno.env.get('VAPID_SUBJECT') ?? 'https://github.com/TNL-37/DocWatch').trim();

  if (!pub || !priv) {
    return { sent: 0, failed: 0, deactivated: 0, skippedReason: 'VAPID keys are not configured.' };
  }

  const { data: subs, error } = await adminClient
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth_key')
    .eq('user_id', userId)
    .eq('active', true);

  if (error || !Array.isArray(subs) || subs.length === 0) {
    return { sent: 0, failed: 0, deactivated: 0, skippedReason: 'No active device subscriptions.' };
  }

  const bodyJson = JSON.stringify({
    title: payload.title.slice(0, 100),
    body: payload.body.slice(0, 240),
    url: payload.url || '/',
    tag: payload.tag || 'docwatch-update'
  });

  let sent = 0;
  let failed = 0;
  let deactivated = 0;

  for (const raw of subs) {
    const sub = raw as PushSubRow;
    try {
      const origin = new URL(sub.endpoint).origin;
      const jwt = await createVapidJwt(origin, subject, pub, priv);
      const encryptedBody = await encryptWebPushPayload(sub.p256dh, sub.auth_key, bodyJson);

      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          TTL: '86400',
          Urgency: 'high',
          Authorization: `vapid t=${jwt}, k=${pub}`
        },
        body: toArrayBuffer(encryptedBody)
      });

      if (res.status >= 200 && res.status < 300) {
        sent += 1;
        await adminClient
          .from('push_subscriptions')
          .update({ last_sent_at: new Date().toISOString() })
          .eq('id', sub.id);
      } else if (res.status === 404 || res.status === 410) {
        deactivated += 1;
        await adminClient
          .from('push_subscriptions')
          .update({ active: false })
          .eq('id', sub.id);
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }

  return { sent, failed, deactivated };
}
