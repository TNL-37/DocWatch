import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { diffSnapshots, downloadSnapshot, uploadDiffArtifact } from '../_shared/diffEngine.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';
import { checkTrackedFilesLimit } from '../_shared/abuseControls.ts';
import { checkStorageQuota } from '../_shared/storageQuota.ts';
import { attachAiBatch } from '../_shared/syncCore.ts';
import { evaluateWatchRulesAndNotify } from '../_shared/watchlist.ts';

const MAX_UPLOAD_BYTES = 52428800; // 50 MB Supabase free-tier max per object
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_RE = /^[0-9a-f]{64}$/i;
const ALLOWED_UPLOAD_TYPES = new Set([
  'upload_docx',
  'upload_xlsx',
  'upload_csv',
  'upload_pdf',
  'upload_txt'
]);

interface CommitBody {
  fileId?: unknown;
  isNew?: unknown;
  title?: unknown;
  sourceType?: unknown;
  mimeType?: unknown;
  rawStoragePath?: unknown;
  snapshotStoragePath?: unknown;
  snapshotUncompressedBytes?: unknown;
  contentHash?: unknown;
  isScannedPdf?: unknown;
  pageCount?: unknown;
}

function splitStoragePath(path: string): { dir: string; name: string } | null {
  const idx = path.lastIndexOf('/');
  if (idx <= 0 || idx === path.length - 1) {
    return null;
  }
  return { dir: path.slice(0, idx), name: path.slice(idx + 1) };
}

async function getStoredObjectSize(
  adminClient: ReturnType<typeof createAdminClient>,
  path: string
): Promise<number | null> {
  const parts = splitStoragePath(path);
  if (!parts) {
    return null;
  }
  const { data, error } = await adminClient.storage
    .from('tracked-files')
    .list(parts.dir, { search: parts.name, limit: 20 });

  if (error || !Array.isArray(data)) {
    return null;
  }
  const match = data.find((entry) => entry.name === parts.name);
  if (!match) {
    return null;
  }
  const rawSize = (match.metadata as { size?: unknown } | null)?.size;
  return typeof rawSize === 'number' && Number.isFinite(rawSize) ? rawSize : 0;
}

