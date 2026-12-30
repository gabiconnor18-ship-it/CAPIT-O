/* Service worker do aplicativo de ADMINISTRAÇÃO (Capitão Admin).
   Escopo /admin, separado do aplicativo da loja do cliente.
   Cache SOMENTE de assets estáticos; nunca /api nem dados de usuário. */
const CACHE = 'capitao-admin-static-v1';
const PRECACHE = ['/admin-manifest.webmanifest', '/favicon.svg', '/icons/admin-icon-192.png', '/icons/admin-icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('capitao-admin-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  const isStatic = /\.(?:js|css|png|jpg|jpeg|svg|webp|woff2?)$/.test(url.pathname)
    || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/');
  if (isStatic) {
    event.respondWith(
      caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
        }
        return res;
      }))
    );
    return;
  }
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request));
  }
});
