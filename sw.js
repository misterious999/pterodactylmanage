/* ZeroixDark PWA Service Worker */
const CACHE_NAME = 'zeroixdark-v111';

const PRECACHE_ASSETS = [
    '/manifest.json',
    '/favicon.svg?v=9.6',
    '/favicon-512.png?v=9.4',
    '/default-product.svg',
    '/config.js?v=84',
    '/ui-confirm.js?v=79',
    '/db-bridge.js?v=79',
    '/api-services.js?v=80',
    '/page-loader.js?v=81',
    '/motion-fx.js?v=8',
    '/ptero-ui.css?v=10',
    '/esports-hud-web.css?v=5',
    '/404.html'
];

const PUBLIC_NAV_ALLOWLIST = new Set([
    '/',
    '/index.html',
    '/store',
    '/store.html',
    '/status',
    '/status.html',
    '/promo-video',
    '/promo-video.html',
    '/syarat-ketentuan',
    '/syarat-ketentuan.html',
    '/privasi',
    '/privasi.html',
    '/login',
    '/login.html',
    '/kotak_masukan',
    '/kotak_masukan.html'
]);

const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="generator" content="Build by Pstar7">
  <title>Sedang Offline | ZeroixDark</title>
  <meta name="theme-color" content="#090d14">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100dvh; display: flex; align-items: center; justify-content: center;
      padding: 24px; background: radial-gradient(ellipse 80% 38% at 50% -12%, rgba(56, 189, 248, 0.07), transparent 72%), #090d14; color: #f8fafc;
      font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; text-align: center;
    }
    .card {
      max-width: 420px; width: 100%; padding: 28px 24px; border-radius: 12px;
      background: #101622;
      border: 1px solid #1e293b; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04), 0 20px 44px rgba(0, 0, 0, 0.55);
    }
    h1 { font-size: 1.4rem; margin-bottom: 10px; color: #38bdf8; }
    p { font-size: 0.94rem; color: #94a3b8; line-height: 1.6; margin-bottom: 22px; }
    .actions { display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; }
    button, a {
      min-height: 44px; display: inline-flex; align-items: center; justify-content: center;
      padding: 10px 18px; border-radius: 10px; font-weight: 700; font-size: 0.88rem;
      cursor: pointer; text-decoration: none; border: 1px solid transparent;
    }
    button { background: linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%); color: #ffffff; border-color: #3b82f6; }
    button:hover { filter: brightness(1.08); }
    a { background: #132038; color: #f1f5f9; border-color: #263d61; }
    a:hover { border-color: #38bdf8; color: #7dd3fc; }
    button:focus-visible, a:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Koneksi Terputus</h1>
    <p>Perangkat Anda sedang offline. Periksa koneksi internet lalu muat ulang halaman ini.</p>
    <div class="actions">
      <button type="button" onclick="location.reload()">Coba Lagi</button>
      <a href="/store">Buka Toko</a>
    </div>
  </main>
</body>
</html>`;

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) =>
            Promise.allSettled(
                PRECACHE_ASSETS.map((url) =>
                    cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
                )
            )
        ).then(() => self.skipWaiting())
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys.filter((k) => k.startsWith('zeroixdark-') && k !== CACHE_NAME)
                    .map((k) => caches.delete(k))
            )
        ).then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;

    const url = new URL(req.url);
    if (url.origin !== self.location.origin) return;

    const p = url.pathname;
    if (
        p === '/sw.js' ||
        p === '/workers.js' ||
        p.startsWith('/api/') ||
        p.startsWith('/auth/') ||
        p.startsWith('/db/') ||
        p.startsWith('/pay/') ||
        p.startsWith('/admin/')
    ) {
        return;
    }

    // Navigasi halaman: Network-first, hanya cache rute publik
    if (req.mode === 'navigate') {
        event.respondWith(
            fetch(req).then((res) => {
                if (res && res.ok && PUBLIC_NAV_ALLOWLIST.has(p)) {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => null);
                }
                return res;
            }).catch(async () => {
                if (PUBLIC_NAV_ALLOWLIST.has(p)) {
                    const cached = await caches.match(req);
                    if (cached) return cached;
                }
                return new Response(OFFLINE_HTML, {
                    status: 503,
                    headers: { 'Content-Type': 'text/html; charset=utf-8' }
                });
            })
        );
        return;
    }

    // Gambar atau ikon lokal: Cache-first dengan refresh di latar
    if (/\.(svg|png|jpe?g|ico|webp)$/i.test(p)) {
        event.respondWith(
            caches.match(req).then((cached) => {
                const net = fetch(req).then((res) => {
                    if (res && res.ok) {
                        const clone = res.clone();
                        caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => null);
                    }
                    return res;
                }).catch(() => cached);
                return cached || net;
            })
        );
        return;
    }

    // Asset JS/CSS/JSON lokal: Network-first supaya update langsung masuk
    if (/\.(js|css|json)$/i.test(p)) {
        event.respondWith(
            fetch(req).then((res) => {
                if (res && res.ok) {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then((c) => c.put(req, clone)).catch(() => null);
                }
                return res;
            }).catch(() => caches.match(req))
        );
    }
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const targetUrl = (event.notification.data && event.notification.data.url) || '/store';
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
            for (const c of clients) {
                if (c.url && c.url.includes('/store') && 'focus' in c) {
                    return c.focus();
                }
            }
            if (self.clients.openWindow) {
                return self.clients.openWindow(targetUrl);
            }
            return null;
        })
    );
});
