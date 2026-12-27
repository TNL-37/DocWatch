import { timingSafeEqual } from '../_shared/crypto.ts';
import { createAdminClient } from '../_shared/http.ts';
import { syncTrackedFileById } from '../_shared/syncCore.ts';

Deno.serve(async (req: Request) => {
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

  try {
    const adminClient = createAdminClient();
    await adminClient.rpc('requeue_stale_sync_jobs', { p_stale_minutes: 5 });

    const { data: claimedJobs } = await adminClient.rpc('claim_sync_jobs', {
      p_limit: 10,
      p_job_types: ['sync_file']
    });

    const processedJobFileIds = new Set<string>();
    const results: Array<Record<string, unknown>> = [];

    for (const job of Array.isArray(claimedJobs) ? claimedJobs : []) {
      const jobId = job.id as string;
      const fileId = job.file_id as string | null;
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

    const staleCutoff = new Date(Date.now() - 50 * 1000).toISOString();
    const { data: dueFiles } = await adminClient
      .from('tracked_files')
      .select('id')
      .in('access_mode', ['oauth_drive', 'public_link'])
      .eq('status', 'active')
      .or(`last_checked_at.is.null,last_checked_at.lt.${staleCutoff}`)
      .order('last_checked_at', { ascending: true, nullsFirst: true })
      .limit(12);

    for (const row of Array.isArray(dueFiles) ? dueFiles : []) {
      const fid = row.id as string;
      if (processedJobFileIds.has(fid)) {
        continue;
      }
      const res = await syncTrackedFileById(adminClient, fid, null, 'live_poll');
      results.push({ source: 'poll', ...res });
    }

    return new Response(
      JSON.stringify({ ok: true, checked: results.length, results }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Worker failure.' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
});
