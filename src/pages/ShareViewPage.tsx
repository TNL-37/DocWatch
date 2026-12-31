import { useEffect, useState } from 'react';
import { AlertCircle, FileText, Loader2 } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { appEnv } from '../lib/env';
import { formatIST } from '../lib/time';

interface SharedSnapshotView {
  title: string;
  versionNumber: number;
  summary: string | null;
  expiresAt: string;
  createdAt: string;
}

export function ShareViewPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<SharedSnapshotView | null>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => Boolean(token && appEnv.isSupabaseConfigured));

  const preconditionError = !token
    ? 'Missing share token.'
    : !appEnv.isSupabaseConfigured
      ? 'Supabase is not configured in this environment.'
      : null;

  useEffect(() => {
    if (!token || !appEnv.isSupabaseConfigured) {
      return;
    }
    let active = true;
    const load = async () => {
      try {
        const res = await fetch(
          `${appEnv.supabaseUrl}/functions/v1/share-read?token=${encodeURIComponent(token)}`
        );
        const payload = (await res.json().catch(() => ({}))) as Partial<SharedSnapshotView> & {
          error?: string;
        };
        if (!active) return;
        if (!res.ok || !payload.title) {
          setFetchError(payload.error || 'Could not load shared snapshot.');
        } else {
          setFetchError(null);
          setData({
            title: payload.title,
            versionNumber: payload.versionNumber ?? 1,
            summary: payload.summary ?? null,
            expiresAt: payload.expiresAt ?? '',
            createdAt: payload.createdAt ?? ''
          });
        }
      } catch {
        if (active) setFetchError('Network error while loading shared snapshot.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [token]);

  const error = preconditionError ?? fetchError;
  const isBusy = !preconditionError && loading;

  return (
    <main className="center-screen">
      <div className="surface-card" style={{ maxWidth: '520px', width: '100%' }}>
        <div className="card-title-row">
          <FileText size={20} className="accent-icon" aria-hidden="true" />
          <h1>Shared snapshot</h1>
        </div>
        {isBusy ? (
          <p className="muted-text" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Loader2 size={16} className="spin" aria-hidden="true" />
            <span>Loading shared snapshot...</span>
          </p>
        ) : error ? (
          <div className="banner-error" role="alert" style={{ display: 'flex', gap: '0.5rem', padding: '0.75rem', borderRadius: '10px', border: '1px solid var(--error-border)' }}>
            <AlertCircle size={16} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : data ? (
          <ul className="spec-list">
            <li>
              <span>Document</span>
              <strong>{data.title}</strong>
            </li>
            <li>
              <span>Version</span>
              <strong>v{data.versionNumber}</strong>
            </li>
            {data.summary && (
              <li>
                <span>Summary</span>
                <strong>{data.summary}</strong>
              </li>
            )}
            <li>
              <span>Created</span>
              <strong>{formatIST(data.createdAt)}</strong>
            </li>
            <li>
              <span>Expires</span>
              <strong>{formatIST(data.expiresAt)}</strong>
            </li>
          </ul>
        ) : null}
        <div className="button-row" style={{ marginTop: '1rem' }}>
          <Link to="/" className="btn">
            Open DocWatch
          </Link>
        </div>
      </div>
    </main>
  );
}
