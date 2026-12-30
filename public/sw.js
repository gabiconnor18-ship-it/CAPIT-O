/* Service worker da loja do cliente (Capitão Embalagens).
   Cache SOMENTE de assets estáticos do próprio site.
   Nunca cacheia /api, /admin, dados de usuário ou respostas autenticadas. */
const CACHE = 'capitao-static-v2';
const PRECACHE = ['/', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('capitao-static-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Só GET do próprio domínio; API e admin sempre direto da rede.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin')) return;

  const isStatic = /\.(?:js|css|png|jpg|jpeg|svg|webp|woff2?)$/.test(url.pathname)
    || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/');

  if (isStatic) {
    // Cache-first para assets com hash/ícones.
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

  // Navegação: rede primeiro, cache da página inicial como reserva offline.
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/')));
  }
});
