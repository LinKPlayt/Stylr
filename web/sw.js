// Offline support (network-first, so updates show up right away) and a /media/ route that
// serves imported videos with proper byte-range responses. iOS Safari sometimes stalls on
// blob: URLs for video; a normal same-origin URL with range support plays reliably.
const CACHE = 'stylr-v10';
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'quotes.json',
  'js/app.js', 'js/audio.js', 'js/beat.js', 'js/drafts.js', 'js/engine.js', 'js/fx.js', 'js/looks.js', 'js/music.js',
  'js/media.js', 'js/planner.js', 'js/probe.js', 'js/quotes.js', 'js/text.js', 'js/version.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// ---- media ----
const media = new Map(); // id -> Blob, handed over by the page

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'media' && data.blob) media.set(data.id, data.blob);
  if (data.type === 'media-drop') media.delete(data.id);
  if (data.type === 'media-clear') media.clear();
  if (data.type === 'skip-waiting') self.skipWaiting();
  event.ports?.[0]?.postMessage({ ok: true });
});

function fromDrafts(id) {
  // The page's autosave keeps clips in IndexedDB; use it if this worker was restarted.
  return new Promise((resolve) => {
    const open = indexedDB.open('stylr', 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('meta');
      open.result.createObjectStore('media');
    };
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      try {
        const get = open.result.transaction('media', 'readonly').objectStore('media').get(id);
        get.onsuccess = () => resolve(get.result instanceof Blob ? get.result : null);
        get.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    };
  });
}

async function serveMedia(request, id) {
  const blob = media.get(id) || (await fromDrafts(id));
  if (!blob) return new Response('Not found', { status: 404 });
  const size = blob.size;
  const type = blob.type || 'video/mp4';
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
  if (!range) {
    return new Response(blob, { headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
  }
  let start = range[1] === '' ? null : Number(range[1]);
  let end = range[2] === '' ? null : Number(range[2]);
  if (start === null) { start = Math.max(0, size - (end ?? 0)); end = size - 1; } // suffix range
  if (end === null || end >= size) end = size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
    },
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/media/')) {
    event.respondWith(serveMedia(event.request, decodeURIComponent(url.pathname.slice('/media/'.length))));
    return;
  }
  // The API and the update check always go to the network (and never fill the cache).
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('/version.json')) return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((hit) => hit || caches.match('index.html'))),
  );
});
