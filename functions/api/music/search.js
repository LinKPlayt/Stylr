// GET /api/music/search?q=… → songs with 30-second previews, from Apple's free iTunes Search
// API and Deezer's free API (no keys), plus full-length songs from Audius. Results are cached at
// the edge for 10 minutes.
import { clean, guardRequest, json } from '../../../lib/ai.js';
import { searchAudius } from '../../../lib/audius.js';

const ART = (url) => (url ? url.replace(/\/\d+x\d+bb\./, '/300x300bb.') : null);

export function fromItunes(data) {
  return (data?.results ?? [])
    .filter((r) => r.previewUrl && (r.kind === 'song' || r.wrapperType === 'track'))
    .map((r) => ({
      id: `it-${r.trackId}`,
      title: clean(r.trackName, 120),
      artist: clean(r.artistName, 120),
      album: clean(r.collectionName, 120),
      artwork: ART(r.artworkUrl100),
      preview: r.previewUrl,
      explicit: r.trackExplicitness === 'explicit',
    }));
}

export function fromDeezer(data) {
  return (data?.data ?? [])
    .filter((r) => r.preview)
    .map((r) => ({
      id: `dz-${r.id}`,
      title: clean(r.title, 120),
      artist: clean(r.artist?.name, 120),
      album: clean(r.album?.title, 120),
      artwork: r.album?.cover_medium ?? null,
      preview: r.preview,
      explicit: Boolean(r.explicit_lyrics),
    }));
}

async function getJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'stylr/1.0 (+https://stylr-app.pages.dev)' }, cf: { cacheTtl: 300 } });
  if (!response.ok) throw new Error(`upstream ${response.status}`);
  return response.json();
}

export async function searchSongs(q, country = 'US') {
  // Deezer answers reliably from Cloudflare; Apple's API sometimes refuses datacenter traffic.
  const sources = [
    ['deezer', () => getJson(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=25`).then(fromDeezer)],
    ['itunes', () => getJson(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=25&country=${country}`).then(fromItunes)],
  ];
  for (const [source, run] of sources) {
    try {
      const results = await run();
      if (results.length) return { results, source };
    } catch {
      // try the next source
    }
  }
  return { results: [], source: null };
}

export async function onRequestGet({ request, waitUntil }) {
  const blocked = guardRequest(request, { max: 30, bucket: 'search:' });
  if (blocked) return blocked;
  const url = new URL(request.url);
  const q = clean(url.searchParams.get('q'), 80);
  if (q.length < 2) return json({ results: [] });
  const country = /^[A-Z]{2}$/.test(request.headers.get('cf-ipcountry') ?? '') ? request.headers.get('cf-ipcountry') : 'US';

  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const key = new Request(`https://cache.stylr/search?q=${encodeURIComponent(q.toLowerCase())}&c=${country}`);
  const hit = await cache?.match(key);
  if (hit) return hit;

  const [{ results, source }, full] = await Promise.all([
    searchSongs(q, country),
    searchAudius(q).catch(() => []),
  ]);
  if (!source && !full.length) return json({ error: 'Song search is unavailable right now. Try again in a minute.', results: [] }, 502);
  const response = new Response(JSON.stringify({ results, full, source }), {
    // Short: Deezer's preview links expire (the preview endpoint can refresh them by id).
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=600' },
  });
  if (cache) waitUntil?.(cache.put(key, response.clone()).catch(() => {}));
  return response;
}

export const onRequest = () => json({ error: 'Use GET.' }, 405);
