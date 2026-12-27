const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Bytes(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return new Uint8Array(digest);
}

export async function sha256Hex(value: string): Promise<string> {
  const bytes = await sha256Bytes(value);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function createPkceChallenge(verifier: string): Promise<string> {
  const bytes = await sha256Bytes(verifier);
  return bytesToBase64Url(bytes);
}

async function importEncryptionKey(): Promise<CryptoKey> {
  const raw = (Deno.env.get('TOKEN_ENCRYPTION_KEY') ?? '').trim();
  if (!raw) {
    throw new Error('TOKEN_ENCRYPTION_KEY is missing.');
  }

  let keyBytes: Uint8Array<ArrayBuffer>;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    keyBytes = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      keyBytes[i] = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    }
  } else {
    keyBytes = base64ToBytes(raw);
  }

  if (keyBytes.byteLength !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.');
  }

  return await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt'
  ]);
}

export interface EncryptedValue {
  ciphertext: string;
  iv: string;
}

export async function encryptSecret(plaintext: string): Promise<EncryptedValue> {
  const key = await importEncryptionKey();
  const ivBytes = new Uint8Array(12);
  crypto.getRandomValues(ivBytes);
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBytes },
    key,
    encoder.encode(plaintext)
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
    iv: bytesToBase64(ivBytes)
  };
}

export async function decryptSecret(ciphertext: string, iv: string): Promise<string> {
  const key = await importEncryptionKey();
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(iv) },
    key,
    base64ToBytes(ciphertext)
  );
  return decoder.decode(plainBuffer);
}

export function timingSafeEqual(a: string, b: string): boolean {
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let mismatch = bytesA.length ^ bytesB.length;
  for (let i = 0; i < maxLen; i += 1) {
    mismatch |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return mismatch === 0;
}
