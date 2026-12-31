/* Chess Ultra Service Worker — safe app-shell + static JSON caching.
 * Never intercepts /api/*, cross-origin requests, or large immutable engine binaries
 * (/stockfish/*, /ort/*, /models/*), which already carry immutable CDN headers.
 */
const SHELL_CACHE = 'chess-ultra-shell-v1';
const DATA_CACHE = 'chess-ultra-data-v1';

const SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

const JSON_DATASETS = new Set([
  '/openings.json',
  '/eco_lines.json',
  '/repertoires.json',
  '/endgames.json',
  '/puzzles.json',
  '/puzzles_pack.json',
  '/practice_lessons.json',
  '/lc0_policy_map.json',
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const p = url.pathname;
  if (
    p.startsWith('/api/') ||
    p.startsWith('/stockfish/') ||
    p.startsWith('/ort/') ||
    p.startsWith('/models/') ||
    p === '/sw.js'
  ) {
    return;
  }

  // SPA navigation: network-first so Vercel deploys take effect immediately; offline fallback to cached shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // Hashed Vite assets: cache-first (filenames include content hashes).
  if (p.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      }),
    );
    return;
  }

  // Static JSON datasets: stale-while-revalidate for fast offline access.
  if (JSON_DATASETS.has(p)) {
    event.respondWith(
      caches.open(DATA_CACHE).then((cache) =>
        cache.match(req).then((cached) => {
          const network = fetch(req)
            .then((res) => {
              if (res.ok) cache.put(req, res.clone()).catch(() => {});
              return res;
            })
            .catch(() => cached);
          return cached || network;
        }),
      ),
    );
  }
});
