import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { diffSnapshots, downloadSnapshot, uploadDiffArtifact } from './diffEngine.ts';
import {
  checkRevisionsAccess,
  fetchDriveBinaryTextFallback,
  fetchDriveMetadata,
  fetchGoogleDocSnapshot,
  fetchGoogleSheetSnapshot,
  getGoogleApiKey,
  getValidGoogleAccessToken,
  type DriveFileMetadata
} from './googleDrive.ts';
import { encodeAndHashSnapshot, type FileSnapshot } from './snapshot.ts';
import { computeNextCheckAfterIso, isMissingColumnError, isTrivialChangeForAi } from './abuseControls.ts';
import { checkStorageQuota } from './storageQuota.ts';
import { evaluateWatchRulesAndNotify } from './watchlist.ts';

function sameTimestamp(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) {
    return false;
  }
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

export interface SyncFileResult {
  fileId: string;
  title: string;
  status: 'updated' | 'unchanged' | 'skipped' | 'access_lost' | 'error';
  versionNumber?: number;
  summaryHint?: string;
  watchMatches?: number;
  alertsCreated?: number;
  message?: string;
}

async function updateTrackedFileResilient(
  adminClient: SupabaseClient,
  fileId: string,
  basePatch: Record<string, unknown>,
  backoffPatch: Record<string, unknown>
): Promise<void> {
  const { error } = await adminClient
    .from('tracked_files')
    .update({ ...basePatch, ...backoffPatch })
    .eq('id', fileId);

  if (error && isMissingColumnError(error)) {
    await adminClient.from('tracked_files').update(basePatch).eq('id', fileId);
  }
}

export async function attachAiBatch(
  adminClient: SupabaseClient,
  userId: string,
  fileId: string
): Promise<string | null> {
  const nowIso = new Date().toISOString();
  const { data: openBatch } = await adminClient
    .from('ai_summary_batches')
    .select('id, process_after')
    .eq('user_id', userId)
    .eq('file_id', fileId)
    .eq('status', 'collecting')
    .gt('process_after', nowIso)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (openBatch?.id) {
    return openBatch.id as string;
  }

  const processAfterIso = new Date(Date.now() + 2 * 60 * 1000).toISOString();
  const { data: createdBatch } = await adminClient
    .from('ai_summary_batches')
    .insert({
      user_id: userId,
      file_id: fileId,
      window_started_at: nowIso,
      process_after: processAfterIso,
      status: 'collecting'
    })
    .select('id')
    .single();

  if (!createdBatch?.id) {
    return null;
  }

  await adminClient.rpc('enqueue_sync_job', {
    p_user_id: userId,
    p_file_id: fileId,
    p_job_type: 'explain_batch',
    p_dedupe_key: `explain_batch:${createdBatch.id}`,
    p_payload: { batchId: createdBatch.id },
    p_run_after: processAfterIso
  });

  return createdBatch.id as string;
}

