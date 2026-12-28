import { getSupabaseUrl } from './http.ts';

export const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export type GoogleDriveScopeMode = 'readonly' | 'file';

export function getGoogleDriveScopeMode(): GoogleDriveScopeMode {
  const raw = (Deno.env.get('GOOGLE_DRIVE_SCOPE_MODE') ?? '').trim().toLowerCase();
  if (raw === 'file' || raw === 'drive.file') {
    return 'file';
  }
  return 'readonly';
}

export function getRequestedDriveScope(mode: GoogleDriveScopeMode = getGoogleDriveScopeMode()): string {
  return mode === 'file' ? DRIVE_FILE_SCOPE : DRIVE_READONLY_SCOPE;
}

export function getGoogleScopes(mode: GoogleDriveScopeMode = getGoogleDriveScopeMode()): string[] {
  return ['openid', 'email', 'profile', getRequestedDriveScope(mode)];
}

export function hasAnyDriveScope(grantedScopes: string[]): boolean {
  return grantedScopes.includes(DRIVE_READONLY_SCOPE) || grantedScopes.includes(DRIVE_FILE_SCOPE);
}

export const GOOGLE_SCOPES = ['openid', 'email', 'profile', DRIVE_READONLY_SCOPE];

export function getGoogleOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = (Deno.env.get('GOOGLE_CLIENT_ID') ?? '').trim();
  const clientSecret = (Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth server secrets are missing.');
  }
  const redirectUri = `${getSupabaseUrl()}/functions/v1/google-oauth-callback`;
  return { clientId, clientSecret, redirectUri };
}

export async function revokeGoogleToken(token: string): Promise<void> {
  const body = new URLSearchParams({ token });
  await fetch('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString()
  });
}
