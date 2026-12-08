// Full-length songs from Audius (https://audius.org), a free music platform where artists and
// labels upload their own tracks. Its public API needs no key: just an app name. Used next to
// the 30-second previews from Deezer/iTunes, which are all those services allow.
import { clean } from './ai.js';

const APP = 'stylr';
const GATEWAY = 'https://api.audius.co';
const UA = { accept: 'application/json', 'user-agent': 'stylr/1.0 (+https://stylr-app.pages.dev)' };
let discovered = null; // { host, at }: a discovery node, if the gateway doesn't answer

async function bases() {
  const list = [`${GATEWAY}/v1`];
  if (discovered && Date.now() - discovered.at < 10 * 60_000) list.push(`${discovered.host}/v1`);
  return list;
}

async function discover() {
  try {
    const response = await fetch(GATEWAY, { headers: UA });
    const hosts = (await response.json())?.data;
    const host = Array.isArray(hosts) ? hosts.find((h) => /^https:\/\/[a-z0-9.-]+$/i.test(h)) : null;
    if (host) discovered = { host, at: Date.now() };
    return host ? `${host}/v1` : null;
  } catch {
    return null;
  }
}

/** GET an Audius API path from the gateway, falling back to a discovery node. */
export async function audiusFetch(path, init = {}) {
  const sep = path.includes('?') ? '&' : '?';
  const tried = new Set();
  const attempt = async (base) => {
    tried.add(base);
    const response = await fetch(`${base}${path}${sep}app_name=${APP}`, { ...init, headers: { ...UA, ...(init.headers ?? {}) } });
    if (!response.ok) throw new Error(`audius ${response.status}`);
    return response;
  };
  for (const base of await bases()) {
    try { return await attempt(base); } catch { /* next */ }
  }
  const fallback = await discover();
  if (fallback && !tried.has(fallback)) return attempt(fallback);
  throw new Error('Audius is unavailable');
}

export function fromAudius(data, limit = 10) {
  return (Array.isArray(data?.data) ? data.data : [])
    .filter((t) => t?.id && /^[A-Za-z0-9]{1,24}$/.test(t.id) && t.is_streamable !== false && !t.is_delete
      && Number(t.duration) >= 30 && Number(t.duration) <= 420) // up to 7 minutes: longer songs strain phone memory
    .slice(0, limit)
    .map((t) => ({
      id: `au-${t.id}`,
      title: clean(t.title, 120),
      artist: clean(t.user?.name, 120),
      album: '',
      artwork: t.artwork?.['480x480'] ?? t.artwork?.['150x150'] ?? null,
      preview: null,
      full: true,
      duration: Math.round(Number(t.duration)),
      explicit: false,
    }));
}

export async function searchAudius(q) {
  const response = await audiusFetch(`/tracks/search?query=${encodeURIComponent(q)}`, { cf: { cacheTtl: 300 } });
  return fromAudius(await response.json());
}

/** The Audius track id inside one of our ids (au-xxxx), or null. */
export const audiusId = (id) => /^au-([A-Za-z0-9]{1,24})$/.exec(id ?? '')?.[1] ?? null;

/** The full song's audio (follows Audius' redirect to the file). */
export function audiusStream(trackId) {
  return audiusFetch(`/tracks/${trackId}/stream`, { redirect: 'follow', cf: { cacheTtl: 86400, cacheEverything: true } });
}
