self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'DocWatch update',
    body: 'A tracked file has changed.',
    url: '/',
    tag: 'docwatch-update'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = {
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title : payload.title,
          body: typeof parsed.body === 'string' && parsed.body.trim() ? parsed.body : payload.body,
          url: typeof parsed.url === 'string' && parsed.url.trim() ? parsed.url : '/',
          tag: typeof parsed.tag === 'string' && parsed.tag.trim() ? parsed.tag : 'docwatch-update'
        };
      }
    } catch {
      const fallbackText = event.data.text();
      if (fallbackText) {
        payload.body = fallbackText.slice(0, 240);
      }
    }
  }

  // No forced silent/vibrate/requireInteraction overrides so OS/device notification style settings govern display
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      tag: payload.tag,
      renotify: true,
      data: { url: payload.url }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || '/';
  let targetUrl = `${self.location.origin}/`;
  try {
    const resolved = new URL(rawUrl, self.location.origin);
    if (resolved.origin === self.location.origin) {
      targetUrl = resolved.toString();
    }
  } catch {
    targetUrl = `${self.location.origin}/`;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (let i = 0; i < windowClients.length; i += 1) {
        const client = windowClients[i];
        try {
          if (new URL(client.url).origin === self.location.origin) {
            return client.focus().then((focused) => {
              if (focused && 'navigate' in focused && focused.url !== targetUrl) {
                return focused.navigate(targetUrl).catch(() => self.clients.openWindow(targetUrl));
              }
              return focused;
            }).catch(() => self.clients.openWindow(targetUrl));
          }
        } catch {
          // Ignore malformed client URL
        }
      }
      return self.clients.openWindow(targetUrl);
    })
  );
});
