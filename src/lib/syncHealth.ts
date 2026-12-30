import type { AccessMode, FileStatus } from '../types/files';

export interface SyncHealthRow {
  id: string;
  title: string;
  access_mode: AccessMode;
  status: FileStatus;
  last_checked_at: string | null;
  last_synced_at: string | null;
  error_message: string | null;
  consecutive_failures: number;
  next_check_after: string | null;
}

export type SyncHealthLevel = 'healthy' | 'warning' | 'degraded' | 'idle';

export interface SyncHealthSummary {
  level: SyncHealthLevel;
  totalFiles: number;
  monitoredFiles: number;
  uploadedFiles: number;
  activeCount: number;
  pausedCount: number;
  accessLostCount: number;
  errorCount: number;
  backingOffCount: number;
  staleCount: number;
  lastCheckedAt: string | null;
  lastSyncedAt: string | null;
  attentionFiles: SyncHealthRow[];
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function severityRank(row: SyncHealthRow): number {
  if (row.status === 'access_lost') return 0;
  if (row.status === 'error') return 1;
  if (row.consecutive_failures > 0) return 2;
  return 3;
}

export function summarizeSyncHealth(
  rows: SyncHealthRow[],
  options?: { nowMs?: number; staleThresholdMinutes?: number }
): SyncHealthSummary {
  const nowMs = options?.nowMs ?? Date.now();
  const staleThresholdMs = (options?.staleThresholdMinutes ?? 10) * 60_000;

  let monitoredFiles = 0;
  let uploadedFiles = 0;
  let activeCount = 0;
  let pausedCount = 0;
  let accessLostCount = 0;
  let errorCount = 0;
  let backingOffCount = 0;
  let staleCount = 0;

  let lastCheckedMs: number | null = null;
  let lastCheckedAt: string | null = null;
  let lastSyncedMs: number | null = null;
  let lastSyncedAt: string | null = null;

  const attentionFiles: SyncHealthRow[] = [];

  for (const row of rows) {
    const failures = Number.isFinite(row.consecutive_failures) ? row.consecutive_failures : 0;
    const isUploaded = row.access_mode === 'uploaded';
    if (isUploaded) {
      uploadedFiles += 1;
    } else {
      monitoredFiles += 1;
    }

    if (row.status === 'active') activeCount += 1;
    else if (row.status === 'paused') pausedCount += 1;
    else if (row.status === 'access_lost') accessLostCount += 1;
    else if (row.status === 'error') errorCount += 1;

    const checkedMs = parseMs(row.last_checked_at);
    if (checkedMs !== null && (lastCheckedMs === null || checkedMs > lastCheckedMs)) {
      lastCheckedMs = checkedMs;
      lastCheckedAt = row.last_checked_at;
    }

    const syncedMs = parseMs(row.last_synced_at);
    if (syncedMs !== null && (lastSyncedMs === null || syncedMs > lastSyncedMs)) {
      lastSyncedMs = syncedMs;
      lastSyncedAt = row.last_synced_at;
    }

    const nextRetryMs = parseMs(row.next_check_after);
    const isBackingOff = failures > 0 || (nextRetryMs !== null && nextRetryMs > nowMs);
    if (isBackingOff) {
      backingOffCount += 1;
    }

    if (!isUploaded && row.status === 'active') {
      if (checkedMs === null || nowMs - checkedMs > staleThresholdMs) {
        staleCount += 1;
      }
    }

    if (row.status === 'error' || row.status === 'access_lost' || failures > 0) {
      attentionFiles.push({ ...row, consecutive_failures: failures });
    }
  }

  attentionFiles.sort((a, b) => {
    const rankDiff = severityRank(a) - severityRank(b);
    if (rankDiff !== 0) return rankDiff;
    return b.consecutive_failures - a.consecutive_failures;
  });

  let level: SyncHealthLevel = 'healthy';
  if (errorCount > 0 || accessLostCount > 0) {
    level = 'degraded';
  } else if (backingOffCount > 0 || staleCount > 0) {
    level = 'warning';
  } else if (monitoredFiles === 0) {
    level = 'idle';
  }

  return {
    level,
    totalFiles: rows.length,
    monitoredFiles,
    uploadedFiles,
    activeCount,
    pausedCount,
    accessLostCount,
    errorCount,
    backingOffCount,
    staleCount,
    lastCheckedAt,
    lastSyncedAt,
    attentionFiles
  };
}
