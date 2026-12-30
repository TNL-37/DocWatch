import { useEffect, useState } from 'react';
import { Activity, AlertCircle, CheckCircle2, RefreshCw } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../lib/supabase';
import {
  summarizeSyncHealth,
  type SyncHealthLevel,
  type SyncHealthRow,
  type SyncHealthSummary
} from '../lib/syncHealth';
import { formatIST } from '../lib/time';

const LEVEL_LABEL: Record<SyncHealthLevel, string> = {
  healthy: 'Healthy',
  warning: 'Attention (stale or retrying)',
  degraded: 'Degraded (errors or access lost)',
  idle: 'No auto-synced files yet'
};

async function fetchSyncHealth(userId: string): Promise<SyncHealthSummary> {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  const { data, error } = await supabase
    .from('tracked_files')
    .select(
      'id, title, access_mode, status, last_checked_at, last_synced_at, error_message, consecutive_failures, next_check_after'
    )
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) {
    throw new Error(error.message || 'Could not load sync health.');
  }

  return summarizeSyncHealth((data ?? []) as SyncHealthRow[]);
}

export function SyncHealthCard() {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const [summary, setSummary] = useState<SyncHealthSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!userId) {
      return;
    }
    let active = true;
    const run = async () => {
      try {
        const result = await fetchSyncHealth(userId);
        if (!active) return;
        setSummary(result);
        setErrorText(null);
      } catch (err) {
        if (!active) return;
        setErrorText(err instanceof Error ? err.message : 'Could not load sync health.');
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [userId]);

  async function handleRefresh() {
    if (!userId) return;
    setRefreshing(true);
    try {
      const result = await fetchSyncHealth(userId);
      setSummary(result);
      setErrorText(null);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Could not refresh sync health.');
    } finally {
      setRefreshing(false);
    }
  }

  const levelColor =
    summary?.level === 'degraded'
      ? 'var(--error-text)'
      : summary?.level === 'healthy'
        ? 'var(--ok-text)'
        : 'var(--text)';

  return (
    <section className="surface-card" aria-label="Sync health">
      <div className="card-title-row">
        <Activity size={20} className="accent-icon" aria-hidden="true" />
        <h2>Sync health</h2>
      </div>

      <p className="card-body-text">
        Live status of background checks, backoff retries, and recent errors across your tracked
        files.
      </p>

      {errorText && (
        <div
          className="banner-error"
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            padding: '0.65rem 0.85rem',
            borderRadius: '10px',
            borderWidth: '1px',
            borderStyle: 'solid',
            marginBottom: '0.85rem',
            fontSize: '0.9rem'
          }}
        >
          <AlertCircle size={16} aria-hidden="true" />
          <span>{errorText}</span>
        </div>
      )}

      {loading && !summary ? (
        <p className="muted-text">Checking tracked files...</p>
      ) : summary ? (
        <>
          <ul className="spec-list">
            <li>
              <span>Overall status</span>
              <strong style={{ color: levelColor, display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                {summary.level === 'healthy' ? (
                  <CheckCircle2 size={15} aria-hidden="true" />
                ) : summary.level === 'degraded' || summary.level === 'warning' ? (
                  <AlertCircle size={15} aria-hidden="true" />
                ) : null}
                <span>{LEVEL_LABEL[summary.level]}</span>
              </strong>
            </li>
            <li>
              <span>Tracked files</span>
              <strong>
                {summary.totalFiles} ({summary.monitoredFiles} auto-synced, {summary.uploadedFiles}{' '}
                uploaded)
              </strong>
            </li>
            <li>
              <span>Active / paused</span>
              <strong>
                {summary.activeCount} active · {summary.pausedCount} paused
              </strong>
            </li>
            <li>
              <span>Errors / access lost</span>
              <strong>
                {summary.errorCount} error · {summary.accessLostCount} access lost
              </strong>
            </li>
            <li>
              <span>Stale (&gt;10m) / retrying</span>
              <strong>
                {summary.staleCount} stale · {summary.backingOffCount} retrying
              </strong>
            </li>
            <li>
              <span>Last check</span>
              <strong>{formatIST(summary.lastCheckedAt)}</strong>
            </li>
            <li>
              <span>Last synced change</span>
              <strong>{formatIST(summary.lastSyncedAt)}</strong>
            </li>
          </ul>

          {summary.attentionFiles.length > 0 && (
            <div style={{ marginTop: '0.9rem' }}>
              <p className="muted-text" style={{ marginBottom: '0.45rem', fontSize: '0.86rem' }}>
                Files needing attention ({summary.attentionFiles.length}):
              </p>
              <ul className="spec-list">
                {summary.attentionFiles.slice(0, 10).map((item) => (
                  <li key={item.id}>
                    <span>{item.title}</span>
                    <strong>
                      {item.status}
                      {item.consecutive_failures > 0
                        ? ` · ${item.consecutive_failures} fail${item.consecutive_failures === 1 ? '' : 's'}`
                        : ''}
                      {item.next_check_after ? ` · retry ${formatIST(item.next_check_after)}` : ''}
                      {item.error_message ? ` — ${item.error_message.slice(0, 90)}` : ''}
                    </strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : null}

      <div className="button-row" style={{ marginTop: '0.9rem' }}>
        <button
          type="button"
          className="btn btn-icon-label"
          onClick={() => {
            void handleRefresh();
          }}
          disabled={refreshing || !userId}
          style={{
            border: '1px solid var(--border)',
            background: 'var(--surface-elevated)',
            color: 'var(--text)'
          }}
        >
          <RefreshCw size={15} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
          <span>{refreshing ? 'Refreshing...' : 'Refresh health'}</span>
        </button>
      </div>
    </section>
  );
}
