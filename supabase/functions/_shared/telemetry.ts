export interface WorkerSummaryMetric {
  event: 'sync_worker_run';
  durationMs: number;
  checked: number;
  aiBatchesProcessed: number;
  errors: number;
  skipped: number;
}

export function buildWorkerSummaryMetric(params: {
  startedAtMs: number;
  checked: number;
  aiBatchesProcessed: number;
  results: Array<Record<string, unknown>>;
  aiResults: Array<{ status?: string }>;
}): WorkerSummaryMetric {
  const durationMs = Math.max(0, Math.round(Date.now() - params.startedAtMs));
  const errors = params.results.filter(
    (r) => r.status === 'error' || r.status === 'access_lost'
  ).length + params.aiResults.filter((r) => r.status === 'failed').length;
  const skipped =
    params.results.filter((r) => r.status === 'skipped' || r.status === 'unchanged').length +
    params.aiResults.filter((r) => r.status === 'skipped').length;

  return {
    event: 'sync_worker_run',
    durationMs,
    checked: params.checked,
    aiBatchesProcessed: params.aiBatchesProcessed,
    errors,
    skipped
  };
}

export function logWorkerMetric(metric: WorkerSummaryMetric): void {
  console.info(JSON.stringify(metric));
}
