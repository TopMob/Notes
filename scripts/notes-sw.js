// The build inserts a closed list of static files. User content lives in IndexedDB.
const prefix = 'notes-shell-v1-';
const cacheName = prefix + '__VERSION__';
const files = new Set(__STATIC_URLS__);

self.addEventListener('install', event => {
  // A failed download must never replace a complete offline installation.
  // Leave the previous worker active while its editors and old chunks are in use.
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await Promise.all([...files].map(async path => {
      const response = await fetch(path, { cache: 'reload', credentials: 'omit', redirect: 'error' });
      const html = (response.headers.get('Content-Type') || '').includes('text/html');
      if (!response.ok || html !== (path === '/index.html')) throw Error('Invalid shell response: ' + path);
      await cache.put(path, response);
    }));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith(prefix) && k !== cacheName).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const slug = /^\/(?:(?:p|page)\/)?[a-z0-9_-]*\/?$/i.test(url.pathname);
  const navigation = request.mode === 'navigate' && slug && !/^\/(?:api|__clerk|clerk)(?:\/|$)/i.test(url.pathname);
  if (!navigation && (!files.has(url.pathname) || url.search)) return;
  const key = navigation ? '/index.html' : url.pathname;
  event.respondWith(caches.open(cacheName).then(cache => cache.match(key)).then(hit => hit || fetch(request)));
});
