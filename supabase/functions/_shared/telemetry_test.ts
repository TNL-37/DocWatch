import { assertEquals } from 'jsr:@std/assert@1';
import { buildWorkerSummaryMetric } from './telemetry.ts';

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
