import { withRequestTelemetry } from '../_shared/telemetry.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';
import { isVapidConfigured, sendPushToUser } from '../_shared/webPush.ts';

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

    if (!isVapidConfigured()) {
      return jsonResponse(req, { error: 'Server push keys are not configured yet.' }, 500);
    }

    const result = await sendPushToUser(adminClient, user.id, {
      title: 'DocWatch notifications are active',
      body: 'Alerts will appear using your device notification style whenever watched files or rules change.',
      url: '/settings',
      tag: 'docwatch-test'
    });

    return jsonResponse(req, result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('push-test', handler));
}
