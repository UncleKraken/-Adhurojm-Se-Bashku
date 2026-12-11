// Adhurojmë Së Bashku — Service Worker v11
// 1) App shell      -> versioned cache, replaced on every release
// 2) Libraries/fonts -> persistent cache (stale-while-revalidate), so the app also boots with no internet
// 3) Offline library -> persistent cache filled by "Download everything" (PDF files + thumbnails)
const CACHE_NAME = 'asb-v18';
const LIBS_CACHE = 'asb-libs';
const OFFLINE_CACHE = 'asb-offline';
const KEEP = [CACHE_NAME, LIBS_CACHE, OFFLINE_CACHE];

const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './favicon.ico',
  './icon-192.png',
  './icon-512.png',
  './og-image.jpg',
];

// Third-party hosts whose files are cached after first use
const LIB_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net', 'cdnjs.cloudflare.com'];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE_NAME).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => !KEEP.includes(k)).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Answer a request from the offline cache, including Range requests (PDF viewers ask for pieces)
async function fromOffline(request) {
  const cache = await caches.open(OFFLINE_CACHE);
  const hit = await cache.match(request.url, { ignoreVary: true });
  if (!hit) return null;
  const range = request.headers.get('range');
  if (!range) return hit;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m) return hit;
  const buf = await hit.arrayBuffer();
  const len = buf.byteLength;
  let start, end;
  if (m[1] === '' && m[2] !== '') { start = Math.max(0, len - parseInt(m[2], 10)); end = len - 1; }
  else { start = parseInt(m[1], 10); end = m[2] === '' ? len - 1 : Math.min(parseInt(m[2], 10), len - 1); }
  if (!(start >= 0) || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + len } });
  const body = buf.slice(start, end + 1);
  return new Response(body, {
    status: 206,
    headers: {
      'Content-Type': hit.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Range': 'bytes ' + start + '-' + end + '/' + len,
      'Content-Length': String(body.byteLength),
      'Accept-Ranges': 'bytes'
    }
  });
}

// Libraries & fonts: serve the cached copy at once, refresh it in the background
async function libStaleWhileRevalidate(request) {
  const cache = await caches.open(LIBS_CACHE);
  const cached = await cache.match(request.url);
  const refresh = fetch(new Request(request.url, { mode: 'cors', credentials: 'omit' }))
    .then(r => { if (r && r.ok) cache.put(request.url, r.clone()); return r; })
    .catch(() => null);
  if (cached) { refresh.catch(() => {}); return cached; }
  const fresh = await refresh;
  if (fresh) return fresh;
  return fetch(request); // CORS refused: let the browser load it the normal way (not cached)
}

self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // ── Cross-origin ──
  if (url.origin !== location.origin) {
    if (LIB_HOSTS.includes(url.hostname)) {
      e.respondWith(libStaleWhileRevalidate(request));
    } else if (url.hostname.endsWith('.supabase.co') && url.pathname.indexOf('/storage/v1/object/public/') === 0) {
      // PDFs and thumbnails: use the downloaded copy if we have one, otherwise the network as usual
      e.respondWith(fromOffline(request).then(r => r || fetch(request)));
    }
    return;
  }

  // ── Same-origin ──
  if (request.mode === 'navigate') {
    // Network-first for HTML so fresh content loads when online
    e.respondWith(
      fetch(request).then(r => {
        const clone = r.clone();
        caches.open(CACHE_NAME).then(c => c.put(request, clone));
        return r;
      }).catch(() => caches.match(request, { ignoreSearch: true }).then(m => m || caches.match('./index.html')))
    );
  } else {
    // Cache-first for assets
    e.respondWith(
      caches.match(request).then(cached => {
        if (cached) return cached;
        return fetch(request).then(r => {
          if (!r || r.status !== 200 || r.type === 'opaque') return r;
          const clone = r.clone();
          caches.open(CACHE_NAME).then(c => c.put(request, clone));
          return r;
        });
      })
    );
  }
});
