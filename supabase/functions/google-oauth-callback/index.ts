import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { decryptSecret, encryptSecret, sha256Hex } from '../_shared/crypto.ts';
import { getGoogleDriveScopeMode, getGoogleOAuthConfig, hasAnyDriveScope } from '../_shared/googleOAuth.ts';
import {
  createAdminClient,
  getDefaultReturnUrl,
  redirectResponse,
  validateReturnUrl
} from '../_shared/http.ts';

interface ConsumedStateRow {
  user_id: string;
  code_verifier_encrypted: string;
  code_verifier_iv: string;
  return_to: string;
}

interface GoogleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GoogleUserInfo {
  sub?: string;
  email?: string;
}

function redirectWithResult(baseUrl: string, status: 'connected' | 'error', message?: string): Response {
  const target = new URL(baseUrl);
  target.searchParams.set('google', status);
  if (message) {
    target.searchParams.set('message', message.slice(0, 200));
  }
  return redirectResponse(target.toString());
}

Deno.serve(withRequestTelemetry('google-oauth-callback', async (req: Request) => {
  if (req.method !== 'GET') {
    return new Response('Method not allowed', { status: 405 });
  }

  const fallbackUrl = getDefaultReturnUrl();
  const reqUrl = new URL(req.url);
  const rawState = reqUrl.searchParams.get('state') ?? '';
  const code = reqUrl.searchParams.get('code') ?? '';
  const googleError = reqUrl.searchParams.get('error') ?? '';

  if (!rawState) {
    return redirectWithResult(fallbackUrl, 'error', 'Missing OAuth state parameter.');
  }

  try {
    const adminClient = createAdminClient();
    const stateHash = await sha256Hex(rawState);

    const { data: stateRows, error: consumeError } = await adminClient.rpc('consume_oauth_state', {
      p_state_hash: stateHash
    });

    const consumed: ConsumedStateRow | null = Array.isArray(stateRows)
      ? ((stateRows[0] as ConsumedStateRow | undefined) ?? null)
      : ((stateRows as ConsumedStateRow | null) ?? null);

    if (consumeError || !consumed) {
      return redirectWithResult(
        fallbackUrl,
        'error',
        'Google connection request expired or was already used. Please try again.'
      );
    }

    const safeReturn = validateReturnUrl(consumed.return_to);

    if (googleError) {
      return redirectWithResult(
        safeReturn,
        'error',
        googleError === 'access_denied'
          ? 'Google Drive access was cancelled.'
          : `Google returned an error: ${googleError}`
      );
    }

    if (!code) {
      return redirectWithResult(safeReturn, 'error', 'Missing authorization code from Google.');
    }

    const codeVerifier = await decryptSecret(
      consumed.code_verifier_encrypted,
      consumed.code_verifier_iv
    );

    const { clientId, clientSecret, redirectUri } = getGoogleOAuthConfig();

    const tokenBody = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString()
    });

    const tokenData = (await tokenRes.json()) as GoogleTokenResponse;
    if (!tokenRes.ok || !tokenData.access_token) {
      return redirectWithResult(
        safeReturn,
        'error',
        tokenData.error_description ?? tokenData.error ?? 'Failed to exchange Google code.'
      );
    }

    const grantedScopes = (tokenData.scope ?? '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const hasDriveReadonly = hasAnyDriveScope(grantedScopes);

    const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    const userInfo: GoogleUserInfo = userInfoRes.ok
      ? ((await userInfoRes.json()) as GoogleUserInfo)
      : {};

    if (!hasDriveReadonly) {
      await adminClient.from('google_connections').upsert(
        {
          user_id: consumed.user_id,
          google_sub: userInfo.sub ?? null,
          google_email: userInfo.email ?? null,
          scopes: grantedScopes,
          status: 'needs_reauth',
          has_drive_readonly: false,
          last_error:
            getGoogleDriveScopeMode() === 'file'
              ? 'Google Drive file permission was not granted on the consent screen.'
              : 'Read-only Google Drive permission was not checked on Google consent screen.'
        },
        { onConflict: 'user_id' }
      );
      return redirectWithResult(
        safeReturn,
        'error',
        getGoogleDriveScopeMode() === 'file'
          ? 'Please approve Google Drive access when connecting so DocWatch can watch the files you select in Google Picker.'
          : 'Please allow the "See and download all your Google Drive files" checkbox when connecting.'
      );
    }

    if (!tokenData.refresh_token) {
      const { data: existingRows } = await adminClient.rpc('get_google_tokens', {
        p_user_id: consumed.user_id
      });
      const hasExisting = Array.isArray(existingRows) ? existingRows.length > 0 : Boolean(existingRows);
      if (!hasExisting) {
        return redirectWithResult(
          safeReturn,
          'error',
          'Google did not return offline access. Please reconnect and approve the prompt.'
        );
      }
    }

    const encryptedAccess = await encryptSecret(tokenData.access_token);
    const encryptedRefresh = tokenData.refresh_token
      ? await encryptSecret(tokenData.refresh_token)
      : null;

    const expiresInSeconds =
      typeof tokenData.expires_in === 'number' && tokenData.expires_in > 0
        ? tokenData.expires_in
        : 3600;
    const accessExpiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    const { error: tokenSaveError } = await adminClient.rpc('upsert_google_tokens', {
      p_user_id: consumed.user_id,
      p_encrypted_refresh_token: encryptedRefresh ? encryptedRefresh.ciphertext : null,
      p_refresh_token_iv: encryptedRefresh ? encryptedRefresh.iv : null,
      p_encrypted_access_token: encryptedAccess.ciphertext,
      p_access_token_iv: encryptedAccess.iv,
      p_access_token_expires_at: accessExpiresAt,
      p_encryption_key_version: 1
    });

    if (tokenSaveError) {
      return redirectWithResult(safeReturn, 'error', 'Failed to store encrypted Google credentials.');
    }

    const { error: connError } = await adminClient.from('google_connections').upsert(
      {
        user_id: consumed.user_id,
        google_sub: userInfo.sub ?? null,
        google_email: userInfo.email ?? null,
        scopes: grantedScopes,
        status: 'connected',
        has_drive_readonly: true,
        last_error: null,
        connected_at: new Date().toISOString()
      },
      { onConflict: 'user_id' }
    );

    if (connError) {
      return redirectWithResult(safeReturn, 'error', 'Connected tokens saved, but status update failed.');
    }

    return redirectWithResult(safeReturn, 'connected');
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected callback error.';
    return redirectWithResult(fallbackUrl, 'error', message);
  }
}));
