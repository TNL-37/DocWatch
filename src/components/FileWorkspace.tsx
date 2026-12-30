import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Check,
  Clock,
  Download,
  ExternalLink,
  Filter,
  FileText,
  History,
  Loader2,
  Pencil,
  RefreshCw,
  Share2,
  Sparkles,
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
  fileStatusLabel,
  formatBytes,
  sourceTypeLabel,
  versionOriginLabel
} from '../lib/format';
import type { IgnoreRuleConfig } from '../lib/ignoreRules';
import { buildReadOnlyShareUrl } from '../lib/shareLink';
import { compareSnapshots, type SnapshotCompareResult } from '../lib/snapshotCompare';
import { supabase } from '../lib/supabase';
import { formatIST } from '../lib/time';
import { listWatchRules, syncFileNow } from '../lib/watchApi';
import type { FileChange, FileVersion, TrackedFile } from '../types/files';
import type { FileSnapshot } from '../types/snapshot';
import { DiffDetailView } from './DiffDetailView';
import { SnapshotViewer } from './SnapshotViewer';
import { SourceIcon } from './SourceIcon';
import { WatchlistPanel } from './WatchlistPanel';

export type WorkspaceTab = 'changes' | 'preview' | 'alerts' | 'versions';

export interface ActiveWorkspaceMeta {
  fileId: string;
  changesCount: number;
  versionsCount: number;
  activeWatchCount: number;
  addedCount: number;
  removedCount: number;
  latestChange: FileChange | null;
  latestAiChange: FileChange | null;
  metaLoading: boolean;
}

interface FileWorkspaceProps {
  userId: string;
  file: TrackedFile;
  refreshSignal: number;
  onRenamed: (updated: TrackedFile) => void;
  onRemoved: (fileId: string) => void;
  onRequestNewVersion: (file: TrackedFile) => void;
  onSynced: (notice: string) => void;
  activeSubTab?: WorkspaceTab;
  onSubTabChange?: (tab: WorkspaceTab) => void;
  onMetaChange?: (meta: ActiveWorkspaceMeta) => void;
}

function cleanNote(diffJson: Record<string, unknown>): string | null {
  const raw = typeof diffJson.note === 'string' && diffJson.note.trim() ? diffJson.note.trim() : null;
  if (!raw) {
    return null;
  }
  if (raw.includes('Phase 3')) {
    return 'Starting snapshot saved. Future edits will show up here automatically.';
  }
  return raw;
}

function describeChangeType(changeType: string, stats: Record<string, unknown>): string {
  if (changeType === 'initial') {
    return 'Tracking started';
  }
  if (changeType === 'added') {
    return 'Content added';
  }
  if (changeType === 'removed') {
    return 'Content removed';
  }
  if (changeType === 'edited') {
    return 'Content edited';
  }
  if (changeType === 'formula_changed') {
    return 'Formula changed';
  }
  if (stats.visualChanged === true && (typeof stats.totalChanges !== 'number' || stats.totalChanges === 0)) {
    return 'Visual / media updated';
  }
  if (changeType === 'mixed') {
    if (typeof stats.totalChanges === 'number' && stats.totalChanges > 0) {
      return `${stats.totalChanges} edit${stats.totalChanges === 1 ? '' : 's'} made`;
    }
    return 'Multiple edits';
  }
  const normalized = changeType.replace(/_/g, ' ').trim();
  return normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Updated';
}

