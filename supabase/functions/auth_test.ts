import { assertEquals } from 'jsr:@std/assert@1';

Deno.env.set('DOCWATCH_DISABLE_SERVE', '1');
Deno.env.set('SUPABASE_URL', 'https://example.supabase.co');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'test-service-role-key-not-real');
Deno.env.set('WORKER_SHARED_SECRET', 'test-worker-secret-not-real');

type HandlerFn = (req: Request) => Promise<Response>;

const userFacingFunctions = [
  'delete-account',
  'drive-browse',
  'files-add-link',
  'files-get-diff',
  'files-remove',
  'files-sync-now',
  'files-upload-commit',
  'google-oauth-disconnect',
  'google-oauth-start',
  'push-test',
  'share-create',
  'share-revoke'
];

Deno.test('user-facing edge functions reject missing, empty, and invalid bearer tokens with 401', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input: string | URL | Request, _init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/auth/v1/user')) {
      return Promise.resolve(
        new Response(JSON.stringify({ message: 'Invalid JWT' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    }
    return Promise.reject(new Error(`Unexpected network call in auth test: ${url}`));
  };

  try {
    for (const fn of userFacingFunctions) {
      const mod = (await import(`./${fn}/index.ts`)) as { handler: HandlerFn };
      const url = `https://example.supabase.co/functions/v1/${fn}`;

      // OPTIONS preflight
      const optRes = await mod.handler(new Request(url, { method: 'OPTIONS' }));
      assertEquals(optRes.status, 204, `${fn} OPTIONS`);

      // Wrong method
      const getRes = await mod.handler(new Request(url, { method: 'GET' }));
      assertEquals(getRes.status, 405, `${fn} GET`);

      // Missing Authorization header
      const noAuth = await mod.handler(
        new Request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        })
      );
      assertEquals(noAuth.status, 401, `${fn} missing auth`);

      // Empty Bearer token
      const emptyAuth = await mod.handler(
        new Request(url, {
          method: 'POST',
          headers: { Authorization: 'Bearer ', 'Content-Type': 'application/json' },
          body: '{}'
        })
      );
      assertEquals(emptyAuth.status, 401, `${fn} empty bearer`);

      // Invalid JWT
      const badAuth = await mod.handler(
        new Request(url, {
          method: 'POST',
          headers: { Authorization: 'Bearer invalid.jwt.token', 'Content-Type': 'application/json' },
          body: '{}'
        })
      );
      assertEquals(badAuth.status, 401, `${fn} invalid jwt`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

Deno.test('sync-worker enforces POST and exact x-worker-secret', async () => {
  const mod = (await import('./sync-worker/index.ts')) as { handler: HandlerFn };
  const url = 'https://example.supabase.co/functions/v1/sync-worker';

  const getRes = await mod.handler(new Request(url, { method: 'GET' }));
  assertEquals(getRes.status, 405);

  const missingSecret = await mod.handler(new Request(url, { method: 'POST', body: '{}' }));
  assertEquals(missingSecret.status, 401);

  const wrongSecret = await mod.handler(
    new Request(url, {
      method: 'POST',
      headers: { 'x-worker-secret': 'wrong-secret' },
      body: '{}'
    })
  );
  assertEquals(wrongSecret.status, 401);

  Deno.env.set('WORKER_SHARED_SECRET', '');
  try {
    const emptyExpected = await mod.handler(
      new Request(url, {
        method: 'POST',
        headers: { 'x-worker-secret': 'test-worker-secret-not-real' },
        body: '{}'
      })
    );
    assertEquals(emptyExpected.status, 401);
  } finally {
    Deno.env.set('WORKER_SHARED_SECRET', 'test-worker-secret-not-real');
  }
});
