import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  History,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import {
  getSignedDownloadUrl,
  listFileChanges,
  listFileVersions,
  loadSnapshot,
  removeTrackedFile
} from '../lib/filesApi';
import {
  accessModeLabel,
  fileStatusLabel,
  formatBytes,
  sourceTypeLabel,
  versionOriginLabel
} from '../lib/format';
import { supabase } from '../lib/supabase';
import { formatIST } from '../lib/time';
import { listWatchRules, syncFileNow } from '../lib/watchApi';
import type { FileChange, FileVersion, TrackedFile } from '../types/files';
import type { FileSnapshot } from '../types/snapshot';
import { DiffDetailView } from './DiffDetailView';
import { SnapshotViewer } from './SnapshotViewer';
import { SourceIcon } from './SourceIcon';
import { WatchlistPanel } from './WatchlistPanel';

interface FileWorkspaceProps {
  userId: string;
  file: TrackedFile;
  refreshSignal: number;
  onRenamed: (updated: TrackedFile) => void;
  onRemoved: (fileId: string) => void;
  onRequestNewVersion: (file: TrackedFile) => void;
  onSynced: (notice: string) => void;
}

type WorkspaceTab = 'preview' | 'changes' | 'watchlist' | 'versions';

function readNote(diffJson: Record<string, unknown>): string | null {
  return typeof diffJson.note === 'string' && diffJson.note.trim() ? diffJson.note : null;
}

function formatStatsLine(stats: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof stats.sheetCount === 'number') {
    parts.push(`${stats.sheetCount} sheet${stats.sheetCount === 1 ? '' : 's'}`);
  }
  if (typeof stats.blockCount === 'number') {
    parts.push(`${stats.blockCount} block${stats.blockCount === 1 ? '' : 's'}`);
  }
  if (typeof stats.charCount === 'number') {
    parts.push(`${stats.charCount.toLocaleString()} chars`);
  }
  if (typeof stats.totalChanges === 'number' && stats.totalChanges > 0) {
    parts.push(`${stats.totalChanges} change${stats.totalChanges === 1 ? '' : 's'}`);
  }
  if (typeof stats.formulaChangedCount === 'number' && stats.formulaChangedCount > 0) {
    parts.push(`${stats.formulaChangedCount} formula`);
  }
  if (typeof stats.rawBytes === 'number') {
    parts.push(`Original: ${formatBytes(stats.rawBytes)}`);
  }
  if (typeof stats.compressedBytes === 'number') {
    parts.push(`Snapshot: ${formatBytes(stats.compressedBytes)}`);
  }
  return parts.join(' · ');
}

