import { withRequestTelemetry } from '../_shared/telemetry.ts';
import { checkTrackedFilesLimit } from '../_shared/abuseControls.ts';
import { checkStorageQuota } from '../_shared/storageQuota.ts';
import {
  checkRevisionsAccess,
  fetchDriveBinaryTextFallback,
  fetchDriveMetadata,
  fetchGoogleDocSnapshot,
  fetchGoogleSheetSnapshot,
  getGoogleApiKey,
  getValidGoogleAccessToken,
  mimeToSourceType,
  parseGoogleLink,
  type DriveFileMetadata
} from '../_shared/googleDrive.ts';
import {
  buildCorsHeaders,
  createAdminClient,
  jsonResponse,
  requireAuthenticatedUser
} from '../_shared/http.ts';
import { encodeAndHashSnapshot, type FileSnapshot } from '../_shared/snapshot.ts';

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

  const nextPos =
    typeof maxRow?.position === 'number' ? maxRow.position + 1 : 0;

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

    let body: { url?: unknown } = {};
    try {
      const parsed: unknown = await req.json();
      if (typeof parsed === 'object' && parsed !== null) {
        body = parsed as { url?: unknown };
      }
    } catch {
      return jsonResponse(req, { error: 'Invalid request body.' }, 400);
    }

    if (typeof body.url !== 'string' || !body.url.trim()) {
      return jsonResponse(req, { error: 'Please paste a Google Docs, Sheets, or Drive link.' }, 400);
    }

    const parsedLink = parseGoogleLink(body.url);
    if (!parsedLink) {
      return jsonResponse(
        req,
        { error: 'Unsupported link. Paste a Google Docs, Google Sheets, or Google Drive file URL.' },
        400
      );
    }

    const { data: existing } = await adminClient
      .from('tracked_files')
      .select('*')
      .eq('user_id', user.id)
      .eq('google_file_id', parsedLink.fileId)
      .maybeSingle();

    if (existing) {
      await activateUserTab(adminClient, user.id, existing.id);
      return jsonResponse(req, { file: existing, alreadyTracked: true });
    }

    const fileLimit = await checkTrackedFilesLimit(adminClient, user.id);
    if (!fileLimit.allowed) {
      return jsonResponse(
        req,
        {
          error: `You reached the limit of ${fileLimit.limit} tracked files. Remove an unused file to add another.`,
          code: 'tracked_files_limit_exceeded',
          currentCount: fileLimit.currentCount,
          limit: fileLimit.limit
        },
        429
      );
    }

    const accessToken = await getValidGoogleAccessToken(adminClient, user.id);
    const apiKey = getGoogleApiKey();

    let accessMode: 'oauth_drive' | 'public_link' = 'oauth_drive';
    let meta: DriveFileMetadata | null = null;

    if (accessToken) {
      const oauthMeta = await fetchDriveMetadata(parsedLink.fileId, { accessToken });
      if (oauthMeta.data) {
        meta = oauthMeta.data;
        accessMode = 'oauth_drive';
      }
    }

    if (!meta && apiKey) {
      const keyMeta = await fetchDriveMetadata(parsedLink.fileId, { apiKey });
      if (keyMeta.data) {
        meta = keyMeta.data;
        accessMode = 'public_link';
      }
    }

    if (!meta) {
      if (parsedLink.hintType === 'google_doc' || parsedLink.hintType === 'google_sheet') {
        accessMode = 'public_link';
        meta = {
          id: parsedLink.fileId,
          name: parsedLink.hintType === 'google_doc' ? 'Google Doc' : 'Google Sheet',
          mimeType:
            parsedLink.hintType === 'google_doc'
              ? 'application/vnd.google-apps.document'
              : 'application/vnd.google-apps.spreadsheet',
          webViewLink: parsedLink.canonicalUrl
        };
      } else {
        return jsonResponse(
          req,
          {
            error:
              'Could not access this file. Connect Google Drive in Settings or make sure the link is shared as "Anyone with the link can view".'
          },
          403
        );
      }
    }

    if (meta.trashed) {
      return jsonResponse(req, { error: 'This file is in Google Drive Trash.' }, 400);
    }

    const sourceType = mimeToSourceType(meta.mimeType, parsedLink.hintType);
    const effectiveToken = accessMode === 'oauth_drive' ? accessToken : null;

    let snapshot: FileSnapshot;
    if (sourceType === 'google_doc') {
      snapshot = await fetchGoogleDocSnapshot(parsedLink.fileId, meta.name, effectiveToken);
    } else if (sourceType === 'google_sheet') {
      snapshot = await fetchGoogleSheetSnapshot(parsedLink.fileId, meta.name, {
        accessToken: effectiveToken,
        apiKey
      });
    } else {
      snapshot = await fetchDriveBinaryTextFallback(parsedLink.fileId, meta, effectiveToken, apiKey);
    }

    const finalTitle = snapshot.title?.trim() || meta.name?.trim() || 'Untitled Google file';

    let canReadRevisions = false;
    let latestRevisionId: string | null = meta.headRevisionId ?? null;
    let authorName: string | null = meta.lastModifyingUser?.displayName ?? null;
    let authorEmail: string | null = meta.lastModifyingUser?.emailAddress ?? null;

    if (effectiveToken) {
      const revCheck = await checkRevisionsAccess(
        parsedLink.fileId,
        effectiveToken,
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
    const quota = await checkStorageQuota(adminClient, user.id, {
      incomingBytes: packed.compressedBytes
    });
    if (!quota.allowed) {
      return jsonResponse(
        req,
        {
          error: 'Storage limit reached (1 GB). Delete old files to free up space before adding more files.',
          code: 'storage_limit_exceeded',
          usedBytes: quota.usedBytes,
          limitBytes: quota.limitBytes
        },
        413
      );
    }

    const fileUuid = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const snapshotPath = `${user.id}/${fileUuid}/snapshots/${Date.now()}_v1.json.gz`;

    const { error: uploadErr } = await adminClient.storage
      .from('tracked-files')
      .upload(snapshotPath, packed.compressed, {
        contentType: 'application/gzip',
        upsert: false
      });

    if (uploadErr) {
      return jsonResponse(req, { error: `Snapshot upload failed: ${uploadErr.message}` }, 500);
    }

    const { data: insertedFile, error: fileErr } = await adminClient
      .from('tracked_files')
      .insert({
        id: fileUuid,
        user_id: user.id,
        source_type: sourceType,
        access_mode: accessMode,
        google_file_id: parsedLink.fileId,
        source_url: meta.webViewLink || parsedLink.canonicalUrl,
        title: finalTitle,
        mime_type: meta.mimeType,
        status: 'active',
        can_read_revisions: canReadRevisions,
        history_started_at: nowIso,
        latest_version_number: 1,
        latest_raw_storage_path: null,
        latest_raw_size_bytes: 0,
        total_compressed_bytes: packed.compressedBytes,
        last_revision_id: latestRevisionId,
        last_content_hash: packed.contentHash,
        last_remote_modified_at: meta.modifiedTime ?? nowIso,
        last_checked_at: nowIso,
        last_synced_at: nowIso,
        error_message: null
      })
      .select('*')
      .single();

    if (fileErr || !insertedFile) {
      await adminClient.storage.from('tracked-files').remove([snapshotPath]);
      return jsonResponse(
        req,
        { error: fileErr?.message ?? 'Could not save tracked file.' },
        500
      );
    }

    const { data: insertedVersion, error: versionErr } = await adminClient
      .from('file_versions')
      .insert({
        file_id: fileUuid,
        user_id: user.id,
        version_number: 1,
        origin: 'initial_import',
        google_revision_id: latestRevisionId,
        snapshot_storage_path: snapshotPath,
        snapshot_compressed_bytes: packed.compressedBytes,
        snapshot_uncompressed_bytes: packed.uncompressedBytes,
        raw_upload_storage_path: null,
        raw_upload_size_bytes: 0,
        content_hash: packed.contentHash,
        author_name: authorName,
        author_email: authorEmail,
        source_modified_at: meta.modifiedTime ?? nowIso,
        detected_at: nowIso,
        is_imported_history: false
      })
      .select('id')
      .single();

    if (versionErr || !insertedVersion) {
      await adminClient.from('tracked_files').delete().eq('id', fileUuid);
      await adminClient.storage.from('tracked-files').remove([snapshotPath]);
      return jsonResponse(
        req,
        { error: versionErr?.message ?? 'Could not save initial version.' },
        500
      );
    }

    const stats =
      snapshot.kind === 'spreadsheet'
        ? {
            kind: 'spreadsheet',
            sheetCount: snapshot.sheets.length,
            truncated: snapshot.truncated === true
          }
        : {
            kind: 'text',
            blockCount: snapshot.blocks.length,
            charCount: snapshot.charCount
          };

    await adminClient.from('file_changes').insert({
      file_id: fileUuid,
      user_id: user.id,
      from_version_id: null,
      to_version_id: insertedVersion.id,
      change_type: 'initial',
      diff_json: {
        kind: snapshot.kind,
        note: canReadRevisions
          ? 'Baseline saved. Earlier accessible Google revisions will be imported in Phase 3.'
          : 'History starts from the date added (revision history is not accessible on this file).'
      },
      diff_stats: stats,
      author_name: authorName,
      author_email: authorEmail,
      ai_status: 'skipped',
      changed_at: meta.modifiedTime ?? nowIso,
      detected_at: nowIso
    });

    await activateUserTab(adminClient, user.id, fileUuid);

    return jsonResponse(req, { file: insertedFile, alreadyTracked: false });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    return jsonResponse(req, { error: message }, 500);
  }
}

if (Deno.env.get('DOCWATCH_DISABLE_SERVE') !== '1') {
  Deno.serve(withRequestTelemetry('files-add-link', handler));
}
