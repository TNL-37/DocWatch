import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import {
  buildRequestMetric,
  buildWorkerSummaryMetric,
  withRequestTelemetry
} from './telemetry.ts';

Deno.test('buildWorkerSummaryMetric tallies checked, skipped, and error counts', () => {
  const m = buildWorkerSummaryMetric({
    startedAtMs: Date.now() - 250,
    checked: 3,
    aiBatchesProcessed: 2,
    results: [
      { status: 'updated' },
      { status: 'unchanged' },
      { status: 'error' }
    ],
    aiResults: [{ status: 'completed' }, { status: 'skipped' }]
  });

  assertEquals(m.event, 'sync_worker_run');
  assertEquals(m.checked, 3);
  assertEquals(m.aiBatchesProcessed, 2);
  assertEquals(m.errors, 1);
  assertEquals(m.skipped, 2);
});

Deno.test('buildRequestMetric classifies outcomes and sanitizes requestId', () => {
  const ok = buildRequestMetric({
    fn: 'files-sync-now',
    method: 'post',
    status: 200,
    startedAtMs: Date.now() - 40,
    requestId: 'req-123\nDROP TABLE;'
  });
  assertEquals(ok.event, 'edge_request');
  assertEquals(ok.method, 'POST');
  assertEquals(ok.outcome, 'ok');
  assertEquals(ok.requestId, 'req-123DROPTABLE');
  assert(ok.durationMs >= 0);

  const clientErr = buildRequestMetric({
    fn: 'drive-browse',
    method: 'GET',
    status: 401,
    startedAtMs: Date.now(),
    requestId: '!!!'
  });
  assertEquals(clientErr.outcome, 'client_error');
  assertEquals('requestId' in clientErr, false);

  const serverErr = buildRequestMetric({
    fn: 'sync-worker',
    method: 'POST',
    status: 502,
    startedAtMs: Date.now()
  });
  assertEquals(serverErr.outcome, 'error');
});

Deno.test('withRequestTelemetry logs non-OPTIONS requests, skips OPTIONS, and logs 500 on throw', async () => {
  const logs: string[] = [];
  const origInfo = console.info;
  console.info = (msg?: unknown) => {
    logs.push(String(msg));
  };
  try {
    const wrappedOk = withRequestTelemetry(
      'push-test',
      () => new Response('{}', { status: 201 })
    );
    const optRes = await wrappedOk(new Request('https://example.test/push-test', { method: 'OPTIONS' }));
    assertEquals(optRes.status, 201);
    assertEquals(logs.length, 0);

    const postRes = await wrappedOk(
      new Request('https://example.test/push-test', {
        method: 'POST',
        headers: { 'x-request-id': 'abc-99' }
      })
    );
    assertEquals(postRes.status, 201);
    assertEquals(logs.length, 1);
    const parsed = JSON.parse(logs[0]) as Record<string, unknown>;
    assertEquals(parsed.event, 'edge_request');
    assertEquals(parsed.fn, 'push-test');
    assertEquals(parsed.status, 201);
    assertEquals(parsed.requestId, 'abc-99');

    const wrappedThrow = withRequestTelemetry('boom-fn', () => {
      throw new Error('boom');
    });
    await assertRejects(() =>
      wrappedThrow(new Request('https://example.test/boom', { method: 'GET' }))
    );
    assertEquals(logs.length, 2);
    const errParsed = JSON.parse(logs[1]) as Record<string, unknown>;
    assertEquals(errParsed.fn, 'boom-fn');
    assertEquals(errParsed.status, 500);
    assertEquals(errParsed.outcome, 'error');
  } finally {
    console.info = origInfo;
  }
});
