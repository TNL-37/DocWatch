import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Clock,
  FileText,
  FolderOpen,
  History,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  X
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { AddSourceModal, type ModalMode } from '../components/AddSourceModal';
import { AlertDigestBar } from '../components/AlertDigestBar';
import { AlertsInbox } from '../components/AlertsInbox';
import { AppShell } from '../components/AppShell';
import {
  FileWorkspace,
  type ActiveWorkspaceMeta,
  type WorkspaceTab
} from '../components/FileWorkspace';
import { GoogleConnectCard } from '../components/GoogleConnectCard';
import { SourceIcon } from '../components/SourceIcon';
import { StorageMeter } from '../components/StorageMeter';
import { useAuth } from '../hooks/useAuth';
import {
  activateOrOpenTab,
  fetchStorageUsage,
  listTrackedFiles,
  listUserTabs
} from '../lib/filesApi';
import { accessModeLabel, sourceTypeLabel } from '../lib/format';
import { supabase } from '../lib/supabase';
import { decodeReadOnlyShareToken } from '../lib/shareLink';
import { formatIST } from '../lib/time';
import {
  deleteWatchAlert,
  listWatchAlerts,
  markAlertRead,
  markAllAlertsRead,
  syncFileNow
} from '../lib/watchApi';
import '../styles/workspace.css';
import '../styles/phase3.css';
import '../styles/bento.css';
import type { StorageUsage, TrackedFile, UserTab } from '../types/files';
import type { WatchAlert } from '../types/watch';

const AUTO_CHECK_INTERVAL_MS = 20_000;

function hasVisibleFileChange(prev: TrackedFile, next: Partial<TrackedFile>): boolean {
  if (next.title !== undefined && next.title !== prev.title) return true;
  if (next.status !== undefined && next.status !== prev.status) return true;
  if (
    next.latest_version_number !== undefined &&
    next.latest_version_number !== prev.latest_version_number
  ) {
    return true;
  }
  if (
    next.last_content_hash !== undefined &&
    next.last_content_hash !== prev.last_content_hash
  ) {
    return true;
  }
  if (next.last_synced_at !== undefined && next.last_synced_at !== prev.last_synced_at) {
    return true;
  }
  if (
    next.total_compressed_bytes !== undefined &&
    next.total_compressed_bytes !== prev.total_compressed_bytes
  ) {
    return true;
  }
  if (next.error_message !== undefined && next.error_message !== prev.error_message) {
    return true;
  }
  if (
    next.latest_raw_storage_path !== undefined &&
    next.latest_raw_storage_path !== prev.latest_raw_storage_path
  ) {
    return true;
  }
  if (
    next.can_read_revisions !== undefined &&
    next.can_read_revisions !== prev.can_read_revisions
  ) {
    return true;
  }
  return false;
}

interface ModalRequest {
  key: number;
  mode: ModalMode;
  updateTargetFile: TrackedFile | null;
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) {
    return 'Not checked yet';
  }
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) {
    return formatIST(iso);
  }
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 60) {
    return 'Just now';
  }
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) {
    return `${diffMin}m ago`;
  }
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) {
    return `${diffHr}h ago`;
  }
  return formatIST(iso);
}

