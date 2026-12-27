export interface Profile {
  id: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
  timezone: string;
  created_at: string;
}

export type GoogleConnectionStatus = 'connected' | 'needs_reauth' | 'disconnected';

export interface GoogleConnection {
  user_id: string;
  google_email: string | null;
  scopes: string[];
  status: GoogleConnectionStatus;
  has_drive_readonly: boolean;
  last_error: string | null;
  connected_at: string | null;
  updated_at: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function parseProfile(raw: unknown): Profile | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') {
    return null;
  }
  return {
    id: raw.id,
    email: nullableString(raw.email),
    full_name: nullableString(raw.full_name),
    avatar_url: nullableString(raw.avatar_url),
    timezone: typeof raw.timezone === 'string' ? raw.timezone : 'Asia/Kolkata',
    created_at: typeof raw.created_at === 'string' ? raw.created_at : ''
  };
}

function parseConnectionStatus(value: unknown): GoogleConnectionStatus {
  if (value === 'connected' || value === 'needs_reauth' || value === 'disconnected') {
    return value;
  }
  return 'disconnected';
}

export function parseGoogleConnection(raw: unknown): GoogleConnection | null {
  if (!isRecord(raw) || typeof raw.user_id !== 'string') {
    return null;
  }
  const scopesRaw = Array.isArray(raw.scopes) ? raw.scopes : [];
  const scopes = scopesRaw.filter((item): item is string => typeof item === 'string');

  return {
    user_id: raw.user_id,
    google_email: nullableString(raw.google_email),
    scopes,
    status: parseConnectionStatus(raw.status),
    has_drive_readonly: raw.has_drive_readonly === true,
    last_error: nullableString(raw.last_error),
    connected_at: nullableString(raw.connected_at),
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : ''
  };
}
