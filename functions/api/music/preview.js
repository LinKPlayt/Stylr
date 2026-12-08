// GET /api/music/preview?src=… → the audio bytes of a song preview, so the app can read the
// beat (the preview hosts don't allow cross-origin reads). Only Apple's and Deezer's preview
// hosts are fetched: this is not an open proxy.
import { guardRequest, json } from '../../../lib/ai.js';
import { audiusId, audiusStream } from '../../../lib/audius.js';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FULL_BYTES = 25 * 1024 * 1024; // a full song (Audius): up to ~10 minutes
const HOSTS = [/(^|\.)itunes\.apple\.com$/, /(^|\.)mzstatic\.com$/, /(^|\.)dzcdn\.net$/, /(^|\.)deezer\.com$/];

export function allowedPreview(src) {
  try {
    const url = new URL(src);
    return url.protocol === 'https:' && !url.username && !url.port && HOSTS.some((h) => h.test(url.hostname)) ? url : null;
  } catch {
    return null;
  }
}

/** Deezer preview links are signed and expire after ~15 minutes. */
export function expired(url, now = Date.now()) {
  const exp = /exp=(\d+)/.exec(url.search)?.[1];
  return exp ? Number(exp) * 1000 < now + 60_000 : false;
}

/** A fresh preview link for a Deezer track id (dz-123), or null. */
async function freshDeezer(id) {
  const n = /^dz-(\d{1,15})$/.exec(id)?.[1];
  if (!n) return null;
  try {
    const response = await fetch(`https://api.deezer.com/track/${n}`, { headers: { accept: 'application/json' } });
    const data = await response.json();
    return data?.preview ? allowedPreview(data.preview) : null;
  } catch {
    return null;
  }
}

async function fetchAudio(url) {
  try {
    return await fetch(url, { redirect: 'follow', cf: { cacheTtl: 86400, cacheEverything: true } });
  } catch {
    return null;
  }
}

export async function onRequestGet({ request }) {
  const blocked = guardRequest(request, { max: 60, bucket: 'preview:' });
  if (blocked) return blocked;
  const params = new URL(request.url).searchParams;
  const id = params.get('id') ?? '';
  const full = audiusId(id);
  if (full) return fullSong(request, full);
  let url = allowedPreview(params.get('src') ?? '');
  const isDeezer = /^dz-\d+$/.test(id);
  if (!url && !isDeezer) return json({ error: 'That song can’t be loaded.' }, 400);
  if (isDeezer && (!url || expired(url))) url = (await freshDeezer(id)) ?? url;
  if (!url) return json({ error: 'That preview isn’t available anymore. Try another song.' }, 502);

  let upstream = await fetchAudio(url);
  if ((!upstream || !upstream.ok) && isDeezer) {
    const fresh = await freshDeezer(id); // the signed link may have just expired
    if (fresh) upstream = await fetchAudio(fresh);
  }
  if (!upstream) return json({ error: 'Couldn’t reach the song preview. Try again.' }, 502);
  if (!upstream.ok) return json({ error: 'That preview isn’t available anymore. Try another song.' }, 502);
  const type = upstream.headers.get('content-type') ?? '';
  if (!/^audio\/|^application\/octet-stream|^video\/mp4/.test(type)) return json({ error: 'That preview isn’t audio.' }, 502);
  const length = Number(upstream.headers.get('content-length') ?? 0);
  if (length > MAX_BYTES) return json({ error: 'That preview is too big.' }, 502);
  const body = await upstream.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return json({ error: 'That preview is too big.' }, 502);
  return rangeResponse(request, body, type || 'audio/mp4');
}

/** A full-length Audius song, by track id (we build the URL: the client can't pick a host). */
async function fullSong(request, trackId) {
  let upstream;
  try {
    upstream = await audiusStream(trackId);
  } catch {
    return json({ error: 'Couldn’t load that song right now. Try again, or pick another.' }, 502);
  }
  const type = upstream.headers.get('content-type') ?? '';
  if (!/^audio\/|^application\/octet-stream/.test(type)) return json({ error: 'That song isn’t audio.' }, 502);
  if (Number(upstream.headers.get('content-length') ?? 0) > MAX_FULL_BYTES) return json({ error: 'That song is too long to use.' }, 502);
  const body = await upstream.arrayBuffer();
  if (body.byteLength > MAX_FULL_BYTES) return json({ error: 'That song is too long to use.' }, 502);
  return rangeResponse(request, body, type || 'audio/mpeg');
}

/** Safari plays media only from servers that answer byte-range requests. */
export function rangeResponse(request, body, type) {
  const size = body.byteLength;
  const headers = {
    'content-type': type,
    'accept-ranges': 'bytes',
    'cache-control': 'public, max-age=600',
    'x-content-type-options': 'nosniff',
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
  if (!range || (range[1] === '' && range[2] === '')) {
    return new Response(body, { headers: { ...headers, 'content-length': String(size) } });
  }
  let start = range[1] === '' ? Math.max(0, size - Number(range[2])) : Number(range[1]);
  let end = range[1] === '' || range[2] === '' ? size - 1 : Math.min(Number(range[2]), size - 1);
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } });
  }
  return new Response(body.slice(start, end + 1), {
    status: 206,
    headers: { ...headers, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` },
  });
}

export const onRequest = () => json({ error: 'Use GET.' }, 405);