export function DashboardPage() {
  const { user, googleConnection, accountNotice } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const userId = user?.id ?? null;

  const [files, setFiles] = useState<TrackedFile[]>([]);
  const [tabs, setTabs] = useState<UserTab[]>([]);
  const [alerts, setAlerts] = useState<WatchAlert[]>([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageLoading, setStorageLoading] = useState(true);
  const [syncingAll, setSyncingAll] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [modalRequest, setModalRequest] = useState<ModalRequest | null>(null);
  const [workspaceRefreshSignal, setWorkspaceRefreshSignal] = useState(0);
  const [fileFilter, setFileFilter] = useState<'all' | 'docs' | 'sheets' | 'uploads'>('all');
  const [activeSubTab, setActiveSubTab] = useState<WorkspaceTab>('changes');
  const [workspaceMeta, setWorkspaceMeta] = useState<ActiveWorkspaceMeta | null>(null);
  const [alertsHighlight, setAlertsHighlight] = useState(false);
  const alertsRailRef = useRef<HTMLDivElement | null>(null);
  const topSearchRef = useRef<HTMLInputElement | null>(null);

  const handleMetaChange = useCallback((meta: ActiveWorkspaceMeta) => {
    setWorkspaceMeta(meta);
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        topSearchRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const googleConnected =
    googleConnection?.status === 'connected' && googleConnection.has_drive_readonly;
  const isFileScopeOnly = Boolean(
    googleConnection?.scopes.includes('https://www.googleapis.com/auth/drive.file') &&
      !googleConnection.scopes.includes('https://www.googleapis.com/auth/drive.readonly')
  );
  const hasLiveLinks = useMemo(
    () => files.some((item) => item.access_mode !== 'uploaded' && item.status !== 'paused'),
    [files]
  );
  const autoSyncInFlightRef = useRef(false);
  const hasLiveLinksRef = useRef(false);
  const lastAutoCheckRef = useRef(0);
  const filesRef = useRef<TrackedFile[]>([]);
  const reloadTimerRef = useRef<number | null>(null);
  const unreadAlertsCount = useMemo(
    () => alerts.filter((alert) => !alert.is_read).length,
    [alerts]
  );
  const fileTitlesById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const f of files) {
      map[f.id] = f.title;
    }
    return map;
  }, [files]);

  const reloadAllData = useCallback(async (uid: string, silent = false) => {
    if (!silent) {
      setStorageLoading(true);
    }
    setLoadError(null);
    setStorageError(null);

    try {
      const [nextFiles, nextTabs, nextAlerts] = await Promise.all([
        listTrackedFiles(uid),
        listUserTabs(uid),
        listWatchAlerts(uid, 40)
      ]);
      setFiles(nextFiles);
      setTabs(nextTabs);
      setAlerts(nextAlerts);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not load your files.');
    } finally {
      setLoading(false);
    }

    try {
      const usage = await fetchStorageUsage();
      setStorageUsage(usage);
    } catch (err) {
      setStorageError(err instanceof Error ? err.message : 'Could not read storage usage.');
    } finally {
      setStorageLoading(false);
    }
  }, []);

  useEffect(() => {
    filesRef.current = files;
  }, [files]);

  const scheduleReload = useCallback(
    (uid: string) => {
      if (reloadTimerRef.current !== null) {
        return;
      }
      reloadTimerRef.current = window.setTimeout(() => {
        reloadTimerRef.current = null;
        void reloadAllData(uid, true);
      }, 300);
    },
    [reloadAllData]
  );

  useEffect(() => {
    if (!userId) {
      return;
    }
    let active = true;
    const init = async () => {
      if (!active) {
        return;
      }
      await reloadAllData(userId);
    };
    void init();
    return () => {
      active = false;
    };
  }, [reloadAllData, userId]);

  useEffect(() => {
    if (!userId || !supabase) {
      return;
    }
    const client = supabase;
    const channel = client
      .channel(`docwatch-hub-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'tracked_files', filter: `user_id=eq.${userId}` },
        (payload) => {
          if (payload.eventType === 'UPDATE') {
            const nextRow = payload.new as Partial<TrackedFile> | null | undefined;
            if (nextRow?.id) {
              const prevRow = filesRef.current.find((item) => item.id === nextRow.id);
              if (prevRow && !hasVisibleFileChange(prevRow, nextRow)) {
                return;
              }
            }
          }
          scheduleReload(userId);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_tabs', filter: `user_id=eq.${userId}` },
        () => {
          void listUserTabs(userId).then(setTabs).catch(() => undefined);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'file_changes', filter: `user_id=eq.${userId}` },
        () => {
          setWorkspaceRefreshSignal((prev) => prev + 1);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'watch_alerts', filter: `user_id=eq.${userId}` },
        () => {
          void listWatchAlerts(userId, 40).then(setAlerts).catch(() => undefined);
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'watch_rules', filter: `user_id=eq.${userId}` },
        () => {
          setWorkspaceRefreshSignal((prev) => prev + 1);
        }
      )
      .subscribe();

    return () => {
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
      void client.removeChannel(channel);
    };
  }, [scheduleReload, userId]);

  const handleOpenFile = useCallback(
    async (fileId: string) => {
      if (!userId) {
        return;
      }
      setAlertsOpen(false);
      setTabs((prev) => {
        const exists = prev.some((t) => t.file_id === fileId);
        const updated = prev.map((t) => ({ ...t, is_active: t.file_id === fileId }));
        if (exists) {
          return updated;
        }
        let maxPos = -1;
        for (const t of prev) {
          if (t.position > maxPos) {
            maxPos = t.position;
          }
        }
        return [
          ...updated,
          {
            user_id: userId,
            file_id: fileId,
            position: maxPos + 1,
            is_active: true,
            opened_at: new Date().toISOString()
          }
        ];
      });
      await activateOrOpenTab(userId, fileId, tabs).catch(() => undefined);
      void listUserTabs(userId).then(setTabs).catch(() => undefined);
    },
    [tabs, userId]
  );

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    hasLiveLinksRef.current = hasLiveLinks;
  }, [hasLiveLinks]);

  useEffect(() => {
    if (!userId) {
      return;
    }

    const runBackgroundCheck = async () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      if (!hasLiveLinksRef.current || autoSyncInFlightRef.current) {
        return;
      }
      const now = Date.now();
      if (now - lastAutoCheckRef.current < AUTO_CHECK_INTERVAL_MS - 1000) {
        return;
      }
      autoSyncInFlightRef.current = true;
      lastAutoCheckRef.current = now;
      try {
        const results = await syncFileNow();
        if (!isMountedRef.current) {
          return;
        }
        const changed = results.some(
          (r) => r.status === 'updated' || r.status === 'error' || r.status === 'access_lost'
        );
        if (changed) {
          await reloadAllData(userId, true);
          if (isMountedRef.current) {
            setWorkspaceRefreshSignal((prev) => prev + 1);
          }
        }
      } catch {
        // Silent retry on next 20s tick; manual check surfaces errors directly.
      } finally {
        autoSyncInFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void runBackgroundCheck();
    }, AUTO_CHECK_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void runBackgroundCheck();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [reloadAllData, userId]);

  // Open deep-linked file from push notifications (/?file=<uuid>)
  const fileParam = searchParams.get('file');
  useEffect(() => {
    if (!fileParam || loading || !userId) {
      return;
    }
    const targetExists = files.some((f) => f.id === fileParam);
    const next = new URLSearchParams(searchParams);
    next.delete('file');
    setSearchParams(next, { replace: true });
    if (!targetExists) {
      return;
    }
    const syncDeepLink = async () => {
      const currentTabs = await listUserTabs(userId).catch(() => []);
      await activateOrOpenTab(userId, fileParam, currentTabs).catch(() => undefined);
      const updatedTabs = await listUserTabs(userId).catch(() => null);
      if (isMountedRef.current && updatedTabs) {
        setTabs(updatedTabs);
      }
    };
    void syncDeepLink();
  }, [fileParam, files, loading, searchParams, setSearchParams, userId]);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((item) => {
      if (fileFilter === 'docs') {
        const isDoc =
          item.source_type === 'google_doc' ||
          item.source_type === 'upload_docx' ||
          item.source_type === 'upload_pdf' ||
          item.source_type === 'upload_txt';
        if (!isDoc) return false;
      } else if (fileFilter === 'sheets') {
        const isSheet =
          item.source_type === 'google_sheet' ||
          item.source_type === 'upload_xlsx' ||
          item.source_type === 'upload_csv';
        if (!isSheet) return false;
      } else if (fileFilter === 'uploads') {
        if (item.access_mode !== 'uploaded') return false;
      }

      if (!q) {
        return true;
      }
      const hay = `${item.title} ${sourceTypeLabel(item.source_type)} ${accessModeLabel(item.access_mode)} ${item.status}`.toLowerCase();
      return hay.includes(q);
    });
  }, [files, searchQuery, fileFilter]);

  const unreadByFile = useMemo(() => {
    const map = new Map<string, WatchAlert>();
    for (const alert of alerts) {
      if (!alert.is_read && !map.has(alert.file_id)) {
        map.set(alert.file_id, alert);
      }
    }
    return map;
  }, [alerts]);

  const activeFile = useMemo(() => {
    const activeTab = tabs.find((t) => t.is_active);
    if (!activeTab) {
      return null;
    }
    return files.find((f) => f.id === activeTab.file_id) ?? null;
  }, [files, tabs]);

  async function handleCheckAllUpdates() {
    if (!userId) {
      return;
    }
    if (autoSyncInFlightRef.current) {
      setToastNotice('Already checking for updates — results will appear in a moment.');
      return;
    }
    autoSyncInFlightRef.current = true;
    lastAutoCheckRef.current = Date.now();
    setSyncingAll(true);
    setLoadError(null);
    try {
      const results = await syncFileNow();
      if (results.length === 0) {
        setToastNotice('No Google links to check right now.');
      } else {
        const updatedCount = results.filter((r) => r.status === 'updated').length;
        const unchangedCount = results.filter((r) => r.status === 'unchanged').length;
        const errorCount = results.filter((r) => r.status === 'error' || r.status === 'access_lost').length;
        const parts = [`Checked ${results.length} file${results.length === 1 ? '' : 's'}`];
        if (updatedCount > 0) parts.push(`${updatedCount} updated`);
        if (unchangedCount > 0) parts.push(`${unchangedCount} up to date`);
        if (errorCount > 0) parts.push(`${errorCount} need attention`);
        setToastNotice(`${parts.join(' · ')}.`);
      }
      await reloadAllData(userId);
      setWorkspaceRefreshSignal((prev) => prev + 1);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not check for updates.');
    } finally {
      autoSyncInFlightRef.current = false;
      setSyncingAll(false);
    }
  }

  function openModal(mode: ModalMode, updateTargetFile: TrackedFile | null = null) {
    setModalRequest({
      key: Date.now(),
      mode,
      updateTargetFile
    });
  }

  const currentMeta =
    activeFile && workspaceMeta?.fileId === activeFile.id ? workspaceMeta : null;
  const aiEntry = currentMeta?.latestAiChange ?? null;

  function focusAlertsRail() {
    setAlertsOpen(true);
    if (alertsRailRef.current) {
      alertsRailRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      setAlertsHighlight(true);
      window.setTimeout(() => setAlertsHighlight(false), 1200);
    }
  }

  const topBarCenter = activeFile ? (
    <div role="tablist" aria-label="Workspace views" style={{ display: 'inline-flex', gap: '0.2rem' }}>
      <button
        type="button"
        role="tab"
        aria-selected={activeSubTab === 'changes'}
        className={
          activeSubTab === 'changes' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'
        }
        onClick={() => setActiveSubTab('changes')}
      >
        <Clock size={14} aria-hidden="true" />
        <span>Activity</span>
        {currentMeta && <span className="bento-pill-count">{currentMeta.changesCount}</span>}
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={activeSubTab === 'preview'}
        className={
          activeSubTab === 'preview' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'
        }
        onClick={() => setActiveSubTab('preview')}
      >
        <FileText size={14} aria-hidden="true" />
        <span>Content</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={activeSubTab === 'alerts'}
        className={
          activeSubTab === 'alerts' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'
        }
        onClick={() => setActiveSubTab('alerts')}
      >
        <Bell size={14} aria-hidden="true" />
        <span>Alerts</span>
        {currentMeta && currentMeta.activeWatchCount > 0 && (
          <span className="bento-pill-count">{currentMeta.activeWatchCount}</span>
        )}
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={activeSubTab === 'versions'}
        className={
          activeSubTab === 'versions' ? 'bento-pill-tab bento-pill-tab-active' : 'bento-pill-tab'
        }
        onClick={() => setActiveSubTab('versions')}
      >
        <History size={14} aria-hidden="true" />
        <span>Versions</span>
        {currentMeta && <span className="bento-pill-count">{currentMeta.versionsCount}</span>}
      </button>
    </div>
  ) : null;

  const topBarSearch = (
    <div className="bento-top-search">
      <Search size={14} className="bento-top-search-icon" aria-hidden="true" />
      <input
        ref={topSearchRef}
        type="text"
        className="bento-top-search-input"
        placeholder="Search files... (Ctrl+K)"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        aria-label="Search tracked files"
      />
      {searchQuery && (
        <button
          type="button"
          className="bento-top-search-clear"
          onClick={() => setSearchQuery('')}
          aria-label="Clear search"
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );

  const topBarExtra = (
    <>
      <button
        type="button"
        className={hasLiveLinks ? 'bento-live-pill' : 'bento-live-pill bento-live-pill-idle'}
        onClick={() => {
          void handleCheckAllUpdates();
        }}
        disabled={syncingAll}
        title="Check all Google Docs, Sheets, and Drive links for updates"
      >
        {syncingAll ? (
          <Loader2 size={13} className="spin" aria-hidden="true" />
        ) : hasLiveLinks ? (
          <span className="dw-live-dot" aria-hidden="true" />
        ) : (
          <RefreshCw size={13} aria-hidden="true" />
        )}
        <span className="bento-live-pill-text">
          {syncingAll ? 'Checking...' : hasLiveLinks ? 'Syncing Live (20s)' : 'Check updates'}
        </span>
      </button>

      <button
        type="button"
        className="bento-add-btn"
        onClick={() => openModal('link')}
      >
        <Plus size={15} aria-hidden="true" />
        <span className="bento-add-label">Add Source</span>
      </button>

      <button
        type="button"
        className="bento-icon-btn"
        onClick={focusAlertsRail}
        aria-label={
          unreadAlertsCount > 0
            ? `Alerts (${unreadAlertsCount} unread)`
            : 'Alerts'
        }
        title="Recent Alerts & Events"
      >
        <Bell size={16} aria-hidden="true" />
        {unreadAlertsCount > 0 && (
          <span className="bento-icon-badge">{unreadAlertsCount > 9 ? '9+' : unreadAlertsCount}</span>
        )}
      </button>
    </>
  );

  return (
    <AppShell
      variant="bento"
      topBarCenter={topBarCenter}
      topBarSearch={topBarSearch}
      topBarExtra={topBarExtra}
    >
      <div className="dw-app">
        <div className="bento-grid">
          <aside className="bento-sidebar" aria-label="Your tracked files">
            <button
              type="button"
              className="bento-sidebar-cta"
              onClick={() => openModal('link')}
            >
              <Plus size={15} aria-hidden="true" />
              <span>Add Link / File</span>
            </button>

            <div className="bento-filter-pills" role="group" aria-label="Filter files by type">
              {(['all', 'docs', 'sheets', 'uploads'] as const).map((key) => {
                const label =
                  key === 'all'
                    ? 'All'
                    : key === 'docs'
                      ? 'Docs'
                      : key === 'sheets'
                        ? 'Sheets'
                        : 'Uploads';
                return (
                  <button
                    key={key}
                    type="button"
                    className={
                      fileFilter === key
                        ? 'bento-filter-pill bento-filter-pill-active'
                        : 'bento-filter-pill'
                    }
                    onClick={() => setFileFilter(key)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {files.length > 0 && (
              <div className="dw-search-box">
                <Search size={14} className="dw-search-icon" aria-hidden="true" />
                <input
                  type="text"
                  className="dw-search-input"
                  placeholder="Filter list..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  aria-label="Filter files"
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="dw-search-clear"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}

            <div className="bento-sidebar-label">
              <span>Tracked Files</span>
              <span className="dw-helper-text">{filteredFiles.length}</span>
            </div>

            {loading ? (
              <div className="dw-empty-box dw-empty-compact">
                <Loader2 size={18} className="spin" aria-hidden="true" />
                <p>Loading files...</p>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="dw-empty-box dw-empty-compact">
                <p>
                  {searchQuery.trim() || fileFilter !== 'all'
                    ? 'No matching files.'
                    : 'No files yet. Click Add Link / File to begin tracking.'}
                </p>
              </div>
            ) : (
              <div className="bento-file-list">
                {filteredFiles.map((item) => {
                  const isActive = activeFile?.id === item.id;
                  const unreadAlert = unreadByFile.get(item.id);
                  const showStatusDot = item.status !== 'active';
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={
                        isActive ? 'bento-file-card bento-file-card-active' : 'bento-file-card'
                      }
                      onClick={() => {
                        void handleOpenFile(item.id);
                      }}
                    >
                      <SourceIcon sourceType={item.source_type} />
                      <div className="dw-file-row-body">
                        <span className="dw-file-row-title" title={item.title}>
                          {item.title}
                        </span>
                        <span className="dw-file-row-meta">
                          {showStatusDot && (
                            <span
                              className={`dw-status-dot dw-dot-${item.status}`}
                              aria-hidden="true"
                            />
                          )}
                          <span>{formatRelativeTime(item.last_synced_at || item.updated_at)}</span>
                        </span>
                      </div>
                      {unreadAlert ? (
                        <span
                          className="bento-file-badge bento-file-badge-alert"
                          title={unreadAlert.title}
                        >
                          {unreadAlert.location ? unreadAlert.location.slice(0, 8) : 'Alert'}
                        </span>
                      ) : item.latest_version_number > 0 ? (
                        <span
                          className={
                            isActive
                              ? 'bento-file-badge bento-file-badge-ok'
                              : 'bento-file-badge'
                          }
                        >
                          v{item.latest_version_number}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="bento-sidebar-footer">
              <StorageMeter usage={storageUsage} loading={storageLoading} error={storageError} />
            </div>
          </aside>

          <main className="dw-main-canvas">
            {activeFile && googleConnection?.status === 'needs_reauth' && (
              <div className="dw-notice dw-notice-warn" role="status" style={{ marginTop: 0 }}>
                <AlertCircle size={16} aria-hidden="true" />
                <span>
                  Google Drive access expired.{' '}
                  <Link to="/settings" className="dw-inline-link">
                    Reconnect in Settings
                  </Link>{' '}
                  to keep tracking edits automatically.
                </span>
              </div>
            )}

            {accountNotice && (
              <div className="dw-notice dw-notice-info" role="status" style={{ marginTop: 0 }}>
                <AlertCircle size={16} aria-hidden="true" />
                <span>{accountNotice}</span>
              </div>
            )}

            {(() => {
              const shareToken = searchParams.get('share');
              const shared = shareToken ? decodeReadOnlyShareToken(shareToken) : null;
              if (!shared) return null;
              return (
                <div className="dw-notice dw-notice-info" role="status" style={{ marginTop: 0 }}>
                  <FileText size={16} aria-hidden="true" />
                  <span style={{ flex: 1 }}>
                    Snapshot deep link preview (URL-encoded, unverified): <strong>{shared.title}</strong> (v{shared.version})
                    {shared.summary ? ` — ${shared.summary}` : ''}
                  </span>
                  <button
                    type="button"
                    className="dw-btn dw-btn-ghost dw-btn-icon"
                    onClick={() => {
                      const next = new URLSearchParams(searchParams);
                      next.delete('share');
                      setSearchParams(next, { replace: true });
                    }}
                    aria-label="Dismiss snapshot preview"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })()}

            {toastNotice && (
              <div className="dw-notice dw-notice-success" role="status" style={{ marginTop: 0 }}>
                <CheckCircle2 size={16} aria-hidden="true" />
                <span style={{ flex: 1 }}>{toastNotice}</span>
                <button
                  type="button"
                  className="dw-btn dw-btn-ghost dw-btn-icon"
                  onClick={() => setToastNotice(null)}
                  aria-label="Dismiss message"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}

            {loadError && (
              <div className="dw-notice dw-notice-error" role="alert" style={{ marginTop: 0 }}>
                <AlertCircle size={16} aria-hidden="true" />
                <span>{loadError}</span>
              </div>
            )}

            {alertsOpen && userId && (
              <div style={{ display: 'none' }} aria-hidden="true" />
            )}

            {activeFile && userId ? (
              <FileWorkspace
                key={activeFile.id}
                userId={userId}
                file={activeFile}
                refreshSignal={workspaceRefreshSignal}
                activeSubTab={activeSubTab}
                onSubTabChange={setActiveSubTab}
                onMetaChange={handleMetaChange}
                onRenamed={(updated) => {
                  setFiles((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
                  setToastNotice(`Renamed to "${updated.title}".`);
                }}
                onRemoved={(removedId) => {
                  setFiles((prev) => prev.filter((item) => item.id !== removedId));
                  setTabs((prev) => prev.filter((tab) => tab.file_id !== removedId));
                  setAlerts((prev) => prev.filter((alert) => alert.file_id !== removedId));
                  setWorkspaceMeta(null);
                  setToastNotice('Stopped tracking and removed stored history.');
                  if (userId) {
                    void reloadAllData(userId);
                  }
                }}
                onRequestNewVersion={(targetFile) => openModal('upload', targetFile)}
                onSynced={(notice) => {
                  setToastNotice(notice);
                  setWorkspaceRefreshSignal((prev) => prev + 1);
                  void reloadAllData(userId);
                }}
              />
            ) : (
              <div className="dw-welcome-stack">
                <section className="dw-card dw-welcome-card">
                  <div className="dw-welcome-head">
                    <h1>{files.length === 0 ? 'Start watching a file' : 'Select a file to inspect'}</h1>
                    <p>
                      DocWatch automatically spots edits, saves a timeline of every version, and writes plain-English AI summaries.
                    </p>
                  </div>

                  <div className="dw-quick-grid">
                    <button
                      type="button"
                      className="dw-quick-card"
                      onClick={() => openModal('link')}
                    >
                      <span className="dw-quick-icon dw-tone-doc">
                        <Link2 size={18} aria-hidden="true" />
                      </span>
                      <strong>Paste a Google link</strong>
                      <span>Watch any Google Doc, Sheet, or Drive URL for changes.</span>
                    </button>

                    <button
                      type="button"
                      className="dw-quick-card"
                      onClick={() => openModal('drive')}
                    >
                      <span className="dw-quick-icon dw-tone-sheet">
                        <FolderOpen size={18} aria-hidden="true" />
                      </span>
                      <strong>Pick from Google Drive</strong>
                      <span>Browse your Drive files and add one in a single click.</span>
                    </button>

                    <button
                      type="button"
                      className="dw-quick-card"
                      onClick={() => openModal('upload')}
                    >
                      <span className="dw-quick-icon dw-tone-pdf">
                        <Upload size={18} aria-hidden="true" />
                      </span>
                      <strong>Upload a file</strong>
                      <span>Drop in a .docx, .xlsx, .csv, .pdf, or .txt (up to 50 MB).</span>
                    </button>
                  </div>
                </section>

                <GoogleConnectCard returnTo="/" />
              </div>
            )}
          </main>

          <aside className="bento-right-rail" aria-label="AI summary and recent alerts">
            <section className="bento-ai-card" aria-label="AI Change Summary">
              <div className="bento-ai-head">
                <Sparkles size={16} style={{ color: 'var(--dw-accent)' }} aria-hidden="true" />
                <h2>AI Change Summary</h2>
              </div>

              {!activeFile ? (
                <p className="bento-ai-body">
                  Select any tracked file to view its latest plain-English Gemini change summary and diff highlights.
                </p>
              ) : aiEntry && aiEntry.ai_status === 'completed' && aiEntry.ai_summary ? (
                <>
                  <p className="bento-ai-sub">
                    Summarized via {aiEntry.ai_model || 'gemini-3.5-flash-lite'} ·{' '}
                    {formatIST(aiEntry.changed_at || aiEntry.detected_at)}
                  </p>
                  <p className="bento-ai-body">{aiEntry.ai_summary}</p>
                  <div className="bento-ai-chips">
                    {currentMeta && currentMeta.addedCount > 0 && (
                      <span className="dw-badge dw-badge-ok">
                        +{currentMeta.addedCount} additions
                      </span>
                    )}
                    {currentMeta && currentMeta.removedCount > 0 && (
                      <span className="dw-badge dw-badge-danger">
                        -{currentMeta.removedCount} removals
                      </span>
                    )}
                    {activeFile.latest_version_number > 0 && (
                      <span className="dw-badge">v{activeFile.latest_version_number}</span>
                    )}
                  </div>
                </>
              ) : aiEntry && (aiEntry.ai_status === 'pending' || aiEntry.ai_status === 'batched') ? (
                <div className="dw-hub-actions" style={{ gap: '0.45rem' }}>
                  <Loader2 size={15} className="spin" aria-hidden="true" />
                  <p className="bento-ai-body">Summarizing recent edits...</p>
                </div>
              ) : aiEntry && aiEntry.ai_status === 'failed' ? (
                <p className="bento-ai-body">
                  {aiEntry.ai_error || 'Could not generate an AI summary for the latest batch.'}
                </p>
              ) : aiEntry && aiEntry.ai_status === 'skipped' ? (
                <p className="bento-ai-body">
                  {aiEntry.ai_error || 'AI summary skipped for the latest update.'}
                </p>
              ) : (
                <p className="bento-ai-body">
                  No AI summary yet for <strong>{activeFile.title}</strong>. Summaries generate automatically in 2-minute batches whenever edits are detected.
                </p>
              )}
            </section>

            <div
              ref={alertsRailRef}
              className={
                alertsHighlight
                  ? 'bento-rail-alerts bento-rail-alerts-flash'
                  : 'bento-rail-alerts'
              }
            >
              {userId && (
                <>
                  <AlertDigestBar alerts={alerts} fileTitlesById={fileTitlesById} />
                  <AlertsInbox
                  variant="rail"
                  alerts={alerts}
                  unreadCount={unreadAlertsCount}
                  onOpenAlert={(alert) => {
                    if (!alert.is_read) {
                      setAlerts((prev) =>
                        prev.map((item) => (item.id === alert.id ? { ...item, is_read: true } : item))
                      );
                      void markAlertRead(userId, alert.id).catch(() => undefined);
                    }
                    setActiveSubTab('changes');
                    void handleOpenFile(alert.file_id);
                  }}
                  onMarkAllRead={() => {
                    setAlerts((prev) => prev.map((item) => ({ ...item, is_read: true })));
                    void markAllAlertsRead(userId).catch(() => undefined);
                  }}
                  onDeleteAlert={(alertId) => {
                    setAlerts((prev) => prev.filter((item) => item.id !== alertId));
                    void deleteWatchAlert(userId, alertId).catch(() => undefined);
                  }}
                  />
                </>
              )}
            </div>
          </aside>
        </div>

        {modalRequest && userId && (
          <AddSourceModal
            key={modalRequest.key}
            userId={userId}
            googleConnected={googleConnected}
            isFileScopeOnly={isFileScopeOnly}
            initialMode={modalRequest.mode}
            updateTargetFile={modalRequest.updateTargetFile}
            onClose={() => setModalRequest(null)}
            onComplete={({ file, notice, shouldRefreshVersions }) => {
              setModalRequest(null);
              setToastNotice(notice);
              setFiles((prev) => {
                const exists = prev.some((item) => item.id === file.id);
                return exists
                  ? prev.map((item) => (item.id === file.id ? file : item))
                  : [file, ...prev];
              });
              if (shouldRefreshVersions) {
                setWorkspaceRefreshSignal((prev) => prev + 1);
              }
              void reloadAllData(userId);
            }}
          />
        )}
      </div>
    </AppShell>
  );
}
