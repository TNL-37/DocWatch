/**
 * Builds and parses client-side base64url-encoded snapshot deep links (`/?share=...`).
 * These links have no server-side token, signature, expiry, or revocation;
 * treat decoded fields strictly as unverified preview hints, not authenticated sharing.
 */
export interface ShareSnapshotPayload {
  fileId: string;
  title: string;
  version: number;
  summary?: string;
}

function toBase64Url(json: string): string {
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): string | null {
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function encodeReadOnlyShareToken(payload: ShareSnapshotPayload): string {
  const normalized: ShareSnapshotPayload = {
    fileId: payload.fileId.trim(),
    title: payload.title.trim().slice(0, 140),
    version: Math.max(1, Math.floor(payload.version)),
    summary: payload.summary ? payload.summary.trim().slice(0, 280) : undefined
  };
  return toBase64Url(JSON.stringify(normalized));
}

export function decodeReadOnlyShareToken(token: string): ShareSnapshotPayload | null {
  const clean = token.trim();
  if (!clean || clean.length > 4000) {
    return null;
  }
  const decoded = fromBase64Url(clean);
  if (!decoded) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed !== 'object' || parsed === null) {
      return null;
    }
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.fileId !== 'string' ||
      !obj.fileId.trim() ||
      typeof obj.title !== 'string' ||
      !obj.title.trim() ||
      typeof obj.version !== 'number' ||
      !Number.isFinite(obj.version) ||
      obj.version < 1
    ) {
      return null;
    }
    return {
      fileId: obj.fileId.trim(),
      title: obj.title.trim(),
      version: Math.floor(obj.version),
      summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined
    };
  } catch {
    return null;
  }
}

export function buildReadOnlyShareUrl(origin: string, payload: ShareSnapshotPayload): string {
  const base = origin.replace(/\/+$/, '');
  const token = encodeReadOnlyShareToken(payload);
  return `${base}/?share=${encodeURIComponent(token)}`;
}
