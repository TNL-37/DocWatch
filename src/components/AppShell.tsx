import { useState, type ReactNode } from 'react';
import { Activity, FileText, LogOut, Settings } from 'lucide-react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const { user, profile, signOut } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);

  const displayName =
    profile?.full_name ||
    (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '') ||
    user?.email ||
    'Account';

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
    setSigningOut(false);
    navigate('/login', { replace: true });
  }

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-bar-inner">
          <NavLink to="/" className="brand-link" aria-label="DocWatch home">
            <span className="logo-mark" aria-hidden="true">
              <Activity size={20} />
            </span>
            <span className="brand-name">DocWatch</span>
          </NavLink>

          <nav className="desktop-nav" aria-label="Primary navigation">
            <NavLink
              to="/"
              end
              className={({ isActive }) => (isActive ? 'nav-pill active' : 'nav-pill')}
            >
              <FileText size={16} aria-hidden="true" />
              <span>Hub</span>
            </NavLink>
            <NavLink
              to="/settings"
              className={({ isActive }) => (isActive ? 'nav-pill active' : 'nav-pill')}
            >
              <Settings size={16} aria-hidden="true" />
              <span>Settings</span>
            </NavLink>
          </nav>

          <div className="top-bar-actions">
            <span className="user-chip" title={displayName}>
              {displayName}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-icon-label"
              onClick={() => {
                void handleSignOut();
              }}
              disabled={signingOut}
            >
              <LogOut size={16} aria-hidden="true" />
              <span className="hide-xs">{signingOut ? 'Signing out...' : 'Sign out'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="main-content">{children}</main>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <NavLink
          to="/"
          end
          className={({ isActive }) => (isActive ? 'bottom-nav-item active' : 'bottom-nav-item')}
        >
          <FileText size={20} aria-hidden="true" />
          <span>Hub</span>
        </NavLink>
        <NavLink
          to="/settings"
          className={({ isActive }) => (isActive ? 'bottom-nav-item active' : 'bottom-nav-item')}
        >
          <Settings size={20} aria-hidden="true" />
          <span>Settings</span>
        </NavLink>
      </nav>
    </div>
  );
}