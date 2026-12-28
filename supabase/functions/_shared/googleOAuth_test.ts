import { assertEquals } from 'jsr:@std/assert@1';
import {
  DRIVE_FILE_SCOPE,
  DRIVE_READONLY_SCOPE,
  getGoogleDriveScopeMode,
  getGoogleScopes,
  getRequestedDriveScope,
  hasAnyDriveScope
} from './googleOAuth.ts';

Deno.test('googleOAuth scope mode defaults to readonly and supports drive.file', () => {
  const prev = Deno.env.get('GOOGLE_DRIVE_SCOPE_MODE');
  try {
    Deno.env.delete('GOOGLE_DRIVE_SCOPE_MODE');
    assertEquals(getGoogleDriveScopeMode(), 'readonly');
    assertEquals(getRequestedDriveScope(), DRIVE_READONLY_SCOPE);
    assertEquals(getGoogleScopes().includes(DRIVE_READONLY_SCOPE), true);

    Deno.env.set('GOOGLE_DRIVE_SCOPE_MODE', 'file');
    assertEquals(getGoogleDriveScopeMode(), 'file');
    assertEquals(getRequestedDriveScope(), DRIVE_FILE_SCOPE);
    assertEquals(getGoogleScopes().includes(DRIVE_FILE_SCOPE), true);

    Deno.env.set('GOOGLE_DRIVE_SCOPE_MODE', 'drive.file');
    assertEquals(getGoogleDriveScopeMode(), 'file');
  } finally {
    if (prev === undefined) Deno.env.delete('GOOGLE_DRIVE_SCOPE_MODE');
    else Deno.env.set('GOOGLE_DRIVE_SCOPE_MODE', prev);
  }
});

Deno.test('hasAnyDriveScope accepts either drive.readonly or drive.file', () => {
  assertEquals(hasAnyDriveScope(['openid', 'email']), false);
  assertEquals(hasAnyDriveScope(['openid', DRIVE_READONLY_SCOPE]), true);
  assertEquals(hasAnyDriveScope(['openid', DRIVE_FILE_SCOPE]), true);
});
