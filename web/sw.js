// Offline support and instant start-up: every file of this version is downloaded fresh when the
// worker installs, then served straight from the phone (no network wait on open). A new version
// installs in the background and takes over when the app asks (Update now), so a running app
// never mixes files from two versions.
// Also a /media/ route that serves imported videos with proper byte-range responses: iOS Safari
// sometimes stalls on blob: URLs for video; a same-origin URL with range support plays reliably.
// The AI beat model and its runtime (~25 MB) are kept apart from the versioned cache: downloaded
// on first use only, then kept through app updates. Their file names carry their version, so a
// new model or runtime is a new name (and the old one is cleared out).
const CACHE = 'stylr-v14';
const MODELS = 'stylr-models';
const MODEL_FILES = [
  'vendor/ort-1.31.1/ort.wasm.min.mjs', 'vendor/ort-1.31.1/ort-wasm-simd-threaded.mjs', 'vendor/ort-1.31.1/ort-wasm-simd-threaded.wasm',
  'models/beat-this-small0.onnx',
];
const modelUrls = new Set(MODEL_FILES.map((f) => new URL(f, self.registration.scope).href));
const SHELL = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest', 'quotes.json',
  'js/app.js', 'js/audio.js', 'js/beat.js', 'js/drafts.js', 'js/engine.js', 'js/exporter.js', 'js/fx.js', 'js/looks.js', 'js/music.js',
  'js/media.js', 'js/moments.js', 'js/neural.js', 'js/neural-core.js', 'js/neural-worker.js', 'js/planner.js', 'js/probe.js', 'js/quotes.js', 'js/text.js',
  'js/transitions.js', 'js/version.js',
  'vendor/mediabunny.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so this version's files really are this version's.
  // If any file fails, the install fails and the current version keeps running (tried again later).
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('stylr-') && k !== CACHE && k !== MODELS).map((k) => caches.delete(k))))
      .then(() => caches.open(MODELS))
      .then((cache) => cache.keys().then((requests) => Promise.all(requests.filter((r) => !modelUrls.has(r.url)).map((r) => cache.delete(r)))))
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

async function fromCache(request) {
  const cache = await caches.open(CACHE);
  const navigate = request.mode === 'navigate';
  const hit = navigate
    ? (await cache.match('index.html')) ?? (await cache.match('./'))
    : await cache.match(request);
  if (hit) return hit;
  try {
    const response = await fetch(request);
    if (response.ok && !navigate) cache.put(request, response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const fallback = navigate ? await cache.match('index.html') : null;
    if (fallback) return fallback;
    throw error;
  }
}

async function fromModels(event) {
  const url = event.request.url;
  const cache = await caches.open(MODELS);
  const hit = await cache.match(url);
  if (hit) return hit;
  const response = await fetch(url);
  // Hand it over while it downloads (the runtime compiles as it streams); keep a copy as well.
  if (response.ok) event.waitUntil(cache.put(url, response.clone()).catch(() => {}));
  return response;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/media/')) {
    event.respondWith(serveMedia(event.request, decodeURIComponent(url.pathname.slice('/media/'.length))));
    return;
  }
  // The API and the update check always go to the network (and never fill the cache).
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('/version.json') || url.pathname.endsWith('/sw.js')) return;
  if (modelUrls.has(url.origin + url.pathname)) {
    event.respondWith(fromModels(event));
    return;
  }
  event.respondWith(fromCache(event.request));
});
