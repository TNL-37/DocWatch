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
      <div className="dw-storage-bar dw-storage-bar-warn" role="status">
        <div className="dw-storage-top">
          <span className="dw-storage-label">
            <AlertCircle size={15} aria-hidden="true" />
            <span>Storage meter unavailable</span>
          </span>
          <span className="dw-storage-meta">{error}</span>
        </div>
      </div>
    );
  }

  const limitBytes = usage?.storage_limit_bytes || 1073741824;
  const usedBytes = usage?.storage_bytes ?? 0;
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
    <section
      className={isWarning ? 'dw-storage-bar dw-storage-bar-warn' : 'dw-storage-bar'}
      aria-label="Storage usage"
    >
      <div className="dw-storage-top">
        <span className="dw-storage-label">
          <HardDrive size={15} aria-hidden="true" />
          <span>
            {loading && !usage
              ? 'Calculating storage...'
              : `Storage used: ${formatBytes(usedBytes)} / ${formatBytes(limitBytes)} (${percent}%)`}
          </span>
        </span>
        {usage && (
          <span className="dw-storage-meta">
            <span>{usage.file_count} files</span>
            <span>{usage.version_count} versions</span>
            <span>Latest originals: {formatBytes(usage.raw_latest_bytes)}</span>
            <span>Compressed history: {formatBytes(usage.compressed_snapshots_bytes)}</span>
          </span>
        )}
      </div>

      <div className="dw-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className={fillClass} style={{ width: `${Math.max(ratio * 100, usedBytes > 0 ? 1 : 0)}%` }} />
      </div>

      {isWarning && (
        <p className="dw-storage-warn-text">
          You have crossed {Math.round(threshold * 100)}% of your storage cap. Consider removing large unused files so background tracking continues uninterrupted.
        </p>
      )}
    </section>
  );
}