export function FileWorkspace({
  userId,
  file,
  refreshSignal,
  onRenamed,
  onRemoved,
  onRequestNewVersion,
  onSynced
}: FileWorkspaceProps) {
  const [subTab, setSubTab] = useState<WorkspaceTab>('preview');
  const [versions, setVersions] = useState<FileVersion[]>([]);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [activeWatchCount, setActiveWatchCount] = useState(0);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaError, setMetaError] = useState<string | null>(null);

  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<FileSnapshot | null>(null);
  const [snapLoading, setSnapLoading] = useState(false);
  const [snapError, setSnapError] = useState<string | null>(null);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(file.title);
  const [savingTitle, setSavingTitle] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

  const handleWatchCountChange = useCallback((count: number) => {
    setActiveWatchCount(count);
  }, []);

  useEffect(() => {
    let active = true;
    const showSpinner = refreshSignal === 0;
    const loadMeta = async () => {
      if (showSpinner) {
        setMetaLoading(true);
      }
      setMetaError(null);
      try {
        const [vList, cList, rList] = await Promise.all([
          listFileVersions(userId, file.id),
          listFileChanges(userId, file.id),
          listWatchRules(userId, file.id)
        ]);
        if (!active) {
          return;
        }
        setVersions(vList);
        setChanges(cList);
        setActiveWatchCount(rList.filter((r) => r.enabled).length);
        setSelectedVersionId((prev) => {
          if (prev && vList.some((v) => v.id === prev)) {
            return prev;
          }
          return vList[0]?.id ?? null;
        });
      } catch (err) {
        if (!active) {
          return;
        }
        setMetaError(err instanceof Error ? err.message : 'Could not load file history.');
      } finally {
        if (active) {
          setMetaLoading(false);
        }
      }
    };
    void loadMeta();
    return () => {
      active = false;
    };
  }, [file.id, refreshSignal, userId]);

  const latestVersion = versions[0] ?? null;
  const activeVersion = versions.find((v) => v.id === selectedVersionId) ?? latestVersion;
  const snapshotPath = activeVersion?.snapshot_storage_path ?? null;

  useEffect(() => {
    let active = true;
    const load = async () => {
      if (!snapshotPath) {
        setSnapshot(null);
        setSnapError(null);
        setSnapLoading(false);
        return;
      }
      setSnapLoading(true);
      setSnapError(null);
      try {
        const parsed = await loadSnapshot(snapshotPath);
        if (!active) {
          return;
        }
        setSnapshot(parsed);
      } catch (err) {
        if (!active) {
          return;
        }
        setSnapshot(null);
        setSnapError(err instanceof Error ? err.message : 'Could not load snapshot.');
      } finally {
        if (active) {
          setSnapLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [snapshotPath]);

  async function handleSaveTitle(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setActionError('Title cannot be empty.');
      return;
    }
    if (!supabase) {
      setActionError('Supabase is not configured.');
      return;
    }
    setSavingTitle(true);
    setActionError(null);
    const { data, error } = await supabase
      .from('tracked_files')
      .update({ title: trimmed })
      .eq('id', file.id)
      .eq('user_id', userId)
      .select('*')
      .single();

    setSavingTitle(false);
    if (error || !data) {
      setActionError(error?.message ?? 'Could not rename file.');
      return;
    }
    setEditingTitle(false);
    onRenamed({ ...file, title: trimmed });
  }

  async function handleSyncNow() {
    setSyncingNow(true);
    setActionError(null);
    try {
      const results = await syncFileNow(file.id);
      const first = results[0];
      if (!first) {
        onSynced(`Checked "${file.title}".`);
      } else if (first.status === 'updated') {
        const watchPart =
          typeof first.watchMatches === 'number' && first.watchMatches > 0
            ? ` (${first.watchMatches} watchlist hit${first.watchMatches === 1 ? '' : 's'})`
            : '';
        onSynced(`Updated "${file.title}" to v${first.versionNumber ?? '?'}: ${first.summaryHint ?? 'content changed'}${watchPart}.`);
      } else if (first.status === 'unchanged') {
        onSynced(`"${file.title}" is already up to date — no new changes.`);
      } else {
        setActionError(first.message || `Sync status: ${first.status}`);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not sync this file.');
    } finally {
      setSyncingNow(false);
    }
  }

  async function handleDownload(storagePath: string) {
    setDownloadingPath(storagePath);
    setActionError(null);
    try {
      const signedUrl = await getSignedDownloadUrl(storagePath);
      window.open(signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not download file.');
    } finally {
      setDownloadingPath(null);
    }
  }

  async function handleConfirmDelete() {
    setRemoving(true);
    setActionError(null);
    try {
      await removeTrackedFile(file.id);
      onRemoved(file.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not remove file.');
      setRemoving(false);
    }
  }

  let statusBadgeClass = 'dw-badge dw-badge-ok';
  if (file.status === 'paused') {
    statusBadgeClass = 'dw-badge';
  } else if (file.status === 'access_lost' || file.status === 'error') {
    statusBadgeClass = 'dw-badge dw-badge-danger';
  }

  const isHistorical =
    latestVersion !== null &&
    activeVersion !== null &&
    activeVersion.id !== latestVersion.id;

  return (
    <section className="dw-card" aria-label={`Tracking workspace for ${file.title}`}>
      <div className="dw-file-header">
        <div className="dw-file-head-left">
          <SourceIcon sourceType={file.source_type} />
          <div style={{ minWidth: 0, flex: 1 }}>
            {editingTitle ? (
              <form
                className="dw-rename-form"
                onSubmit={(e) => {
                  void handleSaveTitle(e);
                }}
              >
                <input
                  type="text"
                  className="dw-rename-input"
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  disabled={savingTitle}
                  aria-label="New file title"
                  autoFocus
                />
                <button
                  type="submit"
                  className="dw-btn dw-btn-primary dw-btn-sm"
                  disabled={savingTitle}
                >
                  <Check size={14} aria-hidden="true" />
                  <span>Save</span>
                </button>
                <button
                  type="button"
                  className="dw-btn dw-btn-secondary dw-btn-sm"
                  onClick={() => {
                    setEditingTitle(false);
                    setTitleDraft(file.title);
                  }}
                  disabled={savingTitle}
                >
                  <X size={14} aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              </form>
            ) : (
              <div className="dw-file-title-row">
                <h2>{file.title}</h2>
                <button
                  type="button"
                  className="dw-btn dw-btn-ghost dw-btn-icon"
                  onClick={() => {
                    setTitleDraft(file.title);
                    setEditingTitle(true);
                  }}
                  title="Rename"
                  aria-label="Rename file"
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="dw-badges-row">
              <span className={statusBadgeClass}>{fileStatusLabel(file.status)}</span>
              <span className="dw-badge dw-badge-info">{sourceTypeLabel(file.source_type)}</span>
              <span className="dw-badge">{accessModeLabel(file.access_mode)}</span>
              <span className="dw-badge">v{file.latest_version_number}</span>
              <span className="dw-helper-text">
                Last synced {formatIST(file.last_synced_at || file.updated_at)}
              </span>
            </div>
          </div>
        </div>

        <div className="dw-file-head-actions">
          {file.access_mode !== 'uploaded' && (
            <button
              type="button"
              className="dw-btn dw-btn-primary dw-btn-sm"
              disabled={syncingNow}
              onClick={() => {
                void handleSyncNow();
              }}
            >
              <RefreshCw size={14} className={syncingNow ? 'spin' : undefined} aria-hidden="true" />
              <span>{syncingNow ? 'Syncing...' : 'Sync now'}</span>
            </button>
          )}

          {file.source_url && (
            <a
              href={file.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              style={{ textDecoration: 'none' }}
            >
              <ExternalLink size={14} aria-hidden="true" />
              <span>Open source</span>
            </a>
          )}

          {file.access_mode === 'uploaded' && (
            <button
              type="button"
              className="dw-btn dw-btn-primary dw-btn-sm"
              onClick={() => onRequestNewVersion(file)}
            >
              <Upload size={14} aria-hidden="true" />
              <span>Upload new version</span>
            </button>
          )}

          {file.latest_raw_storage_path && (
            <button
              type="button"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              disabled={downloadingPath === file.latest_raw_storage_path}
              onClick={() => {
                if (file.latest_raw_storage_path) {
                  void handleDownload(file.latest_raw_storage_path);
                }
              }}
            >
              <Download size={14} aria-hidden="true" />
              <span>Download latest</span>
            </button>
          )}

          <button
            type="button"
            className="dw-btn dw-btn-danger dw-btn-sm"
            onClick={() => setConfirmRemove(true)}
            disabled={removing}
          >
            <Trash2 size={14} aria-hidden="true" />
            <span>Remove</span>
          </button>
        </div>
      </div>

      {confirmRemove && (
        <div className="dw-confirm-bar" role="alertdialog" aria-label="Confirm remove file">
          <span>
            Delete <strong>{file.title}</strong> along with all stored snapshots, watch rules, and change logs? This cannot be undone.
          </span>
          <div className="dw-hub-actions">
            <button
              type="button"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              onClick={() => setConfirmRemove(false)}
              disabled={removing}
            >
              Cancel
            </button>
            <button
              type="button"
              className="dw-btn dw-btn-danger dw-btn-sm"
              onClick={() => { void handleConfirmDelete(); }}
              disabled={removing}
            >
              {removing ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <Trash2 size={14} aria-hidden="true" />}
              <span>{removing ? 'Removing...' : 'Yes, delete'}</span>
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="dw-notice dw-notice-error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {file.error_message && (
        <div className="dw-notice dw-notice-warn" role="status">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{file.error_message}</span>
        </div>
      )}

      {metaError && (
        <div className="dw-notice dw-notice-error" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span>{metaError}</span>
        </div>
      )}

      <div className="dw-subtabs" role="tablist" aria-label="File view">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'preview'}
          className={subTab === 'preview' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
          onClick={() => setSubTab('preview')}
        >
          <FileText size={15} aria-hidden="true" />
          <span>Content preview</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'changes'}
          className={subTab === 'changes' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
          onClick={() => setSubTab('changes')}
        >
          <Clock size={15} aria-hidden="true" />
          <span>Change log ({changes.length})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'watchlist'}
          className={subTab === 'watchlist' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
          onClick={() => setSubTab('watchlist')}
        >
          <Eye size={15} aria-hidden="true" />
          <span>Watchlist ({activeWatchCount})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'versions'}
          className={subTab === 'versions' ? 'dw-subtab-btn dw-subtab-btn-active' : 'dw-subtab-btn'}
          onClick={() => setSubTab('versions')}
        >
          <History size={15} aria-hidden="true" />
          <span>Versions ({versions.length})</span>
        </button>
      </div>

      {subTab === 'preview' && (
        <SnapshotViewer
          snapshot={snapshot}
          loading={snapLoading || (metaLoading && !snapshot)}
          error={snapError}
          isHistorical={isHistorical}
          versionNumber={activeVersion?.version_number ?? null}
          onBackToLatest={() => {
            if (latestVersion) {
              setSelectedVersionId(latestVersion.id);
            }
          }}
        />
      )}

      {subTab === 'changes' && (
        <div className="dw-timeline">
          {metaLoading && changes.length === 0 ? (
            <div className="dw-empty-box">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <p>Loading change log...</p>
            </div>
          ) : changes.length === 0 ? (
            <div className="dw-empty-box">
              <p>No change log entries yet.</p>
            </div>
          ) : (
            changes.map((entry, idx) => {
              const note = readNote(entry.diff_json);
              const statsLine = formatStatsLine(entry.diff_stats);
              const matchedVersion = versions.find((v) => v.id === entry.to_version_id) ?? null;

              return (
                <article key={entry.id} className="dw-timeline-card">
                  <div className="dw-timeline-top">
                    <div className="dw-badges-row" style={{ marginTop: 0 }}>
                      <span className="dw-badge dw-badge-info">{entry.change_type}</span>
                      {matchedVersion && (
                        <span className="dw-badge">v{matchedVersion.version_number}</span>
                      )}
                      {entry.ai_status === 'completed' && entry.ai_summary && (
                        <span className="dw-badge dw-badge-ok">AI summary</span>
                      )}
                      {(entry.ai_status === 'pending' || entry.ai_status === 'batched') && (
                        <span className="dw-badge dw-badge-warn">AI summary pending (2-min batch)</span>
                      )}
                      {entry.ai_status === 'failed' && (
                        <span
                          className="dw-badge dw-badge-warn"
                          title={entry.ai_error ?? 'AI summary could not be generated.'}
                        >
                          AI summary failed
                        </span>
                      )}
                    </div>
                    <span className="dw-helper-text">{formatIST(entry.changed_at || entry.detected_at)}</span>
                  </div>

                  {entry.ai_summary && (
                    <p className="dw-timeline-text">{entry.ai_summary}</p>
                  )}

                  {note && (
                    <p className="dw-timeline-text">{note}</p>
                  )}

                  <DiffDetailView
                    changeId={entry.id}
                    inlineDiffJson={entry.diff_json}
                    diffStoragePath={entry.diff_storage_path}
                    defaultExpanded={idx === 0 && entry.change_type !== 'initial'}
                  />

                  <div className="dw-timeline-meta">
                    {(entry.author_name || entry.author_email) && (
                      <span>Editor: {entry.author_name || entry.author_email}</span>
                    )}
                    {statsLine && <span>{statsLine}</span>}
                    {matchedVersion?.snapshot_storage_path && (
                      <button
                        type="button"
                        className="dw-btn dw-btn-secondary dw-btn-sm"
                        onClick={() => {
                          setSelectedVersionId(matchedVersion.id);
                          setSubTab('preview');
                        }}
                      >
                        Preview v{matchedVersion.version_number}
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}

      {subTab === 'watchlist' && (
        <WatchlistPanel
          userId={userId}
          fileId={file.id}
          sourceType={file.source_type}
          refreshSignal={refreshSignal}
          onActiveCountChange={handleWatchCountChange}
        />
      )}

      {subTab === 'versions' && (
        <div className="dw-timeline">
          {metaLoading && versions.length === 0 ? (
            <div className="dw-empty-box">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <p>Loading versions...</p>
            </div>
          ) : versions.length === 0 ? (
            <div className="dw-empty-box">
              <p>No versions saved yet.</p>
            </div>
          ) : (
            versions.map((ver, idx) => {
              const isLatest = idx === 0;
              const isSelected = activeVersion?.id === ver.id;
              const savings =
                ver.snapshot_uncompressed_bytes > 0 && ver.snapshot_compressed_bytes > 0
                  ? Math.max(
                      0,
                      Math.round(
                        (1 - ver.snapshot_compressed_bytes / ver.snapshot_uncompressed_bytes) * 100
                      )
                    )
                  : null;

              return (
                <article key={ver.id} className="dw-timeline-card">
                  <div className="dw-timeline-top">
                    <div className="dw-badges-row" style={{ marginTop: 0 }}>
                      <span className="dw-badge dw-badge-info">v{ver.version_number}</span>
                      {isLatest && <span className="dw-badge dw-badge-ok">Latest</span>}
                      <span className="dw-badge">{versionOriginLabel(ver.origin)}</span>
                      {ver.content_hash && (
                        <span className="dw-hash-tag" title={ver.content_hash}>
                          {ver.content_hash.slice(0, 10)}
                        </span>
                      )}
                    </div>
                    <span className="dw-helper-text">{formatIST(ver.source_modified_at || ver.detected_at)}</span>
                  </div>

                  <div className="dw-timeline-meta">
                    {(ver.author_name || ver.author_email) && (
                      <span>By {ver.author_name || ver.author_email}</span>
                    )}
                    <span>
                      Compressed snapshot: {formatBytes(ver.snapshot_compressed_bytes)}
                      {ver.snapshot_uncompressed_bytes > 0
                        ? ` (from ${formatBytes(ver.snapshot_uncompressed_bytes)}${savings !== null ? `, -${savings}%` : ''})`
                        : ''}
                    </span>
                    {ver.raw_upload_size_bytes > 0 && (
                      <span>Original upload: {formatBytes(ver.raw_upload_size_bytes)}</span>
                    )}
                  </div>

                  <div className="dw-hub-actions">
                    {ver.snapshot_storage_path && (
                      <button
                        type="button"
                        className={isSelected ? 'dw-btn dw-btn-primary dw-btn-sm' : 'dw-btn dw-btn-secondary dw-btn-sm'}
                        onClick={() => {
                          setSelectedVersionId(ver.id);
                          setSubTab('preview');
                        }}
                      >
                        {isSelected ? 'Viewing in preview' : 'Preview this version'}
                      </button>
                    )}

                    {ver.raw_upload_storage_path && (
                      <button
                        type="button"
                        className="dw-btn dw-btn-secondary dw-btn-sm"
                        disabled={downloadingPath === ver.raw_upload_storage_path}
                        onClick={() => {
                          if (ver.raw_upload_storage_path) {
                            void handleDownload(ver.raw_upload_storage_path);
                          }
                        }}
                      >
                        <Download size={14} aria-hidden="true" />
                        <span>Download original</span>
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
