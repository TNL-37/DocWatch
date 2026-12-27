import { useState } from 'react';
import { AlertCircle, Clock, HardDrive, RefreshCw } from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { GoogleConnectCard } from '../components/GoogleConnectCard';
import { useAuth } from '../hooks/useAuth';
import { formatCurrentIST } from '../lib/time';

export function DashboardPage() {
  const { user, profile, accountNotice, refreshAccountData } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  const greetingName =
    profile?.full_name ||
    (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '') ||
    user?.email ||
    'there';

  async function handleRefresh() {
    setRefreshing(true);
    await refreshAccountData();
    setRefreshing(false);
  }

  return (
    <AppShell>
      <div className="page-container">
        <section className="page-header">
          <div>
            <h1>Welcome, {greetingName}</h1>
            <p className="muted-text">
              <Clock size={14} className="inline-icon" aria-hidden="true" />
              {formatCurrentIST()}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-icon-label"
            onClick={() => {
              void handleRefresh();
            }}
            disabled={refreshing}
          >
            <RefreshCw size={16} className={refreshing ? 'spin' : undefined} aria-hidden="true" />
            <span>{refreshing ? 'Refreshing...' : 'Refresh status'}</span>
          </button>
        </section>

        {accountNotice && (
          <div className="banner banner-info" role="status">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{accountNotice}</span>
          </div>
        )}

        <section className="card-grid" aria-label="Account overview">
          <GoogleConnectCard returnTo="/" />

          <article className="surface-card">
            <div className="card-title-row">
              <HardDrive size={20} className="accent-icon" aria-hidden="true" />
              <h2>Storage &amp; limits configured</h2>
            </div>
            <ul className="spec-list">
              <li>
                <span>Max upload per file</span>
                <strong>50 MB (resumable)</strong>
              </li>
              <li>
                <span>Storage warning threshold</span>
                <strong>80% (~800 MB / 1 GB)</strong>
              </li>
              <li>
                <span>Background check interval</span>
                <strong>Every 1 min</strong>
              </li>
              <li>
                <span>Display timezone</span>
                <strong>IST (Asia/Kolkata)</strong>
              </li>
            </ul>
          </article>
        </section>

        <section className="surface-card">
          <h2>Phase 1 ready — next up: Phase 2</h2>
          <p className="card-body-text">
            Once Google Drive is connected and login is verified, Phase 2 adds pasting Google
            Docs/Sheets links, Drive Picker, 50 MB resumable uploads, file tabs, and instant search.
          </p>
        </section>
      </div>
    </AppShell>
  );
}
