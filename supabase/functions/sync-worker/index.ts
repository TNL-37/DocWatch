import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import {
  computeJobRetryDelayMs,
  consumeAiSummaryQuota,
  isMissingColumnError,
  isTrivialChangeForAi
} from '../_shared/abuseControls.ts';
import { timingSafeEqual } from '../_shared/crypto.ts';
import { generateBatchChangeSummary, type BatchChangeInput } from '../_shared/geminiSummary.ts';
import { createAdminClient } from '../_shared/http.ts';
import { syncTrackedFileById } from '../_shared/syncCore.ts';
import { maintainDriveWatchChannels } from '../_shared/driveWebhook.ts';
import { buildWorkerSummaryMetric, logWorkerMetric, withRequestTelemetry } from '../_shared/telemetry.ts';

interface ExplainBatchOutcome {
  batchId: string;
  status: 'completed' | 'skipped' | 'requeued' | 'failed';
  changesUpdated?: number;
  model?: string;
  message?: string;
}

interface PollCandidateRow {
  id: string;
  next_check_after?: string | null;
  last_checked_at?: string | null;
}

async function processExplainBatch(
  adminClient: SupabaseClient,
  batchId: string,
  jobId: string | null,
  attempts: number,
  maxAttempts: number
): Promise<ExplainBatchOutcome> {
  const nowIso = new Date().toISOString();
  const { data: batch, error: batchErr } = await adminClient
    .from('ai_summary_batches')
    .select('id, user_id, file_id, status')
    .eq('id', batchId)
    .maybeSingle();

  if (batchErr || !batch) {
    if (jobId) {
      await adminClient
        .from('sync_jobs')
        .update({ status: 'done', last_error: 'Batch not found.', updated_at: nowIso })
        .eq('id', jobId);
    }
    return { batchId, status: 'skipped', message: 'Batch not found.' };
  }

  if (batch.status === 'completed' || batch.status === 'skipped') {
    if (jobId) {
      await adminClient
        .from('sync_jobs')
        .update({ status: 'done', updated_at: nowIso })
        .eq('id', jobId);
    }
    return { batchId, status: 'skipped', message: `Batch already ${batch.status}.` };
  }

  await adminClient
    .from('ai_summary_batches')
    .update({ status: 'processing', error_message: null, updated_at: nowIso })
    .eq('id', batchId);

  const { data: fileRow } = await adminClient
    .from('tracked_files')
    .select('title, source_type')
    .eq('id', batch.file_id)
    .maybeSingle();

  const { data: changeRows, error: changesErr } = await adminClient
    .from('file_changes')
    .select('id, change_type, diff_stats, diff_json, author_name, changed_at')
    .eq('ai_batch_id', batchId)
    .order('changed_at', { ascending: true });

  if (changesErr) {
    throw new Error(`Could not load batch changes: ${changesErr.message}`);
  }

  const changes = (Array.isArray(changeRows) ? changeRows : []) as BatchChangeInput[];
  if (changes.length === 0) {
    await adminClient
      .from('ai_summary_batches')
      .update({ status: 'skipped', error_message: 'No changes linked to batch.', updated_at: nowIso })
      .eq('id', batchId);
    if (jobId) {
      await adminClient
        .from('sync_jobs')
        .update({ status: 'done', updated_at: nowIso })
        .eq('id', jobId);
    }
    return { batchId, status: 'skipped', changesUpdated: 0, message: 'No changes linked to batch.' };
  }

  const meaningfulChanges: BatchChangeInput[] = [];
  const trivialIds: string[] = [];
  let lastTrivialReason = 'No meaningful content changes to summarize.';

  for (const c of changes) {
    const verdict = isTrivialChangeForAi(c);
    if (verdict.trivial) {
      trivialIds.push(c.id);
      if (verdict.reason) {
        lastTrivialReason = verdict.reason;
      }
    } else {
      meaningfulChanges.push(c);
    }
  }

  if (trivialIds.length > 0) {
    await adminClient
      .from('file_changes')
      .update({ ai_status: 'skipped', ai_error: lastTrivialReason })
      .in('id', trivialIds);
  }

  if (meaningfulChanges.length === 0) {
    await adminClient
      .from('ai_summary_batches')
      .update({ status: 'skipped', error_message: lastTrivialReason, updated_at: nowIso })
      .eq('id', batchId);
    if (jobId) {
      await adminClient
        .from('sync_jobs')
        .update({ status: 'done', last_error: null, updated_at: nowIso })
        .eq('id', jobId);
    }
    return {
      batchId,
      status: 'skipped',
      changesUpdated: trivialIds.length,
      message: lastTrivialReason
    };
  }

  const meaningfulIds = meaningfulChanges.map((c) => c.id);

  if (typeof batch.user_id === 'string' && batch.user_id) {
    const quota = await consumeAiSummaryQuota(adminClient, batch.user_id);
    if (!quota.allowed) {
      const capMessage = `Daily AI summary limit reached (${quota.limit}/day). Resets at 00:00 UTC.`;
      const skipIso = new Date().toISOString();
      await adminClient
        .from('ai_summary_batches')
        .update({ status: 'skipped', error_message: capMessage, updated_at: skipIso })
        .eq('id', batchId);

      await adminClient
        .from('file_changes')
        .update({ ai_status: 'skipped', ai_error: capMessage })
        .in('id', meaningfulIds);

      if (jobId) {
        await adminClient
          .from('sync_jobs')
          .update({ status: 'done', last_error: capMessage, updated_at: skipIso })
          .eq('id', jobId);
      }

      return {
        batchId,
        status: 'skipped',
        changesUpdated: meaningfulIds.length,
        message: capMessage
      };
    }
  }

  try {
    const result = await generateBatchChangeSummary({
      fileName: (fileRow?.title as string | undefined) ?? 'Tracked file',
      fileType: (fileRow?.source_type as string | undefined) ?? 'document',
      changes: meaningfulChanges
    });

    const doneIso = new Date().toISOString();
    await adminClient
      .from('ai_summary_batches')
      .update({
        status: 'completed',
        summary: result.summary,
        model: result.model,
        error_message: null,
        updated_at: doneIso
      })
      .eq('id', batchId);

    await adminClient
      .from('file_changes')
      .update({
        ai_summary: result.summary,
        ai_status: 'completed',
        ai_model: result.model,
        ai_error: null
      })
      .in('id', meaningfulIds);

    if (jobId) {
      await adminClient
        .from('sync_jobs')
        .update({ status: 'done', last_error: null, updated_at: doneIso })
        .eq('id', jobId);
    }

    return {
      batchId,
      status: 'completed',
      changesUpdated: meaningfulChanges.length,
      model: result.model
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini summary failed.';
    const failIso = new Date().toISOString();
    const canRetry = jobId !== null && attempts < maxAttempts;

    if (canRetry) {
      const retryAfterIso = new Date(Date.now() + computeJobRetryDelayMs(attempts)).toISOString();
      await adminClient
        .from('ai_summary_batches')
        .update({ status: 'collecting', error_message: message, updated_at: failIso })
        .eq('id', batchId);

      await adminClient
        .from('sync_jobs')
        .update({
          status: 'queued',
          run_after: retryAfterIso,
          last_error: message,
          updated_at: failIso
        })
        .eq('id', jobId);

      return { batchId, status: 'requeued', message };
    }

    await adminClient
      .from('ai_summary_batches')
      .update({ status: 'failed', error_message: message, updated_at: failIso })
      .eq('id', batchId);

    await adminClient
      .from('file_changes')
      .update({ ai_status: 'failed', ai_error: message })
      .in('id', meaningfulIds);

    if (jobId) {
      await adminClient
        .from('sync_jobs')
        .update({ status: 'failed', last_error: message, updated_at: failIso })
        .eq('id', jobId);
    }

    return { batchId, status: 'failed', message };
  }
}

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed.' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const expectedSecret = (Deno.env.get('WORKER_SHARED_SECRET') ?? '').trim();
  const providedSecret = (req.headers.get('x-worker-secret') ?? '').trim();
  if (!expectedSecret || !providedSecret || !timingSafeEqual(expectedSecret, providedSecret)) {
    return new Response(JSON.stringify({ error: 'Unauthorized worker call.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  const startedAtMs = Date.now();
  try {
    const adminClient = createAdminClient();
    await adminClient.rpc('requeue_stale_sync_jobs', { p_stale_minutes: 5 });

    const { data: claimedJobs } = await adminClient.rpc('claim_sync_jobs', {
      p_limit: 12,
      p_job_types: ['sync_file', 'explain_batch']
    });

    const processedJobFileIds = new Set<string>();
    const processedBatchIds = new Set<string>();
    const results: Array<Record<string, unknown>> = [];
    const aiResults: ExplainBatchOutcome[] = [];

    for (const job of Array.isArray(claimedJobs) ? claimedJobs : []) {
      const jobId = job.id as string;
      const jobType = job.job_type as string;
      const fileId = job.file_id as string | null;
      const attempts = typeof job.attempts === 'number' ? job.attempts : 1;
      const maxAttempts = typeof job.max_attempts === 'number' ? job.max_attempts : 5;

      if (jobType === 'explain_batch') {
        const payload = (job.payload ?? {}) as Record<string, unknown>;
        const batchId = typeof payload.batchId === 'string' ? payload.batchId : '';
        if (!batchId) {
          await adminClient
            .from('sync_jobs')
            .update({ status: 'done', last_error: 'Missing batchId in payload.', updated_at: new Date().toISOString() })
            .eq('id', jobId);
          continue;
        }
        processedBatchIds.add(batchId);
        const outcome = await processExplainBatch(adminClient, batchId, jobId, attempts, maxAttempts);
        aiResults.push(outcome);
        continue;
      }

      if (!fileId) {
        await adminClient
          .from('sync_jobs')
          .update({ status: 'done', updated_at: new Date().toISOString() })
          .eq('id', jobId);
        continue;
      }

      processedJobFileIds.add(fileId);
      try {
        const res = await syncTrackedFileById(adminClient, fileId, null, 'live_poll');
        results.push({ source: 'job', ...res });
        await adminClient
          .from('sync_jobs')
          .update({
            status: res.status === 'error' ? 'failed' : 'done',
            last_error: res.message ?? null,
            updated_at: new Date().toISOString()
          })
          .eq('id', jobId);
      } catch (err) {
        await adminClient
          .from('sync_jobs')
          .update({
            status: 'failed',
            last_error: err instanceof Error ? err.message : 'Worker error',
            updated_at: new Date().toISOString()
          })
          .eq('id', jobId);
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleCutoffMs = nowMs - 50 * 1000;
    const staleCutoff = new Date(staleCutoffMs).toISOString();

    let pollRows: PollCandidateRow[] = [];
    const { data: dueFiles, error: dueErr } = await adminClient
      .from('tracked_files')
      .select('id, next_check_after, last_checked_at')
      .in('access_mode', ['oauth_drive', 'public_link'])
      .eq('status', 'active')
      .or(`next_check_after.is.null,next_check_after.lte.${nowIso}`)
      .order('last_checked_at', { ascending: true, nullsFirst: true })
      .limit(30);

    if (dueErr && isMissingColumnError(dueErr)) {
      const { data: legacyDue } = await adminClient
        .from('tracked_files')
        .select('id, last_checked_at')
        .in('access_mode', ['oauth_drive', 'public_link'])
        .eq('status', 'active')
        .or(`last_checked_at.is.null,last_checked_at.lt.${staleCutoff}`)
        .order('last_checked_at', { ascending: true, nullsFirst: true })
        .limit(12);
      pollRows = Array.isArray(legacyDue) ? (legacyDue as PollCandidateRow[]) : [];
    } else if (Array.isArray(dueFiles)) {
      pollRows = (dueFiles as PollCandidateRow[]).filter((row) => {
        if (row.next_check_after) {
          const nextMs = Date.parse(row.next_check_after);
          return Number.isFinite(nextMs) ? nextMs <= nowMs : true;
        }
        if (!row.last_checked_at) {
          return true;
        }
        const checkedMs = Date.parse(row.last_checked_at);
        return !Number.isFinite(checkedMs) || checkedMs < staleCutoffMs;
      }).slice(0, 12);
    }

    for (const row of pollRows) {
      const fid = row.id;
      if (processedJobFileIds.has(fid)) {
        continue;
      }
      const res = await syncTrackedFileById(adminClient, fid, null, 'live_poll');
      results.push({ source: 'poll', ...res });
    }

    const { data: overdueBatches } = await adminClient
      .from('ai_summary_batches')
      .select('id')
      .eq('status', 'collecting')
      .lte('process_after', nowIso)
      .order('process_after', { ascending: true })
      .limit(5);

    for (const b of Array.isArray(overdueBatches) ? overdueBatches : []) {
      const bid = b.id as string;
      if (processedBatchIds.has(bid)) {
        continue;
      }
      const outcome = await processExplainBatch(adminClient, bid, null, 1, 1);
      aiResults.push(outcome);
    }

    let webhookMaintenance = { registered: 0, renewed: 0, errors: 0 };
    try {
      webhookMaintenance = await maintainDriveWatchChannels(adminClient);
    } catch (err) {
      console.warn(
        JSON.stringify({
          event: 'drive_watch_maintenance_error',
          message: err instanceof Error ? err.message : 'Unknown error'
        })
      );
      webhookMaintenance.errors += 1;
    }

    logWorkerMetric(
      buildWorkerSummaryMetric({
        startedAtMs,
        checked: results.length,
        aiBatchesProcessed: aiResults.length,
        results,
        aiResults
      })
    );

    return new Response(
      JSON.stringify({
        ok: true,
        checked: results.length,
        aiBatchesProcessed: aiResults.length,
        webhookMaintenance,
        results,
        aiResults
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Worker failure.' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('sync-worker', handler));
}
