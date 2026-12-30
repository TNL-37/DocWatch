export interface WorkerSummaryMetric {
  event: 'sync_worker_run';
  durationMs: number;
  checked: number;
  aiBatchesProcessed: number;
  errors: number;
  skipped: number;
}

export interface EdgeRequestMetric {
  event: 'edge_request';
  fn: string;
  method: string;
  status: number;
  durationMs: number;
  outcome: 'ok' | 'client_error' | 'error';
  requestId?: string;
}

function sanitizeRequestId(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 64);
  return cleaned.length > 0 ? cleaned : undefined;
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

export function buildRequestMetric(params: {
  fn: string;
  method: string;
  status: number;
  startedAtMs: number;
  requestId?: string | null;
}): EdgeRequestMetric {
  const durationMs = Math.max(0, Math.round(Date.now() - params.startedAtMs));
  const outcome: EdgeRequestMetric['outcome'] =
    params.status >= 500 ? 'error' : params.status >= 400 ? 'client_error' : 'ok';
  const requestId = sanitizeRequestId(params.requestId);
  const metric: EdgeRequestMetric = {
    event: 'edge_request',
    fn: params.fn,
    method: params.method.toUpperCase(),
    status: params.status,
    durationMs,
    outcome
  };
  if (requestId) {
    metric.requestId = requestId;
  }
  return metric;
}

export function logWorkerMetric(metric: WorkerSummaryMetric): void {
  console.info(JSON.stringify(metric));
}

export function logRequestMetric(metric: EdgeRequestMetric): void {
  console.info(JSON.stringify(metric));
}

export function withRequestTelemetry(
  fn: string,
  handler: (req: Request) => Response | Promise<Response>
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const method = req.method.toUpperCase();
    if (method === 'OPTIONS') {
      return await handler(req);
    }
    const startedAtMs = Date.now();
    const requestId =
      req.headers.get('x-request-id') ?? req.headers.get('cf-ray') ?? undefined;
    try {
      const res = await handler(req);
      logRequestMetric(
        buildRequestMetric({
          fn,
          method,
          status: res.status,
          startedAtMs,
          requestId
        })
      );
      return res;
    } catch (err) {
      logRequestMetric(
        buildRequestMetric({
          fn,
          method,
          status: 500,
          startedAtMs,
          requestId
        })
      );
      throw err;
    }
  };
}