function formatStatsLine(stats: Record<string, unknown>, changeType: string): string {
  const parts: string[] = [];
  if (changeType === 'initial') {
    if (typeof stats.sheetCount === 'number') {
      parts.push(`${stats.sheetCount} tab${stats.sheetCount === 1 ? '' : 's'}`);
    }
    if (typeof stats.charCount === 'number') {
      parts.push(`${stats.charCount.toLocaleString()} characters`);
    }
    return parts.join(' · ');
  }
  if (typeof stats.formulaChangedCount === 'number' && stats.formulaChangedCount > 0) {
    parts.push(
      `${stats.formulaChangedCount} formula${stats.formulaChangedCount === 1 ? '' : 's'} updated`
    );
  }
  if (typeof stats.visualChangeCount === 'number' && stats.visualChangeCount > 0) {
    parts.push(
      `${stats.visualChangeCount} visual/media update${stats.visualChangeCount === 1 ? '' : 's'}`
    );
  }
  if (typeof stats.rawBytes === 'number' && stats.rawBytes > 0) {
    parts.push(formatBytes(stats.rawBytes));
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
  onSynced,
  activeSubTab,
  onSubTabChange,
  onMetaChange
}: FileWorkspaceProps) {
  const [internalSubTab, setInternalSubTab] = useState<WorkspaceTab>('changes');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = useCallback(
    (next: WorkspaceTab) => {
      if (onSubTabChange) {
        onSubTabChange(next);
      } else {
        setInternalSubTab(next);
      }
    },
    [onSubTabChange]
  );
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
  const ignoreStorageKey = `docwatch.ignore.${file.id}`;
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);
  const [shareCopied, setShareCopied] = useState(false);
  const [showFilterBar, setShowFilterBar] = useState(false);
  const [ignorePrefs, setIgnorePrefs] = useState<{
    ignoreWhitespace: boolean;
    patternsInput: string;
  }>(() => {
    try {
      const saved = window.localStorage.getItem(`docwatch.ignore.${file.id}`);
      if (saved) {
        const parsed = JSON.parse(saved) as { ignoreWhitespace?: unknown; patternsInput?: unknown };
        return {
          ignoreWhitespace: parsed.ignoreWhitespace === true,
          patternsInput: typeof parsed.patternsInput === 'string' ? parsed.patternsInput : ''
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return { ignoreWhitespace: false, patternsInput: '' };
  });
  const ignoreWhitespace = ignorePrefs.ignoreWhitespace;
  const ignorePatternsInput = ignorePrefs.patternsInput;
  const [compareFromId, setCompareFromId] = useState<string>('');
  const [compareToId, setCompareToId] = useState<string>('');
  const [comparingVersions, setComparingVersions] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [compareResult, setCompareResult] = useState<{ fromVer: number; toVer: number; result: SnapshotCompareResult } | null>(null);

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
        setSnapError(err instanceof Error ? err.message : 'Could not load file content.');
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
        const alertPart =
          typeof first.watchMatches === 'number' && first.watchMatches > 0
            ? ` (${first.watchMatches} alert${first.watchMatches === 1 ? '' : 's'} triggered)`
            : '';
        onSynced(
          `Found new edits in "${file.title}" (version ${first.versionNumber ?? '?'})${alertPart}.`
        );
      } else if (first.status === 'unchanged') {
        onSynced(`"${file.title}" is up to date — no new edits found.`);
      } else {
        setActionError(first.message || `Check status: ${first.status}`);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not check this file.');
    } finally {
      setSyncingNow(false);
    }
  }

  async function handleCompareVersions() {
    const fromVer = versions.find((v) => v.id === compareFromId) ?? versions[versions.length - 1];
    const toVer = versions.find((v) => v.id === compareToId) ?? versions[0];
    if (!fromVer?.snapshot_storage_path || !toVer?.snapshot_storage_path) {
      setCompareError('Select two versions with saved snapshots to compare.');
      return;
    }
    if (fromVer.id === toVer.id) {
      setCompareError('Choose two different versions to compare.');
      return;
    }
    setComparingVersions(true);
    setCompareError(null);
    try {
      const [baseSnap, targetSnap] = await Promise.all([
        loadSnapshot(fromVer.snapshot_storage_path),
        loadSnapshot(toVer.snapshot_storage_path)
      ]);
      const result = compareSnapshots(baseSnap, targetSnap);
      setCompareResult({
        fromVer: fromVer.version_number,
        toVer: toVer.version_number,
        result
      });
    } catch (err) {
      setCompareError(err instanceof Error ? err.message : 'Could not compare selected versions.');
    } finally {
      setComparingVersions(false);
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

  const isHistorical =
    latestVersion !== null &&
    activeVersion !== null &&
    activeVersion.id !== latestVersion.id;

  const latestNonInitial = changes.find((c) => c.change_type !== 'initial') ?? changes[0] ?? null;
  const latestAiChange =
    changes.find((c) => c.ai_status === 'completed' && c.ai_summary) ??
    changes.find((c) => c.ai_status === 'pending' || c.ai_status === 'batched') ??
    changes.find((c) => c.ai_status === 'failed') ??
    changes.find((c) => c.ai_status === 'skipped') ??
    null;
  const latestAdded =
    typeof latestNonInitial?.diff_stats?.addedCount === 'number'
      ? latestNonInitial.diff_stats.addedCount
      : 0;
  const latestRemoved =
    typeof latestNonInitial?.diff_stats?.removedCount === 'number'
      ? latestNonInitial.diff_stats.removedCount
      : 0;

  useEffect(() => {
    if (!onMetaChange) {
      return;
    }
    onMetaChange({
      fileId: file.id,
      changesCount: changes.length,
      versionsCount: versions.length,
      activeWatchCount,
      addedCount: latestAdded,
      removedCount: latestRemoved,
      latestChange: latestNonInitial,
      latestAiChange,
      metaLoading
    });
  }, [
    onMetaChange,
    file.id,
    changes.length,
    versions.length,
    activeWatchCount,
    latestAdded,
    latestRemoved,
    latestNonInitial,
    latestAiChange,
    metaLoading
  ]);



  const activeIgnoreRules: IgnoreRuleConfig = {
    ignoreWhitespace,
    patterns: ignorePatternsInput
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
  };
  const hasActiveIgnoreRules =
    activeIgnoreRules.ignoreWhitespace || activeIgnoreRules.patterns.length > 0;

  function persistIgnorePrefs(nextWhitespace: boolean, nextPatterns: string) {
    setIgnorePrefs({ ignoreWhitespace: nextWhitespace, patternsInput: nextPatterns });
    try {
      window.localStorage.setItem(
        ignoreStorageKey,
        JSON.stringify({ ignoreWhitespace: nextWhitespace, patternsInput: nextPatterns })
      );
    } catch {
      // Ignore storage quota errors
    }
  }

  async function handleSharePreview() {
    const latestVerNumber =
      versions.length > 0 ? Math.max(...versions.map((v) => v.version_number)) : 1;
    const shareUrl = buildReadOnlyShareUrl(window.location.origin, {
      fileId: file.id,
      title: file.title,
      version: latestVerNumber,
      summary: latestAiChange?.ai_status === 'completed' ? (latestAiChange.ai_summary ?? undefined) : undefined
    });
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch {
      setActionError('Could not copy snapshot link to clipboard.');
    }
  }

  const statusPillClass =
    file.status === 'active'
      ? 'bento-status-pill'
      : file.status === 'paused'
        ? 'bento-status-pill bento-status-pill-neutral'
        : 'bento-status-pill bento-status-pill-danger';

  return (
    <section className="bento-center" aria-label={`File workspace for ${file.title}`}>
      <header className="bento-ws-header">
        <div className="bento-breadcrumb">
          <span>Tracked Files</span>
          <span>/</span>
          <strong>{file.title}</strong>
        </div>

        <div className="bento-ws-titlerow">
          <div className="bento-ws-title-group">
            <SourceIcon sourceType={file.source_type} />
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
              <>
                <h1 title={file.title}>{file.title}</h1>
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
                <span className={statusPillClass}>
                  {file.status === 'active' && (
                    <span className="dw-live-dot" aria-hidden="true" />
                  )}
                  {file.status === 'active'
                    ? file.access_mode === 'uploaded'
                      ? 'Active Upload'
                      : 'Live Auto-Sync'
                    : fileStatusLabel(file.status)}
                </span>
              </>
            )}
          </div>

          <div className="dw-file-head-actions">
            {file.access_mode !== 'uploaded' ? (
              <button
                type="button"
                className="dw-btn dw-btn-secondary dw-btn-sm"
                disabled={syncingNow}
                onClick={() => {
                  void handleSyncNow();
                }}
              >
                <RefreshCw size={14} className={syncingNow ? 'spin' : undefined} aria-hidden="true" />
                <span>{syncingNow ? 'Checking...' : 'Check now'}</span>
              </button>
            ) : (
              <button
                type="button"
                className="dw-btn dw-btn-secondary dw-btn-sm"
                onClick={() => onRequestNewVersion(file)}
              >
                <Upload size={14} aria-hidden="true" />
                <span>Upload new version</span>
              </button>
            )}

            <button
              type="button"
              className="dw-btn dw-btn-secondary dw-btn-sm"
              onClick={() => {
                void handleSharePreview();
              }}
              title="Copy snapshot deep link (client-encoded, no expiry or revocation)"
            >
              {shareCopied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Share2 size={14} aria-hidden="true" />
              )}
              <span>{shareCopied ? 'Copied!' : 'Copy link'}</span>
            </button>

            {file.source_url && (
              <a
                href={file.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="dw-btn dw-btn-secondary dw-btn-sm"
                style={{ textDecoration: 'none' }}
              >
                <ExternalLink size={14} aria-hidden="true" />
                <span>Open</span>
              </a>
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
                <span>Download</span>
              </button>
            )}

            <button
              type="button"
              className="dw-btn dw-btn-ghost dw-btn-icon dw-danger-icon-btn"
              onClick={() => setConfirmRemove(true)}
              disabled={removing}
              title="Stop tracking and delete history"
              aria-label="Stop tracking and delete history"
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      <div className="bento-kpi-grid" aria-label="File summary metrics">
        <button
          type="button"
          className="bento-kpi-card"
          onClick={() => setSubTab('versions')}
        >
          <span className="bento-kpi-label">
            <History size={13} aria-hidden="true" />
            <span>Version</span>
          </span>
          <span className="bento-kpi-value">
            #{file.latest_version_number || versions.length || 0} (Current)
          </span>
        </button>

        <div className="bento-kpi-card" title={formatIST(file.last_synced_at || file.updated_at)}>
          <span className="bento-kpi-label">
            <Clock size={13} aria-hidden="true" />
            <span>Last Checked</span>
          </span>
          <span className="bento-kpi-value">
            {formatIST(file.last_synced_at || file.updated_at)}
          </span>
        </div>

        <button
          type="button"
          className="bento-kpi-card"
          onClick={() => setSubTab('changes')}
        >
          <span className="bento-kpi-label">
            <FileText size={13} aria-hidden="true" />
            <span>Latest Diffs</span>
          </span>
          <span className="bento-kpi-value">
            {latestNonInitial && latestNonInitial.change_type !== 'initial' ? (
              <>
                <span className="bento-kpi-add">+{latestAdded}</span>
                {' / '}
                <span className="bento-kpi-del">-{latestRemoved}</span>
              </>
            ) : (
              sourceTypeLabel(file.source_type)
            )}
          </span>
        </button>

        <button
          type="button"
          className="bento-kpi-card"
          onClick={() => setSubTab('alerts')}
        >
          <span className="bento-kpi-label">
            <Bell size={13} aria-hidden="true" />
            <span>Watch Rules</span>
          </span>
          <span className="bento-kpi-value">{activeWatchCount} active</span>
        </button>
      </div>

      {confirmRemove && (
        <div className="dw-confirm-bar" role="alertdialog" aria-label="Confirm stop tracking">
          <span>
            Stop tracking <strong>{file.title}</strong> and delete all saved history and alerts? This cannot be undone.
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
              onClick={() => {
                void handleConfirmDelete();
              }}
              disabled={removing}
            >
              {removing ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Trash2 size={14} aria-hidden="true" />
              )}
              <span>{removing ? 'Removing...' : 'Delete'}</span>
            </button>
          </div>
        </div>
      )}

      {actionError && (
        <div className="dw-notice dw-notice-error" role="alert" style={{ marginTop: 0 }}>
          <AlertCircle size={16} aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {file.error_message && (
        <div className="dw-notice dw-notice-warn" role="status" style={{ marginTop: 0 }}>
          <AlertCircle size={16} aria-hidden="true" />
          <span>{file.error_message}</span>
        </div>
      )}

      {metaError && (
        <div className="dw-notice dw-notice-error" role="alert" style={{ marginTop: 0 }}>
          <AlertCircle size={16} aria-hidden="true" />
          <span>{metaError}</span>
        </div>
      )}

      <div className="bento-mobile-tabs" role="tablist" aria-label="File views">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'changes'}
          className={subTab === 'changes' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'}
          onClick={() => setSubTab('changes')}
        >
          <Clock size={14} aria-hidden="true" />
          <span>Activity</span>
          <span className="bento-pill-count">{changes.length}</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'preview'}
          className={subTab === 'preview' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'}
          onClick={() => setSubTab('preview')}
        >
          <FileText size={14} aria-hidden="true" />
          <span>Content</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'alerts'}
          className={subTab === 'alerts' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'}
          onClick={() => setSubTab('alerts')}
        >
          <Bell size={14} aria-hidden="true" />
          <span>Alerts</span>
          {activeWatchCount > 0 && <span className="bento-pill-count">{activeWatchCount}</span>}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'versions'}
          className={subTab === 'versions' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'}
          onClick={() => setSubTab('versions')}
        >
          <History size={14} aria-hidden="true" />
          <span>Versions</span>
          <span className="bento-pill-count">{versions.length}</span>
        </button>
      </div>

      {subTab === 'changes' && (
        <div className="dw-timeline">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={hasActiveIgnoreRules ? 'dw-btn dw-btn-primary dw-btn-sm' : 'dw-btn dw-btn-secondary dw-btn-sm'}
              onClick={() => setShowFilterBar((prev) => !prev)}
              aria-expanded={showFilterBar}
            >
              <Filter size={13} aria-hidden="true" />
              <span>
                {hasActiveIgnoreRules
                  ? `Filters active${activeIgnoreRules.ignoreWhitespace ? ' · ws' : ''}${activeIgnoreRules.patterns.length > 0 ? ` · ${activeIgnoreRules.patterns.length}` : ''}`
                  : 'Filter diffs'}
              </span>
            </button>
            {hasActiveIgnoreRules && (
              <button
                type="button"
                className="dw-btn dw-btn-ghost dw-btn-sm"
                onClick={() => persistIgnorePrefs(false, '')}
              >
                Clear filters
              </button>
            )}
          </div>

          {showFilterBar && (
            <div
              className="dw-card"
              style={{ padding: '0.65rem 0.85rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}
            >
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={ignoreWhitespace}
                  onChange={(e) => persistIgnorePrefs(e.target.checked, ignorePatternsInput)}
                />
                <span>Ignore whitespace-only edits</span>
              </label>
              <input
                type="text"
                className="dw-input"
                placeholder="Hide words or /regex/ separated by commas (e.g. Draft, /v\d+/)"
                value={ignorePatternsInput}
                onChange={(e) => persistIgnorePrefs(ignoreWhitespace, e.target.value)}
                aria-label="Diff ignore patterns"
              />
            </div>
          )}
          {metaLoading && changes.length === 0 ? (
            <div className="dw-card dw-empty-box">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <p>Loading activity...</p>
            </div>
          ) : changes.length === 0 ? (
            <div className="dw-card dw-empty-box">
              <p>No edits recorded yet. Changes will appear here automatically.</p>
            </div>
          ) : (
            changes.map((entry, idx) => {
              const note = cleanNote(entry.diff_json);
              const statsLine = formatStatsLine(entry.diff_stats, entry.change_type);
              const matchedVersion = versions.find((v) => v.id === entry.to_version_id) ?? null;
              const fromVersion = entry.from_version_id
                ? versions.find((v) => v.id === entry.from_version_id) ?? null
                : null;
              const headline = describeChangeType(entry.change_type, entry.diff_stats);
              const diffTitle = matchedVersion
                ? fromVersion
                  ? `Comparison Diff — Version #${matchedVersion.version_number} vs Version #${fromVersion.version_number}`
                  : `Snapshot — Version #${matchedVersion.version_number}`
                : headline;

              return (
                <article key={entry.id} className="dw-activity-card">
                  <div className="dw-timeline-top">
                    <div className="dw-activity-heading">
                      <span
                        className={
                          entry.change_type === 'initial'
                            ? 'dw-badge'
                            : 'dw-badge dw-badge-info'
                        }
                      >
                        {headline}
                      </span>
                      {matchedVersion && (
                        <span className="dw-activity-ver">Version {matchedVersion.version_number}</span>
                      )}
                      {(entry.ai_status === 'pending' || entry.ai_status === 'batched') && (
                        <span className="dw-badge dw-badge-info">
                          <Loader2 size={11} className="spin" aria-hidden="true" />
                          <span>Summarizing edits...</span>
                        </span>
                      )}
                      {entry.ai_status === 'failed' && (
                        <span
                          className="dw-badge dw-badge-warn"
                          title={entry.ai_error ?? 'Could not generate an AI summary.'}
                        >
                          Summary unavailable
                        </span>
                      )}
                      {entry.ai_status === 'skipped' && (
                        <span
                          className="dw-badge"
                          title={entry.ai_error ?? 'AI summary skipped for this update.'}
                        >
                          Summary skipped
                        </span>
                      )}
                    </div>
                    <span className="dw-helper-text">
                      {formatIST(entry.changed_at || entry.detected_at)}
                    </span>
                  </div>

                  {entry.ai_status === 'completed' && entry.ai_summary && idx > 0 && (
                    <div className="dw-ai-summary">
                      <div className="dw-ai-summary-label">
                        <Sparkles size={13} aria-hidden="true" />
                        <span>AI summary</span>
                      </div>
                      <p>{entry.ai_summary}</p>
                    </div>
                  )}

                  {note && <p className="dw-timeline-text">{note}</p>}

                  <DiffDetailView
                    changeId={entry.id}
                    inlineDiffJson={entry.diff_json}
                    diffStoragePath={entry.diff_storage_path}
                    defaultExpanded={idx === 0 && entry.change_type !== 'initial'}
                    ignoreRules={hasActiveIgnoreRules ? activeIgnoreRules : undefined}
                    title={diffTitle}
                    leftLabel={
                      fromVersion
                        ? `Version #${fromVersion.version_number}`
                        : 'Previous'
                    }
                    rightLabel={
                      matchedVersion
                        ? `Version #${matchedVersion.version_number} · ${formatIST(entry.changed_at || entry.detected_at)}`
                        : 'Updated'
                    }
                    statsSummary={statsLine || undefined}
                    onDownloadOriginal={
                      matchedVersion?.raw_upload_storage_path
                        ? () => {
                            if (matchedVersion.raw_upload_storage_path) {
                              void handleDownload(matchedVersion.raw_upload_storage_path);
                            }
                          }
                        : undefined
                    }
                    downloadingOriginal={
                      Boolean(matchedVersion?.raw_upload_storage_path) &&
                      downloadingPath === matchedVersion?.raw_upload_storage_path
                    }
                  />

                  <div className="dw-timeline-meta">
                    {(entry.author_name || entry.author_email) && (
                      <span>Edited by {entry.author_name || entry.author_email}</span>
                    )}
                    {statsLine && <span>{statsLine}</span>}
                    {matchedVersion?.snapshot_storage_path && (
                      <button
                        type="button"
                        className="dw-link-action"
                        onClick={() => {
                          setSelectedVersionId(matchedVersion.id);
                          setSubTab('preview');
                        }}
                      >
                        View content
                      </button>
                    )}
                  </div>
                </article>
              );
            })
          )}
        </div>
      )}

      {subTab === 'preview' && (
        <div className="dw-card dw-workspace-card">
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
        </div>
      )}

      {subTab === 'alerts' && (
        <div className="dw-card dw-workspace-card dw-panel-intro-wrap">
          <p className="dw-panel-intro">
            Get notified right away when specific words, numbers, or formulas appear or change in this file.
          </p>
          <WatchlistPanel
            userId={userId}
            fileId={file.id}
            sourceType={file.source_type}
            refreshSignal={refreshSignal}
            onActiveCountChange={handleWatchCountChange}
          />
        </div>
      )}

      {subTab === 'versions' && (
        <div className="dw-timeline">
          {versions.length >= 2 && (
            <article className="dw-activity-card" aria-label="Compare any two versions">
              <div className="dw-timeline-top">
                <div className="dw-activity-heading">
                  <span className="dw-version-title">Compare versions</span>
                </div>
              </div>
              <div className="dw-hub-actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                <select
                  className="dw-select"
                  aria-label="Base version"
                  value={compareFromId || (versions[versions.length - 1]?.id ?? '')}
                  onChange={(e) => setCompareFromId(e.target.value)}
                >
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      Base: v{v.version_number}
                    </option>
                  ))}
                </select>
                <select
                  className="dw-select"
                  aria-label="Target version"
                  value={compareToId || (versions[0]?.id ?? '')}
                  onChange={(e) => setCompareToId(e.target.value)}
                >
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      Target: v{v.version_number}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="dw-btn dw-btn-primary dw-btn-sm"
                  disabled={comparingVersions}
                  onClick={() => {
                    void handleCompareVersions();
                  }}
                >
                  {comparingVersions ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null}
                  <span>{comparingVersions ? 'Comparing...' : 'Compare'}</span>
                </button>
              </div>
              {compareError && (
                <div className="dw-notice dw-notice-error" role="alert" style={{ marginTop: '0.5rem' }}>
                  <AlertCircle size={15} aria-hidden="true" />
                  <span>{compareError}</span>
                </div>
              )}
              {compareResult && (
                <div style={{ marginTop: '0.65rem' }}>
                  <DiffDetailView
                    changeId={`compare-${compareResult.fromVer}-${compareResult.toVer}`}
                    inlineDiffJson={compareResult.result.payload as unknown as Record<string, unknown>}
                    diffStoragePath={null}
                    defaultExpanded
                    ignoreRules={hasActiveIgnoreRules ? activeIgnoreRules : undefined}
                    title={`Comparison Diff — v${compareResult.toVer} vs v${compareResult.fromVer}`}
                    leftLabel={`Version #${compareResult.fromVer}`}
                    rightLabel={`Version #${compareResult.toVer}`}
                    statsSummary={`+${compareResult.result.addedCount} added · -${compareResult.result.removedCount} removed · ${compareResult.result.editedCount} edited${compareResult.result.formulaChangedCount > 0 ? ` · ${compareResult.result.formulaChangedCount} formulas` : ''}${(compareResult.result.visualChangeCount ?? 0) > 0 ? ` · ${compareResult.result.visualChangeCount} visual/media` : ''}`}
                  />
                </div>
              )}
            </article>
          )}
          {metaLoading && versions.length === 0 ? (
            <div className="dw-card dw-empty-box">
              <Loader2 size={20} className="spin" aria-hidden="true" />
              <p>Loading versions...</p>
            </div>
          ) : versions.length === 0 ? (
            <div className="dw-card dw-empty-box">
              <p>No saved versions yet.</p>
            </div>
          ) : (
            versions.map((ver, idx) => {
              const isLatest = idx === 0;
              const isSelected = activeVersion?.id === ver.id;
              return (
                <article key={ver.id} className="dw-activity-card">
                  <div className="dw-timeline-top">
                    <div className="dw-activity-heading">
                      <span className="dw-version-title">Version {ver.version_number}</span>
                      {isLatest && <span className="dw-badge dw-badge-ok">Current</span>}
                      <span className="dw-badge">{versionOriginLabel(ver.origin)}</span>
                    </div>
                    <span className="dw-helper-text">
                      {formatIST(ver.source_modified_at || ver.detected_at)}
                    </span>
                  </div>

                  <div className="dw-timeline-meta">
                    {(ver.author_name || ver.author_email) && (
                      <span>By {ver.author_name || ver.author_email}</span>
                    )}
                    <span title={ver.content_hash || undefined}>
                      {formatBytes(ver.snapshot_compressed_bytes)} saved
                    </span>
                    {ver.raw_upload_size_bytes > 0 && (
                      <span>Original file: {formatBytes(ver.raw_upload_size_bytes)}</span>
                    )}
                  </div>

                  <div className="dw-hub-actions">
                    {ver.snapshot_storage_path && (
                      <button
                        type="button"
                        className={
                          isSelected ? 'dw-btn dw-btn-primary dw-btn-sm' : 'dw-btn dw-btn-secondary dw-btn-sm'
                        }
                        onClick={() => {
                          setSelectedVersionId(ver.id);
                          setSubTab('preview');
                        }}
                      >
                        {isSelected ? 'Viewing content' : 'Open version'}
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
