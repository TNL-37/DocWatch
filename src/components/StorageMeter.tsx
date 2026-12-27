import { AlertCircle, HardDrive } from 'lucide-react';
import { formatBytes } from '../lib/format';
import type { StorageUsage } from '../types/files';

interface StorageMeterProps {
  usage: StorageUsage | null;
  loading: boolean;
  error: string | null;
}

export function StorageMeter({ usage, loading, error }: StorageMeterProps) {
  if (error) {
    return (
      <div className="dw-storage-compact dw-storage-compact-warn" role="status" title={error}>
        <div className="dw-storage-compact-row">
          <AlertCircle size={13} aria-hidden="true" />
          <span>Storage info unavailable</span>
        </div>
      </div>
    );
  }

  const limitBytes = usage?.storage_limit_bytes || 1073741824;
  const usedBytes = usage?.storage_bytes ?? 0;
  const remainingBytes = Math.max(0, limitBytes - usedBytes);
  const ratio = limitBytes > 0 ? Math.min(1, usedBytes / limitBytes) : 0;
  const percent = Math.round(ratio * 100);
  const threshold = usage?.warning_threshold ?? 0.8;
  const isWarning = ratio >= threshold;
  const isCritical = ratio >= 0.95;

  let fillClass = 'dw-progress-fill';
  if (isCritical) {
    fillClass = 'dw-progress-fill dw-progress-fill-danger';
  } else if (isWarning) {
    fillClass = 'dw-progress-fill dw-progress-fill-warn';
  }

  return (
    <div
      className={isWarning ? 'dw-storage-compact dw-storage-compact-warn' : 'dw-storage-compact'}
      aria-label="Storage usage"
    >
      <div className="dw-storage-compact-row">
        <span className="dw-storage-compact-label">
          <HardDrive size={13} aria-hidden="true" />
          <span>Storage</span>
        </span>
        <span className="dw-storage-compact-val">
          {loading && !usage ? '...' : `${percent}%`}
        </span>
      </div>

      <div
        className="dw-progress-track"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={fillClass}
          style={{ width: `${Math.max(ratio * 100, usedBytes > 0 ? 2 : 0)}%` }}
        />
      </div>

      <p className="bento-storage-sub">
        {loading && !usage
          ? 'Checking storage...'
          : `${formatBytes(usedBytes)} / ${formatBytes(limitBytes)} · ${formatBytes(remainingBytes)} free`}
      </p>

      {isWarning && (
        <p className="dw-storage-warn-text">
          Over {Math.round(threshold * 100)}% full. Remove unused files to keep tracking running.
        </p>
      )}
    </div>
  );
}
