import { useState } from 'react';
import { AlertCircle, LogOut, Trash2, User as UserIcon } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { GoogleConnectCard } from '../components/GoogleConnectCard';
import { NotificationsCard } from '../components/NotificationsCard';
import { SyncHealthCard } from '../components/SyncHealthCard';
import { useAuth } from '../hooks/useAuth';
import { deleteAccount } from '../lib/filesApi';
import { formatIST } from '../lib/time';

export function SettingsPage() {
  const { user, profile, signOut } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const providersRaw = user?.app_metadata?.providers;
  const providers = Array.isArray(providersRaw)
    ? providersRaw.filter((item): item is string => typeof item === 'string')
    : [];

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
    setSigningOut(false);
    navigate('/login', { replace: true });
  }

  async function handleDeleteAccount() {
    if (deleteConfirm.trim() !== 'DELETE') {
      setDeleteError('Type DELETE to confirm permanent account deletion.');
      return;
    }
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      await deleteAccount();
      await signOut();
      navigate('/login', { replace: true });
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Could not delete your account.');
      setDeletingAccount(false);
    }
  }

  return (
    <AppShell>
      <div className="page-container">
        <section className="page-header">
          <div>
            <h1>Settings</h1>
            <p className="muted-text">Manage your account, Google Drive connection, notifications, sync health, and session.</p>
          </div>
        </section>

        <section className="surface-card">
          <div className="card-title-row">
            <UserIcon size={20} className="accent-icon" aria-hidden="true" />
            <h2>Your account</h2>
          </div>

          <ul className="spec-list">
            <li>
              <span>Email</span>
              <strong>{user?.email || 'Unknown'}</strong>
            </li>
            <li>
              <span>Name</span>
              <strong>{profile?.full_name || 'Not set'}</strong>
            </li>
            <li>
              <span>Sign-in method</span>
              <strong>{providers.length > 0 ? providers.join(', ') : 'Email / Google'}</strong>
            </li>
            <li>
              <span>Timezone</span>
              <strong>{profile?.timezone || 'Asia/Kolkata'} (IST)</strong>
            </li>
            <li>
              <span>Account created</span>
              <strong>{formatIST(user?.created_at)}</strong>
            </li>
          </ul>
        </section>

        <GoogleConnectCard returnTo="/settings" />

        <NotificationsCard />

        <SyncHealthCard />

        <section className="surface-card">
          <h2>Session</h2>
          <p className="card-body-text">
            Signing out clears your session on this device. Your tracked files and version history
            remain stored securely under your account.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="btn btn-danger btn-icon-label"
              onClick={() => {
                void handleSignOut();
              }}
              disabled={signingOut}
            >
              <LogOut size={16} aria-hidden="true" />
              <span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
            </button>
          </div>
        </section>
        <section className="surface-card" aria-label="Delete account">
          <div className="card-title-row">
            <Trash2 size={20} className="accent-icon" aria-hidden="true" />
            <h2>Delete account</h2>
          </div>
          <p className="card-body-text">
            Permanently deletes your account, revokes any connected Google Drive token, removes all
            stored snapshots and uploads, and deletes your tracked files and version history. This
            action cannot be undone.
          </p>
          {deleteError && (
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
              <span>{deleteError}</span>
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', maxWidth: '320px' }}>
            <label htmlFor="delete-account-confirm" className="muted-text" style={{ fontSize: '0.88rem' }}>
              Type <strong>DELETE</strong> to confirm
            </label>
            <input
              id="delete-account-confirm"
              type="text"
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              disabled={deletingAccount}
              style={{
                padding: '0.55rem 0.75rem',
                borderRadius: '8px',
                border: '1px solid var(--border)',
                background: 'var(--surface-elevated)',
                color: 'var(--text)'
              }}
            />
            <div className="button-row">
              <button
                type="button"
                className="btn btn-danger btn-icon-label"
                onClick={() => {
                  void handleDeleteAccount();
                }}
                disabled={deletingAccount || deleteConfirm.trim() !== 'DELETE'}
              >
                <Trash2 size={16} aria-hidden="true" />
                <span>{deletingAccount ? 'Deleting account...' : 'Delete account permanently'}</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
