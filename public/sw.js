'use strict';
// Incrémenter VERSION à chaque déploiement pour renouveler le cache.
const VERSION = 'v11';
const SHELL = `shell-${VERSION}`;
const RUNTIME = `runtime-${VERSION}`;
const MAX_RUNTIME = 120; // entrées max (avis + photos) pour ne pas saturer le téléphone
const FICHIERS_SHELL = ['/', '/app.js', '/style.css', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', '/localites.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FICHIERS_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== RUNTIME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function stocker(nomCache, req, res) {
  const cache = await caches.open(nomCache);
  await cache.put(req, res);
  if (nomCache !== RUNTIME) return;
  const keys = await cache.keys();
  // Les entrées les plus anciennes sont supprimées en premier.
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_RUNTIME)).map((k) => cache.delete(k)));
}

function reseauDabord(e, nomCache, garder) {
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && garder) e.waitUntil(stocker(nomCache, e.request, res.clone()));
        return res;
      })
      .catch(async () => (await caches.match(e.request)) ||
        (e.request.mode === 'navigate' ? caches.match('/') : Response.error()))
  );
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // Modération et espace autorités : jamais en cache (données sensibles, toujours à jour).
  if (url.pathname.startsWith('/api/admin') || url.pathname.startsWith('/api/pro')) return;

  // API : réseau d'abord ; les recherches tapées ne sont pas gardées.
  if (url.pathname.startsWith('/api/')) {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !url.searchParams.get('q')) e.waitUntil(stocker(RUNTIME, req, res.clone()));
          return res;
        })
        .catch(async () => (await caches.match(req)) ||
          new Response('{"erreur":"Hors ligne."}', { status: 503, headers: { 'Content-Type': 'application/json' } }))
    );
    return;
  }

  // Photos : cache d'abord (noms de fichiers uniques et immuables).
  if (url.pathname.startsWith('/uploads/')) {
    e.respondWith(caches.match(req).then((r) => r || fetch(req).then((res) => {
      if (res.ok) e.waitUntil(stocker(RUNTIME, req, res.clone()));
      return res;
    })));
    return;
  }

  // Application : réseau d'abord pour rester à jour, cache si hors ligne.
  reseauDabord(e, SHELL, FICHIERS_SHELL.includes(url.pathname));
});

// ---------- Alertes de zone ----------
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { /* message non JSON */ }
  e.waitUntil(self.registration.showNotification(d.title || 'Nouvel avis près de chez vous', {
    body: d.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    image: d.image,
    tag: d.tag,
    renotify: !!d.tag,
    data: { url: d.url || '/' },
    lang: 'fr',
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', location.origin).href;
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const win = wins.find((w) => new URL(w.url).origin === location.origin);
      if (!win) return self.clients.openWindow(url);
      return win.focus().then(() => win.navigate(url)).catch(() => self.clients.openWindow(url));
    })
  );
});
