import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  Clock,
  FolderOpen,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { AddSourceModal, type ModalMode } from '../components/AddSourceModal';
import { AlertsInbox } from '../components/AlertsInbox';
import { AppShell } from '../components/AppShell';
import { FileWorkspace } from '../components/FileWorkspace';
import { GoogleConnectCard } from '../components/GoogleConnectCard';
import { SourceIcon } from '../components/SourceIcon';
import { StorageMeter } from '../components/StorageMeter';
import { useAuth } from '../hooks/useAuth';
import {
  activateOrOpenTab,
  closeUserTab,
  fetchStorageUsage,
  listTrackedFiles,
  listUserTabs
} from '../lib/filesApi';
import { accessModeLabel, sourceTypeLabel } from '../lib/format';
import { supabase } from '../lib/supabase';
import { formatCurrentIST, formatIST } from '../lib/time';
import {
  deleteWatchAlert,
  listWatchAlerts,
  markAlertRead,
  markAllAlertsRead,
  syncFileNow
} from '../lib/watchApi';
import '../styles/workspace.css';
import '../styles/phase3.css';
import type { StorageUsage, TrackedFile, UserTab } from '../types/files';
import type { WatchAlert } from '../types/watch';

interface ModalRequest {
  key: number;
  mode: ModalMode;
  updateTargetFile: TrackedFile | null;
}