export async function syncTrackedFileById(
  adminClient: SupabaseClient,
  fileId: string,
  expectedUserId: string | null,
  origin: 'live_poll' | 'webhook' | 'google_revision_import' = 'live_poll'
): Promise<SyncFileResult> {
  let query = adminClient.from('tracked_files').select('*').eq('id', fileId);
  if (expectedUserId) {
    query = query.eq('user_id', expectedUserId);
  }
  const { data: fileRow, error: fileErr } = await query.maybeSingle();
  if (fileErr || !fileRow) {
    return { fileId, title: 'Unknown', status: 'error', message: 'Tracked file not found.' };
  }

  if (fileRow.access_mode === 'uploaded' || !fileRow.google_file_id) {
    return {
      fileId,
      title: fileRow.title,
      status: 'skipped',
      message: 'Uploaded files update when you upload a new version.'
    };
  }
  if (fileRow.status === 'paused') {
    return {
      fileId,
      title: fileRow.title,
      status: 'skipped',
      message: 'Tracking is paused for this file.'
    };
  }

  const nowIso = new Date().toISOString();
  const userId = fileRow.user_id as string;
  const googleFileId = fileRow.google_file_id as string;
  const accessToken =
    fileRow.access_mode === 'oauth_drive'
      ? await getValidGoogleAccessToken(adminClient, userId)
      : null;
  const apiKey = getGoogleApiKey();

  let meta: DriveFileMetadata | null = null;
  if (accessToken) {
    const res = await fetchDriveMetadata(googleFileId, { accessToken });
    if (res.data) {
      meta = res.data;
    } else if (res.status === 403 || res.status === 404) {
      await adminClient
        .from('tracked_files')
        .update({
          status: 'access_lost',
          last_checked_at: nowIso,
          error_message: res.error || 'Lost access to this Google file.'
        })
        .eq('id', fileId);
      return {
        fileId,
        title: fileRow.title,
        status: 'access_lost',
        message: res.error || 'Google Drive access lost.'
      };
    }
  } else if (apiKey) {
    const res = await fetchDriveMetadata(googleFileId, { apiKey });
    if (res.data) {
      meta = res.data;
    }
  }

  if (!meta) {
    if (fileRow.source_type === 'google_doc' || fileRow.source_type === 'google_sheet') {
      meta = {
        id: googleFileId,
        name: fileRow.title,
        mimeType:
          fileRow.source_type === 'google_doc'
            ? 'application/vnd.google-apps.document'
            : 'application/vnd.google-apps.spreadsheet'
      };
    } else {
      const nextFailures =
        (typeof fileRow.consecutive_failures === 'number' ? fileRow.consecutive_failures : 0) + 1;
      await updateTrackedFileResilient(
        adminClient,
        fileId,
        {
          last_checked_at: nowIso,
          error_message: 'Could not read Google Drive metadata. Check your Google connection.'
        },
        {
          consecutive_failures: nextFailures,
          next_check_after: computeNextCheckAfterIso(nextFailures)
        }
      );
      return {
        fileId,
        title: fileRow.title,
        status: 'error',
        message: 'Could not read Google Drive metadata.'
      };
    }
  }

  if (meta.trashed) {
    await adminClient
      .from('tracked_files')
      .update({
        status: 'access_lost',
        last_checked_at: nowIso,
        error_message: 'This file was moved to Google Drive Trash.'
      })
      .eq('id', fileId);
    return {
      fileId,
      title: fileRow.title,
      status: 'access_lost',
      message: 'File is in Google Drive Trash.'
    };
  }

  const canFastSkipBinary =
    fileRow.source_type === 'google_drive_other' &&
    fileRow.status === 'active' &&
    !fileRow.error_message &&
    Boolean(fileRow.last_content_hash) &&
    (fileRow.latest_version_number ?? 0) >= 1 &&
    sameTimestamp(meta.modifiedTime, fileRow.last_remote_modified_at) &&
    (!meta.headRevisionId ||
      (Boolean(fileRow.last_revision_id) && meta.headRevisionId === fileRow.last_revision_id));

  if (canFastSkipBinary) {
    await adminClient
      .from('tracked_files')
      .update({ last_checked_at: nowIso })
      .eq('id', fileId);
    return { fileId, title: fileRow.title, status: 'unchanged' };
  }

  let snapshot: FileSnapshot;
  try {
    if (fileRow.source_type === 'google_doc') {
      snapshot = await fetchGoogleDocSnapshot(googleFileId, meta.name || fileRow.title, accessToken);
    } else if (fileRow.source_type === 'google_sheet') {
      snapshot = await fetchGoogleSheetSnapshot(googleFileId, meta.name || fileRow.title, {
        accessToken,
        apiKey
      });
    } else {
      snapshot = await fetchDriveBinaryTextFallback(googleFileId, meta, accessToken, apiKey);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch latest content.';
    const nextFailures =
      (typeof fileRow.consecutive_failures === 'number' ? fileRow.consecutive_failures : 0) + 1;
    await updateTrackedFileResilient(
      adminClient,
      fileId,
      {
        last_checked_at: nowIso,
        error_message: message
      },
      {
        consecutive_failures: nextFailures,
        next_check_after: computeNextCheckAfterIso(nextFailures)
      }
    );
    return { fileId, title: fileRow.title, status: 'error', message };
  }

  let canReadRevisions = Boolean(fileRow.can_read_revisions);
  let latestRevisionId: string | null = meta.headRevisionId ?? null;
  let authorName: string | null = meta.lastModifyingUser?.displayName ?? null;
  let authorEmail: string | null = meta.lastModifyingUser?.emailAddress ?? null;

  if (accessToken) {
    const revCheck = await checkRevisionsAccess(
      googleFileId,
      accessToken,
      meta.capabilities?.canReadRevisions
    );
    canReadRevisions = revCheck.canRead;
    if (revCheck.latestRevision?.id) {
      latestRevisionId = revCheck.latestRevision.id;
    }
    if (!authorName && revCheck.latestRevision?.lastModifyingUser?.displayName) {
      authorName = revCheck.latestRevision.lastModifyingUser.displayName;
    }
    if (!authorEmail && revCheck.latestRevision?.lastModifyingUser?.emailAddress) {
      authorEmail = revCheck.latestRevision.lastModifyingUser.emailAddress;
    }
  }

  const packed = await encodeAndHashSnapshot(snapshot);
  if (fileRow.last_content_hash === packed.contentHash) {
    await updateTrackedFileResilient(
      adminClient,
      fileId,
      {
        status: 'active',
        can_read_revisions: canReadRevisions,
        last_revision_id: latestRevisionId ?? fileRow.last_revision_id,
        last_remote_modified_at: meta.modifiedTime ?? fileRow.last_remote_modified_at,
        last_checked_at: nowIso,
        error_message: null
      },
      {
        consecutive_failures: 0,
        next_check_after: null
      }
    );

    return { fileId, title: fileRow.title, status: 'unchanged' };
  }

  const { data: prevVersion } = await adminClient
    .from('file_versions')
    .select('id, version_number, snapshot_storage_path')
    .eq('file_id', fileId)
    .order('version_number', { ascending: false })
    .limit(1)
    .maybeSingle();

  const quota = await checkStorageQuota(adminClient, userId, {
    incomingBytes: packed.compressedBytes
  });
  if (!quota.allowed) {
    const quotaMessage = 'Storage limit reached (1 GB). Delete old files to resume syncing.';
    await adminClient
      .from('tracked_files')
      .update({
        status: 'error',
        last_checked_at: nowIso,
        error_message: quotaMessage
      })
      .eq('id', fileId);

    return {
      fileId,
      title: fileRow.title,
      status: 'error',
      message: quotaMessage
    };
  }

  const nextVersionNumber = (fileRow.latest_version_number ?? 0) + 1;
  const snapshotPath = `${userId}/${fileId}/snapshots/${Date.now()}_v${nextVersionNumber}.json.gz`;

  const { error: uploadErr } = await adminClient.storage
    .from('tracked-files')
    .upload(snapshotPath, packed.compressed, {
      contentType: 'application/gzip',
      upsert: false
    });

  if (uploadErr) {
    return {
      fileId,
      title: fileRow.title,
      status: 'error',
      message: `Snapshot upload failed: ${uploadErr.message}`
    };
  }

  const changedAtIso = meta.modifiedTime ?? nowIso;

  let diffResult = null;
  let diffStoragePath: string | null = null;
  if (prevVersion?.snapshot_storage_path) {
    try {
      const oldSnap = await downloadSnapshot(adminClient, prevVersion.snapshot_storage_path);
      diffResult = diffSnapshots(oldSnap, snapshot);
      if (diffResult.hasOverflow) {
        diffStoragePath = await uploadDiffArtifact(
          adminClient,
          userId,
          fileId,
          nextVersionNumber,
          diffResult.fullPayload
        );
      }
    } catch {
      diffResult = null;
    }
  }

  const safeRevisionId =
    latestRevisionId && latestRevisionId !== fileRow.last_revision_id ? latestRevisionId : null;

  const { data: newVersion, error: versionErr } = await adminClient
    .from('file_versions')
    .insert({
      file_id: fileId,
      user_id: userId,
      version_number: nextVersionNumber,
      origin,
      google_revision_id: safeRevisionId,
      snapshot_storage_path: snapshotPath,
      snapshot_compressed_bytes: packed.compressedBytes,
      snapshot_uncompressed_bytes: packed.uncompressedBytes,
      raw_upload_storage_path: null,
      raw_upload_size_bytes: 0,
      content_hash: packed.contentHash,
      author_name: authorName,
      author_email: authorEmail,
      source_modified_at: changedAtIso,
      detected_at: nowIso,
      is_imported_history: false
    })
    .select('id')
    .single();

  if (versionErr || !newVersion) {
    await adminClient.storage.from('tracked-files').remove([snapshotPath]);
    return {
      fileId,
      title: fileRow.title,
      status: 'error',
      message: versionErr?.message ?? 'Could not record new version.'
    };
  }

  const { data: sumRows } = await adminClient
    .from('file_versions')
    .select('snapshot_compressed_bytes')
    .eq('file_id', fileId);

  const totalCompressed = Array.isArray(sumRows)
    ? sumRows.reduce(
        (acc, row) => acc + (typeof row.snapshot_compressed_bytes === 'number' ? row.snapshot_compressed_bytes : 0),
        0
      )
    : packed.compressedBytes;

  await updateTrackedFileResilient(
    adminClient,
    fileId,
    {
      status: 'active',
      can_read_revisions: canReadRevisions,
      latest_version_number: nextVersionNumber,
      total_compressed_bytes: totalCompressed,
      last_revision_id: latestRevisionId ?? fileRow.last_revision_id,
      last_content_hash: packed.contentHash,
      last_remote_modified_at: changedAtIso,
      last_checked_at: nowIso,
      last_synced_at: nowIso,
      error_message: null
    },
    {
      consecutive_failures: 0,
      next_check_after: null
    }
  );

  const changeType = diffResult?.changeType ?? 'edited';
  const diffJson = diffResult
    ? (diffResult.inlinePayload as unknown as Record<string, unknown>)
    : { note: 'Content updated (previous snapshot was unavailable for comparison).' };
  const diffStats = diffResult?.stats ?? { compressedBytes: packed.compressedBytes };
  const trivialVerdict = isTrivialChangeForAi({
    change_type: changeType,
    diff_stats: diffStats,
    diff_json: diffJson
  });

  const batchId = trivialVerdict.trivial ? null : await attachAiBatch(adminClient, userId, fileId);

  const { data: insertedChange } = await adminClient
    .from('file_changes')
    .insert({
      file_id: fileId,
      user_id: userId,
      from_version_id: prevVersion?.id ?? null,
      to_version_id: newVersion.id,
      change_type: changeType,
      diff_json: diffJson,
      diff_storage_path: diffStoragePath,
      diff_stats: diffStats,
      author_name: authorName,
      author_email: authorEmail,
      ai_batch_id: batchId,
      ai_status: trivialVerdict.trivial ? 'skipped' : batchId ? 'batched' : 'pending',
      ai_error: trivialVerdict.trivial ? (trivialVerdict.reason ?? 'AI summary skipped.') : null,
      changed_at: changedAtIso,
      detected_at: nowIso
    })
    .select('id')
    .single();

  let alertsCreated = 0;
  let watchMatches = 0;

  if (insertedChange?.id && diffResult) {
    const alertRes = await evaluateWatchRulesAndNotify({
      adminClient,
      userId,
      fileId,
      fileTitle: fileRow.title,
      changeId: insertedChange.id as string,
      diff: diffResult,
      changedAtIso
    });
    alertsCreated = alertRes.alertsCreated;
    watchMatches = alertRes.watchMatches;
  }

  return {
    fileId,
    title: fileRow.title,
    status: 'updated',
    versionNumber: nextVersionNumber,
    summaryHint: diffResult?.summaryHint ?? 'Content updated',
    watchMatches,
    alertsCreated
  };
}
