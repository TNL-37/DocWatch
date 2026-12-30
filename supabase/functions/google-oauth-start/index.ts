import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { createPkceChallenge, encryptSecret, randomBase64Url, sha256Hex } from '../_shared/crypto.ts';
import { getGoogleDriveScopeMode, getGoogleOAuthConfig, getGoogleScopes } from '../_shared/googleOAuth.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser,
  validateOrigin
} from '../_shared/http.ts';

function safeReturnPath(candidate: unknown): string {
  if (candidate === '/' || candidate === '/settings') {
    return candidate;
  }
  return '/settings';
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed.' }, 405);
  }

  try {
    const adminClient = createAdminClient();
    const { user, error } = await requireAuthenticatedUser(req, adminClient);
    if (!user || error) {
      return jsonResponse(req, { error: error ?? 'Unauthorized.' }, 401);
    }

    let body: { origin?: unknown; returnTo?: unknown } = {};
    try {
      const parsed: unknown = await req.json();
      if (typeof parsed === 'object' && parsed !== null) {
        body = parsed as { origin?: unknown; returnTo?: unknown };
      }
    } catch {
      body = {};
    }

    const headerOrigin = req.headers.get('origin');
    const originCandidate =
      typeof body.origin === 'string' && body.origin.trim() ? body.origin : headerOrigin;
    const safeOrigin = validateOrigin(originCandidate);
    const returnUrl = `${safeOrigin}${safeReturnPath(body.returnTo)}`;

    const { clientId, redirectUri } = getGoogleOAuthConfig();

    const rawState = randomBase64Url(32);
    const stateHash = await sha256Hex(rawState);
    const codeVerifier = randomBase64Url(48);
    const codeChallenge = await createPkceChallenge(codeVerifier);
    const encryptedVerifier = await encryptSecret(codeVerifier);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const { error: storeError } = await adminClient.rpc('store_oauth_state', {
      p_user_id: user.id,
      p_state_hash: stateHash,
      p_code_verifier_encrypted: encryptedVerifier.ciphertext,
      p_code_verifier_iv: encryptedVerifier.iv,
      p_return_to: returnUrl,
      p_expires_at: expiresAt
    });

    if (storeError) {
      return jsonResponse(req, { error: `Could not start Google link: ${storeError.message}` }, 500);
    }

    const authParams = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: getGoogleScopes().join(' '),
      access_type: 'offline',
      include_granted_scopes: getGoogleDriveScopeMode() === 'file' ? 'false' : 'true',
      prompt: 'consent select_account',
      state: rawState,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256'
    });

    return jsonResponse(req, {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('google-oauth-start', handler));
}
