import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export const STORAGE_LIMIT_BYTES = 1073741824; // Exact 1 GiB cap matching get_my_storage_usage()

export interface StorageUsageSnapshot {
  storageObjectsBytes: number;
  rawLatestBytes: number;
  compressedSnapshotsBytes: number;
  storageLimitBytes: number;
  source: 'rpc' | 'fallback';
}

export interface StorageQuotaCheckOptions {
  /** Bytes NOT yet uploaded to storage.objects (e.g. before .upload() in files-add-link / syncCore). */
  incomingBytes?: number;
  /** Bytes ALREADY uploaded to storage.objects before commit (e.g. files-upload-commit TUS uploads). */
  alreadyUploadedBytes?: number;
  /** Bytes that will be deleted from storage.objects on commit (e.g. replaced raw upload). */
  releasingBytes?: number;
}

export interface StorageQuotaResult {
  allowed: boolean;
  usedBytes: number;
  projectedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  source: 'rpc' | 'fallback';
}

function toNonNegativeInt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  }
  return 0;
}

function isMissingRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) {
    return false;
  }
  if (error.code === 'PGRST202' || error.code === '42883') {
    return true;
  }
  const msg = error.message ?? '';
  return /get_user_storage_bytes|could not find the function|does not exist/i.test(msg);
}

export function evaluateStorageQuota(
  usage: StorageUsageSnapshot,
  options?: StorageQuotaCheckOptions
): StorageQuotaResult {
  const incomingBytes = Math.max(0, Math.floor(options?.incomingBytes ?? 0));
  const alreadyUploadedBytes = Math.max(0, Math.floor(options?.alreadyUploadedBytes ?? 0));
  const releasingBytes = Math.max(0, Math.floor(options?.releasingBytes ?? 0));
  const limitBytes = usage.storageLimitBytes > 0 ? usage.storageLimitBytes : STORAGE_LIMIT_BYTES;

  const trackedSum = usage.rawLatestBytes + usage.compressedSnapshotsBytes;
  const usedBytes = Math.max(usage.storageObjectsBytes, trackedSum);

  let projectedBytes: number;
  if (usage.source === 'rpc') {
    const projectedObjects = Math.max(0, usage.storageObjectsBytes - releasingBytes) + incomingBytes;
    const projectedTracked =
      Math.max(0, trackedSum - releasingBytes) + incomingBytes + alreadyUploadedBytes;
    projectedBytes = Math.max(projectedObjects, projectedTracked);
  } else {
    projectedBytes =
      Math.max(0, trackedSum - releasingBytes) + incomingBytes + alreadyUploadedBytes;
  }

  return {
    allowed: projectedBytes <= limitBytes,
    usedBytes,
    projectedBytes,
    limitBytes,
    remainingBytes: Math.max(0, limitBytes - projectedBytes),
    source: usage.source
  };
}

export async function checkStorageQuota(
  adminClient: SupabaseClient,
  userId: string,
  options?: StorageQuotaCheckOptions
): Promise<StorageQuotaResult> {
  const { data, error } = await adminClient.rpc('get_user_storage_bytes', {
    p_user_id: userId
  });

  if (!error && data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const rawLimit = toNonNegativeInt(obj.storage_limit_bytes);
    return evaluateStorageQuota(
      {
        storageObjectsBytes: toNonNegativeInt(obj.storage_objects_bytes),
        rawLatestBytes: toNonNegativeInt(obj.raw_latest_bytes),
        compressedSnapshotsBytes: toNonNegativeInt(obj.compressed_snapshots_bytes),
        storageLimitBytes: rawLimit > 0 ? rawLimit : STORAGE_LIMIT_BYTES,
        source: 'rpc'
      },
      options
    );
  }

  if (error && !isMissingRpcError(error)) {
    throw new Error(`Could not check storage quota: ${error.message ?? 'unknown RPC error'}`);
  }

  const { data: rows, error: fallbackErr } = await adminClient
    .from('tracked_files')
    .select('latest_raw_size_bytes, total_compressed_bytes')
    .eq('user_id', userId);

  if (fallbackErr) {
    throw new Error(`Could not check storage quota: ${fallbackErr.message}`);
  }

  let rawLatestBytes = 0;
  let compressedSnapshotsBytes = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    const rec = row as Record<string, unknown>;
    rawLatestBytes += toNonNegativeInt(rec.latest_raw_size_bytes);
    compressedSnapshotsBytes += toNonNegativeInt(rec.total_compressed_bytes);
  }

  return evaluateStorageQuota(
    {
      storageObjectsBytes: 0,
      rawLatestBytes,
      compressedSnapshotsBytes,
      storageLimitBytes: STORAGE_LIMIT_BYTES,
      source: 'fallback'
    },
    options
  );
}
