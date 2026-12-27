import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  LogOut,
  ShieldCheck,
  User as UserIcon
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { useAuth } from '../hooks/useAuth';
import { formatIST } from '../lib/time';

export function SettingsPage() {
  const { user, profile, googleConnection, signOut } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  const providersRaw = user?.app_metadata?.providers;
  const providers = Array.isArray(providersRaw)
    ? providersRaw.filter((item): item is string => typeof item === 'string')
    : [];

  const isGoogleConnected = googleConnection?.status === 'connected';

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
    setSigningOut(false);
    navigate('/login', { replace: true });
  }

  return (
    <AppShell>
      <div className="page-container">
        <section className="page-header">
          <div>
            <h1>Settings</h1>
            <p className="muted-text">Account, Google Drive connection, and privacy controls.</p>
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

        <section className="surface-card">
          <div className="card-title-row">
            <ShieldCheck size={20} className="accent-icon" aria-hidden="true" />
            <h2>Google Drive persistent access</h2>
          </div>

          {isGoogleConnected ? (
            <div className="status-badge status-ok">
              <CheckCircle2 size={15} aria-hidden="true" />
              <span>Connected ({googleConnection.google_email || 'Google account'})</span>
            </div>
          ) : (
            <div className="status-badge status-warn">
              <AlertCircle size={15} aria-hidden="true" />
              <span>Pending setup in next step</span>
            </div>
          )}

          <p className="card-body-text">
            Your Google refresh token is never sent to the browser. Once linked via the secure
            server endpoint, DocWatch encrypts it with AES-256-GCM inside a private database table
            so background checks continue even after you sign out.
          </p>
        </section>

        <section className="surface-card">
          <h2>Session</h2>
          <p className="card-body-text">
            Signing out clears your session on this device. Your tracked files and version history
            remain stored securely under your account.
          </p>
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
        </section>
      </div>
    </AppShell>
  );
}