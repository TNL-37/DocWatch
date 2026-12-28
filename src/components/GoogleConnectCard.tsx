import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Unlink
} from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../lib/supabase';
import { formatIST } from '../lib/time';

interface GoogleConnectCardProps {
  returnTo: '/' | '/settings';
}

interface InitialNotice {
  kind: 'success' | 'error';
  text: string;
}

function readInitialNotice(): InitialNotice | null {
  const params = new URLSearchParams(window.location.search);
  const status = params.get('google');
  if (status === 'connected') {
    return {
      kind: 'success',
      text: 'Google Drive read-only access is now connected and encrypted on the server.'
    };
  }
  if (status === 'error') {
    const message = params.get('message');
    return {
      kind: 'error',
      text: message || 'Google Drive connection did not finish. Please try again.'
    };
  }
  return null;
}

function extractFunctionError(error: unknown, data: unknown): string {
  if (typeof data === 'object' && data !== null && 'error' in data) {
    const candidate = (data as { error: unknown }).error;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate;
    }
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Could not reach the Google connection function yet.';
}

export function GoogleConnectCard({ returnTo }: GoogleConnectCardProps) {
  const { googleConnection, refreshAccountData } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [notice, setNotice] = useState<InitialNotice | null>(readInitialNotice);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const googleParam = searchParams.get('google');

  useEffect(() => {
    if (!googleParam) {
      return;
    }
    if (googleParam === 'connected') {
      void refreshAccountData();
    }
    const next = new URLSearchParams(searchParams);
    next.delete('google');
    next.delete('message');
    setSearchParams(next, { replace: true });
  }, [googleParam, refreshAccountData, searchParams, setSearchParams]);

  const isConnected =
    googleConnection?.status === 'connected' && googleConnection.has_drive_readonly;
  const hasFileScopeOnly = Boolean(
    googleConnection?.scopes.includes('https://www.googleapis.com/auth/drive.file') &&
      !googleConnection.scopes.includes('https://www.googleapis.com/auth/drive.readonly')
  );
  const needsReauth = googleConnection?.status === 'needs_reauth';

  async function handleConnect() {
    if (!supabase) {
      setNotice({ kind: 'error', text: 'Supabase is not configured.' });
      return;
    }
    setNotice(null);
    setConnecting(true);

    const { data, error } = await supabase.functions.invoke('google-oauth-start', {
      body: {
        origin: window.location.origin,
        returnTo
      }
    });

    if (error || typeof data !== 'object' || data === null || !('url' in data)) {
      setNotice({ kind: 'error', text: extractFunctionError(error, data) });
      setConnecting(false);
      return;
    }

    const authUrl = (data as { url: unknown }).url;
    if (typeof authUrl !== 'string' || !authUrl.startsWith('https://accounts.google.com/')) {
      setNotice({ kind: 'error', text: 'Server returned an invalid Google sign-in URL.' });
      setConnecting(false);
      return;
    }

    window.location.assign(authUrl);
  }

  async function handleDisconnect() {
    if (!supabase) {
      return;
    }
    setNotice(null);
    setDisconnecting(true);

    const { data, error } = await supabase.functions.invoke('google-oauth-disconnect', {
      body: {}
    });

    if (error) {
      setNotice({ kind: 'error', text: extractFunctionError(error, data) });
      setDisconnecting(false);
      return;
    }

    await refreshAccountData();
    setNotice({ kind: 'success', text: 'Google Drive access was disconnected and revoked.' });
    setDisconnecting(false);
  }

  return (
    <article className="surface-card">
      <div className="card-title-row">
        <ShieldCheck size={20} className="accent-icon" aria-hidden="true" />
        <h2>{hasFileScopeOnly ? 'Google Drive access (selected files)' : 'Google Drive access'}</h2>
      </div>

      {isConnected && (
        <div className="status-badge status-ok">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>Connected: {googleConnection.google_email || 'Google account'}</span>
        </div>
      )}

      {!isConnected && needsReauth && (
        <div className="status-badge status-warn">
          <AlertCircle size={15} aria-hidden="true" />
          <span>Reconnect needed</span>
        </div>
      )}

      {!isConnected && !needsReauth && (
        <div className="status-badge status-warn">
          <AlertCircle size={15} aria-hidden="true" />
          <span>Not connected yet</span>
        </div>
      )}

      {notice && (
        <div
          className={notice.kind === 'success' ? 'banner banner-success' : 'banner banner-error'}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          {notice.kind === 'success' ? (
            <CheckCircle2 size={18} aria-hidden="true" />
          ) : (
            <AlertCircle size={18} aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {googleConnection?.last_error && !isConnected && (
        <p className="card-body-text text-error">{googleConnection.last_error}</p>
      )}

      <p className="card-body-text">
        {isConnected
          ? hasFileScopeOnly
            ? `Connected ${formatIST(googleConnection.connected_at)}. DocWatch only accesses files you select via Google Picker, and checks stay active even after you sign out.`
            : `Connected ${formatIST(googleConnection.connected_at)}. Background checks stay active even after you sign out (while in Google Testing mode, you may need to reconnect about every 7 days).`
          : 'Connect your Google account with read-only Drive access so DocWatch can open linked files and keep tracking changes after logout. Tokens stay encrypted on the server only.'}
      </p>

      <div className="button-row">
        <button
          type="button"
          className={isConnected ? 'btn btn-secondary btn-icon-label' : 'btn btn-primary btn-icon-label'}
          onClick={() => {
            void handleConnect();
          }}
          disabled={connecting || disconnecting}
        >
          {connecting ? (
            <Loader2 size={16} className="spin" aria-hidden="true" />
          ) : isConnected ? (
            <RefreshCw size={16} aria-hidden="true" />
          ) : (
            <Link2 size={16} aria-hidden="true" />
          )}
          <span>
            {connecting
              ? 'Opening Google...'
              : isConnected
                ? 'Reconnect Google'
                : 'Connect Google Drive'}
          </span>
        </button>

        {(isConnected || needsReauth) && (
          <button
            type="button"
            className="btn btn-danger btn-icon-label"
            onClick={() => {
              void handleDisconnect();
            }}
            disabled={connecting || disconnecting}
          >
            {disconnecting ? (
              <Loader2 size={16} className="spin" aria-hidden="true" />
            ) : (
              <Unlink size={16} aria-hidden="true" />
            )}
            <span>{disconnecting ? 'Disconnecting...' : 'Disconnect'}</span>
          </button>
        )}
      </div>
    </article>
  );
}