async function activateUserTab(
  adminClient: ReturnType<typeof createAdminClient>,
  userId: string,
  fileId: string
): Promise<void> {
  await adminClient
    .from('user_tabs')
    .update({ is_active: false })
    .eq('user_id', userId)
    .eq('is_active', true);

  const { data: existingTab } = await adminClient
    .from('user_tabs')
    .select('position')
    .eq('user_id', userId)
    .eq('file_id', fileId)
    .maybeSingle();

  if (existingTab) {
    await adminClient
      .from('user_tabs')
      .update({ is_active: true })
      .eq('user_id', userId)
      .eq('file_id', fileId);
    return;
  }

  const { data: maxRow } = await adminClient
    .from('user_tabs')
    .select('position')
    .eq('user_id', userId)
    .order('position', { ascending: false })
    .limit(1)
    .maybeSingle();

  const nextPos = typeof maxRow?.position === 'number' ? maxRow.position + 1 : 0;

  await adminClient.from('user_tabs').insert({
    user_id: userId,
    file_id: fileId,
    position: nextPos,
    is_active: true
  });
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

    let body: CommitBody;
    try {
      body = (await req.json()) as CommitBody;
    } catch {
      return jsonResponse(req, { error: 'Invalid JSON body.' }, 400);
    }

    const fileId = typeof body.fileId === 'string' ? body.fileId.trim() : '';
    const isNew = body.isNew === true;
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '';
    const sourceType = typeof body.sourceType === 'string' ? body.sourceType.trim() : '';
    const mimeType =
      typeof body.mimeType === 'string' ? body.mimeType.trim().slice(0, 150) : 'application/octet-stream';
    const rawStoragePath = typeof body.rawStoragePath === 'string' ? body.rawStoragePath.trim() : '';
    const snapshotStoragePath =
      typeof body.snapshotStoragePath === 'string' ? body.snapshotStoragePath.trim() : '';
    const contentHash = typeof body.contentHash === 'string' ? body.contentHash.trim().toLowerCase() : '';
    const uncompressedBytes =
      typeof body.snapshotUncompressedBytes === 'number' &&
      Number.isFinite(body.snapshotUncompressedBytes) &&
      body.snapshotUncompressedBytes >= 0
        ? Math.floor(body.snapshotUncompressedBytes)
        : 0;
    const isScannedPdf = body.isScannedPdf === true;
    const pageCount =
      typeof body.pageCount === 'number' && Number.isFinite(body.pageCount) && body.pageCount >= 0
        ? Math.floor(body.pageCount)
        : null;

    if (!UUID_RE.test(fileId)) {
      return jsonResponse(req, { error: 'Invalid fileId.' }, 400);
    }
    if (!title) {
      return jsonResponse(req, { error: 'File title is required.' }, 400);
    }
    if (!ALLOWED_UPLOAD_TYPES.has(sourceType)) {
      return jsonResponse(req, { error: 'Unsupported upload file type.' }, 400);
    }
    if (!HASH_RE.test(contentHash)) {
      return jsonResponse(req, { error: 'Invalid content hash.' }, 400);
    }

    const rawPrefix = `${user.id}/${fileId}/uploads/`;
    const snapPrefix = `${user.id}/${fileId}/snapshots/`;

    if (
      !rawStoragePath.startsWith(rawPrefix) ||
      rawStoragePath.includes('..') ||
      !snapshotStoragePath.startsWith(snapPrefix) ||
      snapshotStoragePath.includes('..') ||
      !snapshotStoragePath.endsWith('.json.gz')
    ) {
      return jsonResponse(req, { error: 'Invalid storage path.' }, 400);
    }

    const [actualRawSize, actualSnapshotSize] = await Promise.all([
      getStoredObjectSize(adminClient, rawStoragePath),
      getStoredObjectSize(adminClient, snapshotStoragePath)
    ]);

    if (actualRawSize === null || actualSnapshotSize === null) {
      return jsonResponse(req, { error: 'Uploaded file or snapshot was not found in Storage.' }, 400);
    }

    if (actualRawSize > MAX_UPLOAD_BYTES) {
      await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
      return jsonResponse(req, { error: 'File exceeds the 50 MB limit.' }, 413);
    }

    const nowIso = new Date().toISOString();

    if (isNew) {
      const fileLimit = await checkTrackedFilesLimit(adminClient, user.id);
      if (!fileLimit.allowed) {
        await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
        return jsonResponse(
          req,
          {
            error: `You reached the limit of ${fileLimit.limit} tracked files. Remove an unused file to upload another.`,
            code: 'tracked_files_limit_exceeded',
            currentCount: fileLimit.currentCount,
            limit: fileLimit.limit
          },
          429
        );
      }

      const quota = await checkStorageQuota(adminClient, user.id, {
        alreadyUploadedBytes: actualRawSize + actualSnapshotSize
      });
      if (!quota.allowed) {
        await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
        return jsonResponse(
          req,
          {
            error: 'Storage limit reached (1 GB). Delete old files to free up space before uploading.',
            code: 'storage_limit_exceeded',
            usedBytes: quota.usedBytes,
            limitBytes: quota.limitBytes
          },
          413
        );
      }

      const { data: createdFile, error: fileErr } = await adminClient
        .from('tracked_files')
        .insert({
          id: fileId,
          user_id: user.id,
          source_type: sourceType,
          access_mode: 'uploaded',
          google_file_id: null,
          source_url: null,
          title,
          mime_type: mimeType,
          status: 'active',
          can_read_revisions: false,
          history_started_at: nowIso,
          latest_version_number: 1,
          latest_raw_storage_path: rawStoragePath,
          latest_raw_size_bytes: actualRawSize,
          total_compressed_bytes: actualSnapshotSize,
          last_revision_id: null,
          last_content_hash: contentHash,
          last_remote_modified_at: nowIso,
          last_checked_at: nowIso,
          last_synced_at: nowIso,
          error_message: isScannedPdf
            ? 'No selectable text detected (scanned/image-only PDF). OCR is not enabled.'
            : null
        })
        .select('*')
        .single();

      if (fileErr || !createdFile) {
        await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
        return jsonResponse(req, { error: fileErr?.message ?? 'Could not save uploaded file.' }, 500);
      }

      const { data: versionRow, error: versionErr } = await adminClient
        .from('file_versions')
        .insert({
          file_id: fileId,
          user_id: user.id,
          version_number: 1,
          origin: 'user_upload',
          google_revision_id: null,
          snapshot_storage_path: snapshotStoragePath,
          snapshot_compressed_bytes: actualSnapshotSize,
          snapshot_uncompressed_bytes: uncompressedBytes,
          raw_upload_storage_path: rawStoragePath,
          raw_upload_size_bytes: actualRawSize,
          content_hash: contentHash,
          author_name: user.user_metadata?.full_name ?? user.email ?? null,
          author_email: user.email ?? null,
          source_modified_at: nowIso,
          detected_at: nowIso,
          is_imported_history: false
        })
        .select('id')
        .single();

      if (versionErr || !versionRow) {
        await adminClient.from('tracked_files').delete().eq('id', fileId);
        await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
        return jsonResponse(req, { error: versionErr?.message ?? 'Could not save file version.' }, 500);
      }

      await adminClient.from('file_changes').insert({
        file_id: fileId,
        user_id: user.id,
        from_version_id: null,
        to_version_id: versionRow.id,
        change_type: 'initial',
        diff_json: {
          note: isScannedPdf
            ? 'Uploaded scanned/image-only PDF (no selectable text; OCR is disabled).'
            : 'Initial uploaded version saved. Future uploads compute exact text, cell, and formula diffs automatically.',
          isScannedPdf,
          pageCount
        },
        diff_stats: {
          rawBytes: actualRawSize,
          compressedBytes: actualSnapshotSize
        },
        author_name: user.user_metadata?.full_name ?? user.email ?? null,
        author_email: user.email ?? null,
        ai_status: 'skipped',
        changed_at: nowIso,
        detected_at: nowIso
      });

      await activateUserTab(adminClient, user.id, fileId);
      return jsonResponse(req, { status: 'created', file: createdFile });
    }

    // Uploading a new version of an existing tracked uploaded file
    const { data: existingFile, error: existingErr } = await adminClient
      .from('tracked_files')
      .select('*')
      .eq('id', fileId)
      .eq('user_id', user.id)
      .maybeSingle();

    if (existingErr || !existingFile) {
      await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
      return jsonResponse(req, { error: 'Tracked file not found.' }, 404);
    }

    if (existingFile.access_mode !== 'uploaded') {
      await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
      return jsonResponse(req, { error: 'Versions can only be uploaded to uploaded files.' }, 400);
    }

    if (existingFile.last_content_hash === contentHash) {
      await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
      await adminClient
        .from('tracked_files')
        .update({ last_checked_at: nowIso })
        .eq('id', fileId)
        .eq('user_id', user.id);

      await activateUserTab(adminClient, user.id, fileId);
      return jsonResponse(req, {
        status: 'unchanged',
        message: 'No content changes detected compared to the previous version.',
        file: existingFile
      });
    }

    const existingRawPath =
      typeof existingFile.latest_raw_storage_path === 'string'
        ? existingFile.latest_raw_storage_path
        : null;
    const releasingBytes =
      existingRawPath && existingRawPath !== rawStoragePath && existingRawPath.startsWith(rawPrefix)
        ? (await getStoredObjectSize(adminClient, existingRawPath)) ?? 0
        : 0;
    const quota = await checkStorageQuota(adminClient, user.id, {
      alreadyUploadedBytes: actualRawSize + actualSnapshotSize,
      releasingBytes
    });
    if (!quota.allowed) {
      await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
      return jsonResponse(
        req,
        {
          error: 'Storage limit reached (1 GB). Delete old files to free up space before uploading.',
          code: 'storage_limit_exceeded',
          usedBytes: quota.usedBytes,
          limitBytes: quota.limitBytes
        },
        413
      );
    }

    const { data: prevVersion } = await adminClient
      .from('file_versions')
      .select('id, version_number, snapshot_storage_path')
      .eq('file_id', fileId)
      .eq('user_id', user.id)
      .order('version_number', { ascending: false })
      .limit(1)
      .maybeSingle();

    const nextVersionNumber = (existingFile.latest_version_number ?? 0) + 1;

    let diffResult = null;
    let diffStoragePath: string | null = null;
    if (prevVersion?.snapshot_storage_path) {
      try {
        const [oldSnap, newSnap] = await Promise.all([
          downloadSnapshot(adminClient, prevVersion.snapshot_storage_path),
          downloadSnapshot(adminClient, snapshotStoragePath)
        ]);
        diffResult = diffSnapshots(oldSnap, newSnap);
        if (diffResult.hasOverflow) {
          diffStoragePath = await uploadDiffArtifact(
            adminClient,
            user.id,
            fileId,
            nextVersionNumber,
            diffResult.fullPayload
          );
        }
      } catch {
        diffResult = null;
      }
    }

    const { data: newVersion, error: newVersionErr } = await adminClient
      .from('file_versions')
      .insert({
        file_id: fileId,
        user_id: user.id,
        version_number: nextVersionNumber,
        origin: 'user_upload',
        google_revision_id: null,
        snapshot_storage_path: snapshotStoragePath,
        snapshot_compressed_bytes: actualSnapshotSize,
        snapshot_uncompressed_bytes: uncompressedBytes,
        raw_upload_storage_path: rawStoragePath,
        raw_upload_size_bytes: actualRawSize,
        content_hash: contentHash,
        author_name: user.user_metadata?.full_name ?? user.email ?? null,
        author_email: user.email ?? null,
        source_modified_at: nowIso,
        detected_at: nowIso,
        is_imported_history: false
      })
      .select('id')
      .single();

    if (newVersionErr || !newVersion) {
      await adminClient.storage.from('tracked-files').remove([rawStoragePath, snapshotStoragePath]);
      return jsonResponse(req, { error: newVersionErr?.message ?? 'Could not save new version.' }, 500);
    }

    const { data: sumRows } = await adminClient
      .from('file_versions')
      .select('snapshot_compressed_bytes')
      .eq('file_id', fileId)
      .eq('user_id', user.id);

    const totalCompressed = Array.isArray(sumRows)
      ? sumRows.reduce(
          (acc, row) => acc + (typeof row.snapshot_compressed_bytes === 'number' ? row.snapshot_compressed_bytes : 0),
          0
        )
      : actualSnapshotSize;

    const oldRawPath =
      typeof existingFile.latest_raw_storage_path === 'string'
        ? existingFile.latest_raw_storage_path
        : null;

    const { data: updatedFile, error: updateErr } = await adminClient
      .from('tracked_files')
      .update({
        latest_version_number: nextVersionNumber,
        latest_raw_storage_path: rawStoragePath,
        latest_raw_size_bytes: actualRawSize,
        total_compressed_bytes: totalCompressed,
        last_content_hash: contentHash,
        last_remote_modified_at: nowIso,
        last_checked_at: nowIso,
        last_synced_at: nowIso,
        error_message: isScannedPdf
          ? 'No selectable text detected (scanned/image-only PDF). OCR is not enabled.'
          : null
      })
      .eq('id', fileId)
      .eq('user_id', user.id)
      .select('*')
      .single();

    if (updateErr || !updatedFile) {
      return jsonResponse(req, { error: updateErr?.message ?? 'Could not update tracked file.' }, 500);
    }

    const batchId = await attachAiBatch(adminClient, user.id, fileId);

    const { data: insertedChange } = await adminClient
      .from('file_changes')
      .insert({
        file_id: fileId,
        user_id: user.id,
        from_version_id: prevVersion?.id ?? null,
        to_version_id: newVersion.id,
        change_type: diffResult?.changeType ?? 'edited',
        diff_json: diffResult
          ? (diffResult.inlinePayload as unknown as Record<string, unknown>)
          : {
              note: 'New version saved (previous snapshot was unavailable for diffing).',
              previousVersion: prevVersion?.version_number ?? null,
              newVersion: nextVersionNumber,
              isScannedPdf,
              pageCount
            },
        diff_storage_path: diffStoragePath,
        diff_stats: diffResult
          ? { ...diffResult.stats, rawBytes: actualRawSize, compressedBytes: actualSnapshotSize }
          : { rawBytes: actualRawSize, compressedBytes: actualSnapshotSize },
        author_name: user.user_metadata?.full_name ?? user.email ?? null,
        author_email: user.email ?? null,
        ai_batch_id: batchId,
        ai_status: batchId ? 'batched' : 'pending',
        changed_at: nowIso,
        detected_at: nowIso
      })
      .select('id')
      .single();

    if (insertedChange?.id && diffResult) {
      await evaluateWatchRulesAndNotify({
        adminClient,
        userId: user.id,
        fileId,
        fileTitle: existingFile.title,
        changeId: insertedChange.id as string,
        diff: diffResult,
        changedAtIso: nowIso
      });
    }

    if (oldRawPath && oldRawPath !== rawStoragePath && oldRawPath.startsWith(rawPrefix)) {
      await adminClient.storage.from('tracked-files').remove([oldRawPath]);
    }

    await activateUserTab(adminClient, user.id, fileId);

    return jsonResponse(req, {
      status: 'updated',
      file: updatedFile,
      summaryHint: diffResult?.summaryHint ?? null
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('files-upload-commit', handler));
}
