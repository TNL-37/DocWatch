import { useEffect, useState } from 'react';
import { AlertCircle, Bell, BellOff, BellRing, CheckCircle2, Loader2, Send } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import {
  disableDevicePush,
  enableDevicePush,
  getActiveBrowserSubscription,
  getNotificationPermission,
  isPushSupported
} from '../lib/notifications';
import { getNotificationPrefs, saveNotificationPrefs, sendTestPush } from '../lib/watchApi';
import '../styles/phase3.css';
import type { NotificationPreferences } from '../types/watch';

interface BannerState {
  kind: 'success' | 'error';
  text: string;
}

export function NotificationsCard() {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const [supported] = useState(() => isPushSupported());
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission()
  );
  const [hasBrowserSub, setHasBrowserSub] = useState(false);
  const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [banner, setBanner] = useState<BannerState | null>(null);

  useEffect(() => {
    if (!userId) {
      return;
    }
    let active = true;
    const load = async () => {
      setLoading(true);
      try {
        const [loadedPrefs, sub] = await Promise.all([
          getNotificationPrefs(userId),
          getActiveBrowserSubscription()
        ]);
        if (!active) {
          return;
        }
        setPrefs(loadedPrefs);
        setHasBrowserSub(sub !== null);
        setPermission(getNotificationPermission());
      } catch (err) {
        if (!active) {
          return;
        }
        setBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Could not load notification settings.'
        });
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [userId]);

  const notifyAllChanges = prefs?.notify_all_changes ?? true;
  const notifyWatchMatches = prefs?.notify_watch_matches ?? true;
  const includeDiffPreview = prefs?.include_diff_preview ?? true;
  const pushActiveHere = permission === 'granted' && hasBrowserSub && (prefs?.push_enabled ?? false);

  async function handleEnable() {
    if (!userId) {
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const res = await enableDevicePush(userId);
      setPermission(res.permission);
      setHasBrowserSub(true);
      setPrefs(res.prefs);
      setBanner({
        kind: 'success',
        text: 'Device notifications enabled. Alerts follow the banner, sound, and lock-screen style chosen in your device settings.'
      });
    } catch (err) {
      setPermission(getNotificationPermission());
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not enable notifications.'
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    if (!userId) {
      return;
    }
    setBusy(true);
    setBanner(null);
    try {
      const next = await disableDevicePush(userId);
      setHasBrowserSub(false);
      setPrefs(next);
      setBanner({ kind: 'success', text: 'Device notifications turned off for this browser.' });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not turn off notifications.'
      });
    } finally {
      setBusy(false);
    }
  }

  async function handlePrefToggle(
    field: 'notify_all_changes' | 'notify_watch_matches' | 'include_diff_preview',
    value: boolean
  ) {
    if (!userId) {
      return;
    }
    setBanner(null);
    const nextPayload = {
      push_enabled: prefs?.push_enabled ?? pushActiveHere,
      notify_all_changes: field === 'notify_all_changes' ? value : notifyAllChanges,
      notify_watch_matches: field === 'notify_watch_matches' ? value : notifyWatchMatches,
      include_diff_preview: field === 'include_diff_preview' ? value : includeDiffPreview
    };
    try {
      const saved = await saveNotificationPrefs(userId, nextPayload);
      setPrefs(saved);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not save preference.'
      });
    }
  }

  async function handleSendTest() {
    setTesting(true);
    setBanner(null);
    try {
      const res = await sendTestPush();
      if (res.sent > 0) {
        setBanner({
          kind: 'success',
          text: `Test notification sent to ${res.sent} device${res.sent === 1 ? '' : 's'}.`
        });
      } else {
        setBanner({
          kind: 'error',
          text: res.skippedReason || 'No active device accepted the test notification. Try re-enabling below.'
        });
      }
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Could not send test notification.'
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <section className="surface-card">
      <div className="card-title-row">
        <BellRing size={20} className="accent-icon" aria-hidden="true" />
        <h2>Device notifications</h2>
      </div>

      {!supported ? (
        <div className="status-badge status-warn">
          <AlertCircle size={15} aria-hidden="true" />
          <span>Not supported in this browser</span>
        </div>
      ) : pushActiveHere ? (
        <div className="status-badge status-ok">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>Active on this device</span>
        </div>
      ) : permission === 'denied' ? (
        <div className="status-badge status-warn">
          <BellOff size={15} aria-hidden="true" />
          <span>Blocked in browser settings</span>
        </div>
      ) : (
        <div className="status-badge status-warn">
          <Bell size={15} aria-hidden="true" />
          <span>Not enabled on this device</span>
        </div>
      )}

      {banner && (
        <div
          className={banner.kind === 'success' ? 'banner banner-success' : 'banner banner-error'}
          role={banner.kind === 'error' ? 'alert' : 'status'}
        >
          {banner.kind === 'success' ? (
            <CheckCircle2 size={18} aria-hidden="true" />
          ) : (
            <AlertCircle size={18} aria-hidden="true" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      <p className="card-body-text">
        DocWatch delivers alerts using standard OS push notifications—so banners, sound, vibration,
        lock-screen previews, and Do Not Disturb strictly follow the style selected in your device
        settings.
      </p>

      {loading ? (
        <p className="card-body-text">Loading notification preferences...</p>
      ) : (
        <div className="dw-pref-list">
          <label className="dw-pref-row">
            <span>
              <strong>All file changes</strong>
              <small>Notify whenever any tracked file has a new version.</small>
            </span>
            <input
              type="checkbox"
              checked={notifyAllChanges}
              onChange={(e) => {
                void handlePrefToggle('notify_all_changes', e.target.checked);
              }}
            />
          </label>
          <label className="dw-pref-row">
            <span>
              <strong>Watchlist hits</strong>
              <small>Instant priority alerts for keyword, cell, row, and formula rules.</small>
            </span>
            <input
              type="checkbox"
              checked={notifyWatchMatches}
              onChange={(e) => {
                void handlePrefToggle('notify_watch_matches', e.target.checked);
              }}
            />
          </label>
          <label className="dw-pref-row">
            <span>
              <strong>Include diff preview</strong>
              <small>Show changed snippet text inside the device notification (turn off for privacy).</small>
            </span>
            <input
              type="checkbox"
              checked={includeDiffPreview}
              onChange={(e) => {
                void handlePrefToggle('include_diff_preview', e.target.checked);
              }}
            />
          </label>
        </div>
      )}

      <div className="button-row">
        {supported && !pushActiveHere && (
          <button
            type="button"
            className="btn btn-primary btn-icon-label"
            onClick={() => {
              void handleEnable();
            }}
            disabled={busy || testing}
          >
            {busy ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
            <span>{busy ? 'Enabling...' : 'Enable device notifications'}</span>
          </button>
        )}

        {pushActiveHere && (
          <>
            <button
              type="button"
              className="btn btn-secondary btn-icon-label"
              onClick={() => {
                void handleSendTest();
              }}
              disabled={busy || testing}
            >
              {testing ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Send size={16} aria-hidden="true" />}
              <span>{testing ? 'Sending...' : 'Send test notification'}</span>
            </button>

            <button
              type="button"
              className="btn btn-danger btn-icon-label"
              onClick={() => {
                void handleDisable();
              }}
              disabled={busy || testing}
            >
              {busy ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <BellOff size={16} aria-hidden="true" />}
              <span>{busy ? 'Turning off...' : 'Turn off on this device'}</span>
            </button>
          </>
        )}
      </div>
    </section>
  );
}
