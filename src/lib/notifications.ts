import { supabase } from './supabase';
import { getNotificationPrefs, saveNotificationPrefs } from './watchApi';

const PUSH_SW_URL = '/push-sw.js';
const PUSH_SW_SCOPE = '/docwatch-push/';

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isPushSupported()) {
    return 'unsupported';
  }
  return Notification.permission;
}

function urlBase64ToArrayBuffer(base64Url: string): ArrayBuffer {
  const cleaned = base64Url.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + '='.repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function arrayBufferToBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) {
    return '';
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function waitForActiveServiceWorker(registration: ServiceWorkerRegistration): Promise<ServiceWorkerRegistration> {
  if (registration.active && registration.active.state === 'activated') {
    return Promise.resolve(registration);
  }
  const candidate = registration.installing || registration.waiting || registration.active;
  if (!candidate) {
    return Promise.resolve(registration);
  }
  return new Promise((resolve) => {
    const done = () => {
      candidate.removeEventListener('statechange', onStateChange);
      resolve(registration);
    };
    const onStateChange = () => {
      if (candidate.state === 'activated' || candidate.state === 'redundant') {
        done();
      }
    };
    candidate.addEventListener('statechange', onStateChange);
    window.setTimeout(done, 4000);
  });
}

async function getOrRegisterPushRegistration(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(PUSH_SW_SCOPE);
  const reg = existing ?? (await navigator.serviceWorker.register(PUSH_SW_URL, { scope: PUSH_SW_SCOPE }));
  return await waitForActiveServiceWorker(reg);
}

export async function getActiveBrowserSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) {
    return null;
  }
  const existing = await navigator.serviceWorker.getRegistration(PUSH_SW_SCOPE);
  if (!existing) {
    return null;
  }
  return await existing.pushManager.getSubscription();
}

export async function enableDevicePush(userId: string): Promise<{
  permission: NotificationPermission;
  prefs: Awaited<ReturnType<typeof saveNotificationPrefs>>;
}> {
  if (!isPushSupported()) {
    throw new Error('This browser does not support Web Push notifications.');
  }
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }
  const vapidPublicKey = String(import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '').trim();
  if (!vapidPublicKey) {
    throw new Error('VITE_VAPID_PUBLIC_KEY is missing in .env.local.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error(
      permission === 'denied'
        ? 'Notifications are blocked in your browser settings. Allow notifications for this site and try again.'
        : 'Notification permission was dismissed.'
    );
  }

  const reg = await getOrRegisterPushRegistration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToArrayBuffer(vapidPublicKey)
    });
  }

  const p256dh = arrayBufferToBase64Url(sub.getKey('p256dh'));
  const authKey = arrayBufferToBase64Url(sub.getKey('auth'));
  if (!p256dh || !authKey) {
    throw new Error('Browser did not return valid push encryption keys.');
  }

  const { error: subErr } = await supabase.from('push_subscriptions').upsert(
    {
      user_id: userId,
      endpoint: sub.endpoint,
      p256dh,
      auth_key: authKey,
      user_agent: navigator.userAgent.slice(0, 240),
      active: true
    },
    { onConflict: 'endpoint' }
  );

  if (subErr) {
    throw new Error(`Could not save push subscription: ${subErr.message}`);
  }

  const existing = await getNotificationPrefs(userId);
  const prefs = await saveNotificationPrefs(userId, {
    push_enabled: true,
    notify_all_changes: existing?.notify_all_changes ?? true,
    notify_watch_matches: existing?.notify_watch_matches ?? true,
    include_diff_preview: existing?.include_diff_preview ?? true
  });

  return { permission, prefs };
}

export async function disableDevicePush(
  userId: string
): Promise<Awaited<ReturnType<typeof saveNotificationPrefs>>> {
  if (isPushSupported()) {
    const sub = await getActiveBrowserSubscription();
    if (sub) {
      if (supabase) {
        await supabase
          .from('push_subscriptions')
          .delete()
          .eq('user_id', userId)
          .eq('endpoint', sub.endpoint);
      }
      await sub.unsubscribe().catch(() => false);
    }
  }

  const existing = await getNotificationPrefs(userId);
  return await saveNotificationPrefs(userId, {
    push_enabled: false,
    notify_all_changes: existing?.notify_all_changes ?? true,
    notify_watch_matches: existing?.notify_watch_matches ?? true,
    include_diff_preview: existing?.include_diff_preview ?? true
  });
}
