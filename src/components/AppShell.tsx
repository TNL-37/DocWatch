import { useEffect, useState, type ReactNode } from 'react';
import { Activity, FileText, LogOut, Moon, Settings, Sun } from 'lucide-react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

interface AppShellProps {
  children: ReactNode;
  variant?: 'default' | 'bento';
  topBarCenter?: ReactNode;
  topBarSearch?: ReactNode;
  topBarExtra?: ReactNode;
}

type ThemeMode = 'light' | 'dark';

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') {
    return 'light';
  }
  const saved = window.localStorage.getItem('docwatch-theme');
  if (saved === 'light' || saved === 'dark') {
    return saved;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/[\s@._-]+/).filter(Boolean);
  if (parts.length === 0) {
    return 'U';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function AppShell({
  children,
  variant = 'default',
  topBarCenter,
  topBarSearch,
  topBarExtra
}: AppShellProps) {
  const { user, profile, signOut } = useAuth();
  const navigate = useNavigate();
  const [signingOut, setSigningOut] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem('docwatch-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0b0f1d' : '#f4f5fb');
    }
  }, [theme]);

  const displayName =
    profile?.full_name ||
    (typeof user?.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '') ||
    user?.email ||
    'Account';

  const isBento = variant === 'bento';

  async function handleSignOut() {
    setSigningOut(true);
    await signOut();
    setSigningOut(false);
    navigate('/login', { replace: true });
  }

  return (
    <div className={isBento ? 'app-shell app-shell-bento' : 'app-shell'}>
      <header className="top-bar">
        <div className="top-bar-inner">
          <NavLink to="/" className="brand-link" aria-label="DocWatch home">
            <span className="logo-mark" aria-hidden="true">
              <Activity size={19} />
            </span>
            <span className="brand-name">DocWatch</span>
            {isBento && <span className="bento-brand-live">Live</span>}
          </NavLink>

          {isBento && topBarCenter ? (
            <div className="bento-topbar-center">{topBarCenter}</div>
          ) : (
            <nav className="desktop-nav" aria-label="Primary navigation">
              <NavLink
                to="/"
                end
                className={({ isActive }) => (isActive ? 'nav-pill active' : 'nav-pill')}
              >
                <FileText size={15} aria-hidden="true" />
                <span>Files</span>
              </NavLink>
              <NavLink
                to="/settings"
                className={({ isActive }) => (isActive ? 'nav-pill active' : 'nav-pill')}
              >
                <Settings size={15} aria-hidden="true" />
                <span>Settings</span>
              </NavLink>
            </nav>
          )}

          <div className="top-bar-actions">
            {isBento && topBarSearch}
            {isBento && topBarExtra}

            <button
              type="button"
              className={isBento ? 'bento-icon-btn' : 'btn btn-ghost btn-icon-label'}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? (
                <Sun size={16} aria-hidden="true" />
              ) : (
                <Moon size={16} aria-hidden="true" />
              )}
              {!isBento && <span className="hide-xs">{theme === 'dark' ? 'Light' : 'Dark'}</span>}
            </button>

            {isBento ? (
              <>
                <NavLink
                  to="/settings"
                  className="bento-icon-btn"
                  aria-label="Settings"
                  title="Settings"
                >
                  <Settings size={16} aria-hidden="true" />
                </NavLink>

                <span className="bento-avatar" title={displayName} aria-label={displayName}>
                  {getInitials(displayName)}
                </span>

                <button
                  type="button"
                  className="bento-icon-btn"
                  onClick={() => {
                    void handleSignOut();
                  }}
                  disabled={signingOut}
                  aria-label={signingOut ? 'Signing out...' : 'Sign out'}
                  title={signingOut ? 'Signing out...' : 'Sign out'}
                >
                  <LogOut size={15} aria-hidden="true" />
                </button>
              </>
            ) : (
              <>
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
              </>
            )}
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
          <span>Files</span>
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
