// Keeps the app itself on the device so it opens offline. Notes are never stored here.
const CACHE = 'tuckaway-__VERSION__';
const SHELL = ['/', '/style.css', '/app.js', '/transfer.js', '/people.js', '/icon.svg', '/manifest.webmanifest'];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !SHELL.includes(url.pathname)) return;
  // Network first, so sign-in pages and updates always win. The copy is only for when there's no connection.
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(url.pathname)) || Response.error()));
});
