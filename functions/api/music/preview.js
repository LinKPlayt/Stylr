// GET /api/music/preview?src=… → the audio bytes of a song preview, so the app can read the
// beat (the preview hosts don't allow cross-origin reads). Only Apple's and Deezer's preview
// hosts are fetched: this is not an open proxy.
import { guardRequest, json } from '../../../lib/ai.js';

const MAX_BYTES = 10 * 1024 * 1024;
const HOSTS = [/(^|\.)itunes\.apple\.com$/, /(^|\.)mzstatic\.com$/, /(^|\.)dzcdn\.net$/, /(^|\.)deezer\.com$/];

export function allowedPreview(src) {
  try {
    const url = new URL(src);
    return url.protocol === 'https:' && !url.username && !url.port && HOSTS.some((h) => h.test(url.hostname)) ? url : null;
  } catch {
    return null;
  }
}

export async function onRequestGet({ request }) {
  const blocked = guardRequest(request, { max: 40, bucket: 'preview:' });
  if (blocked) return blocked;
  const url = allowedPreview(new URL(request.url).searchParams.get('src') ?? '');
  if (!url) return json({ error: 'That song can’t be loaded.' }, 400);

  let upstream;
  try {
    upstream = await fetch(url, { redirect: 'follow', cf: { cacheTtl: 86400, cacheEverything: true } });
  } catch {
    return json({ error: 'Couldn’t reach the song preview. Try again.' }, 502);
  }
  if (!upstream.ok) return json({ error: 'That preview isn’t available anymore. Try another song.' }, 502);
  const type = upstream.headers.get('content-type') ?? '';
  if (!/^audio\/|^application\/octet-stream|^video\/mp4/.test(type)) return json({ error: 'That preview isn’t audio.' }, 502);
  const length = Number(upstream.headers.get('content-length') ?? 0);
  if (length > MAX_BYTES) return json({ error: 'That preview is too big.' }, 502);
  const body = await upstream.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return json({ error: 'That preview is too big.' }, 502);
  return new Response(body, {
    headers: { 'content-type': type || 'audio/mp4', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' },
  });
}

export const onRequest = () => json({ error: 'Use GET.' }, 405);