export function DashboardPage() {
  const { user, profile, googleConnection, accountNotice, refreshAccountData } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const userId = user?.id ?? null;

  const [files, setFiles] = useState<TrackedFile[]>([]);
  const [tabs, setTabs] = useState<UserTab[]>([]);
  const [alerts, setAlerts] = useState<WatchAlert[]>([]);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [storageUsage, setStorageUsage] = useState<StorageUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [storageLoading, setStorageLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [modalRequest, setModalRequest] = useState<ModalRequest | null>(null);
  const [workspaceRefreshSignal, setWorkspaceRefreshSignal] = useState(0);

  const googleConnected =
    googleConnection?.status === 'connected' && googleConnection.has_drive_readonly;
  const unreadAlertsCount = useMemo(
    () => alerts.filter((alert) => !alert.is_read).length,
    [alerts]
  );

  const reloadAllData = useCallback(async (uid: string) => {
    setStorageLoading(true);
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
      setLoadError(err instanceof Error ? err.message : 'Could not load tracked files.');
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
        () => {
          void reloadAllData(userId);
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
      void client.removeChannel(channel);
    };
  }, [reloadAllData, userId]);

  const handleOpenFile = useCallback(
    async (fileId: string) => {
      if (!userId) {
        return;
      }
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

  // Open deep-linked file from device push notifications (/?file=<uuid>)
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

  const greetingName =
    profile?.full_name ||
    (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '') ||
    user?.email ||
    'there';

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return files;
    }
    return files.filter((item) => {
      const hay = `${item.title} ${sourceTypeLabel(item.source_type)} ${accessModeLabel(item.access_mode)} ${item.status}`.toLowerCase();
      return hay.includes(q);
    });
  }, [files, searchQuery]);

  const openTabsWithFiles = useMemo(() => {
    const fileMap = new Map<string, TrackedFile>();
    for (const f of files) {
      fileMap.set(f.id, f);
    }
    return tabs
      .map((tab) => ({ tab, file: fileMap.get(tab.file_id) ?? null }))
      .filter((entry): entry is { tab: UserTab; file: TrackedFile } => entry.file !== null);
  }, [files, tabs]);

  const activeFile = useMemo(() => {
    const activeEntry = openTabsWithFiles.find((entry) => entry.tab.is_active);
    return activeEntry?.file ?? null;
  }, [openTabsWithFiles]);

  async function handleRefresh() {
    if (!userId) {
      return;
    }
    setRefreshing(true);
    await Promise.all([refreshAccountData(), reloadAllData(userId)]);
    setWorkspaceRefreshSignal((prev) => prev + 1);
    setRefreshing(false);
  }

  async function handleSyncAllLinks() {
    if (!userId) {
      return;
    }
    setSyncingAll(true);
    setLoadError(null);
    try {
      const results = await syncFileNow();
      if (results.length === 0) {
        setToastNotice('No active Google Docs, Sheets, or Drive links to sync.');
      } else {
        const updatedCount = results.filter((r) => r.status === 'updated').length;
        const unchangedCount = results.filter((r) => r.status === 'unchanged').length;
        const errorCount = results.filter((r) => r.status === 'error' || r.status === 'access_lost').length;
        const parts = [`Checked ${results.length} link${results.length === 1 ? '' : 's'}`];
        if (updatedCount > 0) parts.push(`${updatedCount} updated`);
        if (unchangedCount > 0) parts.push(`${unchangedCount} unchanged`);
        if (errorCount > 0) parts.push(`${errorCount} need attention`);
        setToastNotice(`${parts.join(' · ')}.`);
      }
      await reloadAllData(userId);
      setWorkspaceRefreshSignal((prev) => prev + 1);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Could not sync links.');
    } finally {
      setSyncingAll(false);
    }
  }

  async function handleCloseTab(fileId: string) {
    if (!userId) {
      return;
    }
    const remaining = openTabsWithFiles.filter((entry) => entry.tab.file_id !== fileId);
    const wasActive = openTabsWithFiles.some(
      (entry) => entry.tab.file_id === fileId && entry.tab.is_active
    );
    const fallbackId = wasActive && remaining.length > 0 ? remaining[remaining.length - 1].file.id : null;

    setTabs((prev) =>
      prev
        .filter((t) => t.file_id !== fileId)
        .map((t) => ({
          ...t,
          is_active: fallbackId ? t.file_id === fallbackId : wasActive ? false : t.is_active
        }))
    );

    await closeUserTab(userId, fileId, fallbackId).catch(() => undefined);
  }

  function openModal(mode: ModalMode, updateTargetFile: TrackedFile | null = null) {
    setModalRequest({
      key: Date.now(),
      mode,
      updateTargetFile
    });
  }

  return (
    <AppShell>
      <div className="dw-hub">
        <header className="dw-hub-header">
          <div className="dw-hub-title-block">
            <h1>Welcome, {greetingName}</h1>
            <p className="dw-hub-subtitle">
              <Clock size={14} aria-hidden="true" />
              <span>{formatCurrentIST()}</span>
            </p>
          </div>

          <div className="dw-hub-actions">
            <div className="dw-search-box">
              <Search size={15} className="dw-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="dw-search-input"
                placeholder="Search tracked files..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search tracked files"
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

            <button
              type="button"
              className="dw-btn dw-btn-secondary"
              onClick={() => setAlertsOpen((prev) => !prev)}
            >
              <Bell size={15} aria-hidden="true" />
              <span>Alerts</span>
              {unreadAlertsCount > 0 && <span className="dw-unread-badge">{unreadAlertsCount}</span>}
            </button>

            <button
              type="button"
              className="dw-btn dw-btn-secondary"
              onClick={() => {
                void handleSyncAllLinks();
              }}
              disabled={syncingAll}
            >
              <RefreshCw size={15} className={syncingAll ? 'spin' : undefined} aria-hidden="true" />
              <span>{syncingAll ? 'Syncing...' : 'Sync links'}</span>
            </button>

            <button
              type="button"
              className="dw-btn dw-btn-secondary"
              onClick={() => {
                void handleRefresh();
              }}
              disabled={refreshing}
            >
              <RefreshCw size={15} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>

            <button
              type="button"
              className="dw-btn dw-btn-primary"
              onClick={() => openModal('link')}
            >
              <Plus size={16} aria-hidden="true" />
              <span>Add file / link</span>
            </button>
          </div>
        </header>

        {alertsOpen && userId && (
          <AlertsInbox
            alerts={alerts}
            unreadCount={unreadAlertsCount}
            onClose={() => setAlertsOpen(false)}
            onOpenAlert={(alert) => {
              setAlertsOpen(false);
              if (!alert.is_read) {
                setAlerts((prev) =>
                  prev.map((item) => (item.id === alert.id ? { ...item, is_read: true } : item))
                );
                void markAlertRead(userId, alert.id).catch(() => undefined);
              }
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
        )}

        {accountNotice && (
          <div className="dw-notice dw-notice-info" role="status" style={{ marginTop: 0 }}>
            <AlertCircle size={16} aria-hidden="true" />
            <span>{accountNotice}</span>
          </div>
        )}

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

        <StorageMeter usage={storageUsage} loading={storageLoading} error={storageError} />

        {openTabsWithFiles.length > 0 && (
          <nav className="dw-tabs-strip" aria-label="Open file tabs">
            {openTabsWithFiles.map(({ tab, file }) => (
              <div
                key={tab.file_id}
                className={tab.is_active ? 'dw-tab-item dw-tab-item-active' : 'dw-tab-item'}
              >
                <button
                  type="button"
                  className="dw-tab-open-btn"
                  onClick={() => {
                    void handleOpenFile(file.id);
                  }}
                  title={file.title}
                >
                  <span className={`dw-status-dot dw-dot-${file.status}`} aria-hidden="true" />
                  <SourceIcon sourceType={file.source_type} size="sm" />
                  <span className="dw-tab-title">{file.title}</span>
                </button>
                <button
                  type="button"
                  className="dw-tab-close-btn"
                  onClick={() => {
                    void handleCloseTab(file.id);
                  }}
                  aria-label={`Close ${file.title}`}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
          </nav>
        )}

        <div className="dw-workspace-grid">
          <aside className="dw-sidebar" aria-label="Tracked files">
            <div className="dw-sidebar-head">
              <h2>Tracked files</h2>
              <span className="dw-count-pill">
                {searchQuery.trim() ? `${filteredFiles.length} / ${files.length}` : files.length}
              </span>
            </div>

            {loading ? (
              <div className="dw-empty-box">
                <Loader2 size={20} className="spin" aria-hidden="true" />
                <p>Loading files...</p>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="dw-empty-box">
                <p>
                  {searchQuery.trim()
                    ? `No tracked files match "${searchQuery.trim()}".`
                    : 'No files tracked yet. Add a link, browse Drive, or upload a file.'}
                </p>
              </div>
            ) : (
              <div className="dw-file-list">
                {filteredFiles.map((item) => {
                  const isActive = activeFile?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={isActive ? 'dw-file-row dw-file-row-active' : 'dw-file-row'}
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
                          <span>v{item.latest_version_number}</span>
                          <span>·</span>
                          <span>{sourceTypeLabel(item.source_type)}</span>
                          <span>·</span>
                          <span>{formatIST(item.last_synced_at || item.updated_at)}</span>
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <main className="dw-main-panel">
            {activeFile && userId ? (
              <FileWorkspace
                key={activeFile.id}
                userId={userId}
                file={activeFile}
                refreshSignal={workspaceRefreshSignal}
                onRenamed={(updated) => {
                  setFiles((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
                  setToastNotice(`Renamed to "${updated.title}".`);
                }}
                onRemoved={(removedId) => {
                  setFiles((prev) => prev.filter((item) => item.id !== removedId));
                  setTabs((prev) => prev.filter((tab) => tab.file_id !== removedId));
                  setAlerts((prev) => prev.filter((alert) => alert.file_id !== removedId));
                  setToastNotice('File and its stored history were removed.');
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
              <>
                <section className="dw-card">
                  <div className="dw-quick-grid">
                    <button
                      type="button"
                      className="dw-quick-card"
                      onClick={() => openModal('link')}
                    >
                      <Link2 size={20} color="#2563eb" aria-hidden="true" />
                      <strong>Paste live link</strong>
                      <span>Track a Google Doc, Google Sheet, or Drive file URL with live updates.</span>
                    </button>
                    <button
                      type="button"
                      className="dw-quick-card"
                      onClick={() => openModal('drive')}
                    >
                      <FolderOpen size={20} color="#047857" aria-hidden="true" />
                      <strong>Browse Google Drive</strong>
                      <span>Search My Drive &amp; Shared with me to start tracking existing files.</span>
                    </button>
                    <button
                      type="button"
                      className="dw-quick-card"
                      onClick={() => openModal('upload')}
                    >
                      <Upload size={20} color="#7c3aed" aria-hidden="true" />
                      <strong>Upload file (50 MB)</strong>
                      <span>Resumable upload for .docx, .xlsx, .csv, .pdf, and .txt with version history.</span>
                    </button>
                  </div>
                </section>

                <GoogleConnectCard returnTo="/" />
              </>
            )}
          </main>
        </div>

        {modalRequest && userId && (
          <AddSourceModal
            key={modalRequest.key}
            userId={userId}
            googleConnected={googleConnected}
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
