import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequestGet as preview, allowedPreview } from '../functions/api/music/preview.js';
import { onRequestGet as search, fromItunes, fromDeezer } from '../functions/api/music/search.js';
import { audiusId, fromAudius } from '../lib/audius.js';

const realFetch = globalThis.fetch;
const withFetch = async (impl, fn) => {
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
};
const get = (path, headers = {}) => new Request(`https://stylr.test${path}`, { headers: { 'cf-connecting-ip': `ip-${Math.random()}`, ...headers } });

test('maps iTunes and Deezer results, skipping songs without previews', () => {
  const it = fromItunes({ results: [
    { kind: 'song', trackId: 1, trackName: 'Song', artistName: 'Artist', collectionName: 'LP', artworkUrl100: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg', previewUrl: 'https://audio-ssl.itunes.apple.com/p.m4a', trackExplicitness: 'explicit' },
    { kind: 'song', trackId: 2, trackName: 'No preview' },
  ] });
  assert.deepEqual(it, [{ id: 'it-1', title: 'Song', artist: 'Artist', album: 'LP', artwork: 'https://is1-ssl.mzstatic.com/a/300x300bb.jpg', preview: 'https://audio-ssl.itunes.apple.com/p.m4a', explicit: true }]);
  const dz = fromDeezer({ data: [{ id: 9, title: 'T', artist: { name: 'A' }, album: { title: 'B', cover_medium: 'c' }, preview: 'https://cdnt-preview.dzcdn.net/x.mp3' }] });
  assert.equal(dz[0].id, 'dz-9');
  assert.equal(dz[0].preview, 'https://cdnt-preview.dzcdn.net/x.mp3');
});

test('search falls back to iTunes when Deezer fails', async () => {
  const calls = [];
  const res = await withFetch(async (url) => {
    calls.push(String(url));
    if (String(url).includes('audius')) return new Response('nope', { status: 503 });
    if (String(url).includes('deezer')) return new Response('nope', { status: 503 });
    return Response.json({ results: [{ kind: 'song', trackId: 1, trackName: 'Fallback', artistName: 'X', previewUrl: 'https://audio-ssl.itunes.apple.com/1.m4a' }] });
  }, () => search({ request: get('/api/music/search?q=blinding%20lights') }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, 'itunes');
  assert.equal(data.results[0].title, 'Fallback');
  const music = calls.filter((u) => !u.includes('audius'));
  assert.match(music[0], /api\.deezer\.com\/search\?q=blinding%20lights/);
  assert.match(music[1], /itunes\.apple\.com\/search\?term=blinding%20lights/);
  assert.deepEqual(data.full, []);
});

test('search rejects other websites and short queries', async () => {
  assert.equal((await search({ request: get('/api/music/search?q=hi', { origin: 'https://evil.example' }) })).status, 403);
  assert.equal((await search({ request: get('/api/music/search?q=hi', { 'sec-fetch-site': 'cross-site' }) })).status, 403);
  const empty = await search({ request: get('/api/music/search?q=a') });
  assert.deepEqual((await empty.json()).results, []);
});

test('preview only fetches from Apple/Deezer preview hosts', async () => {
  assert.ok(allowedPreview('https://audio-ssl.itunes.apple.com/itunes-assets/x.m4a'));
  assert.ok(allowedPreview('https://cdnt-preview.dzcdn.net/api/1/1/a.mp3?hdnea=x'));
  for (const bad of ['http://audio-ssl.itunes.apple.com/x.m4a', 'https://evil.com/x.mp3', 'https://itunes.apple.com.evil.com/x', 'https://user@audio-ssl.itunes.apple.com/x', 'https://169.254.169.254/', 'nonsense']) {
    assert.equal(allowedPreview(bad), null, bad);
  }
  const res = await preview({ request: get('/api/music/preview?src=' + encodeURIComponent('https://evil.com/a.mp3')) });
  assert.equal(res.status, 400);
});

test('preview passes the audio through', async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const res = await withFetch(async () => new Response(bytes, { headers: { 'content-type': 'audio/x-m4a', 'content-length': '4' } }),
    () => preview({ request: get('/api/music/preview?src=' + encodeURIComponent('https://audio-ssl.itunes.apple.com/a.m4a')) }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/x-m4a');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
  const html = await withFetch(async () => new Response('<html>', { headers: { 'content-type': 'text/html' } }),
    () => preview({ request: get('/api/music/preview?src=' + encodeURIComponent('https://audio-ssl.itunes.apple.com/a.m4a')) }));
  assert.equal(html.status, 502);
});

test('expired Deezer links are refreshed by track id', async () => {
  const { expired } = await import('../functions/api/music/preview.js');
  const old = 'https://cdnt-preview.dzcdn.net/api/1/1/a.mp3?hdnea=exp=1000~acl=x';
  assert.equal(expired(new URL(old)), true);
  assert.equal(expired(new URL(`https://cdnt-preview.dzcdn.net/a.mp3?hdnea=exp=${Math.floor(Date.now() / 1000) + 900}`)), false);
  const calls = [];
  const res = await withFetch(async (url) => {
    calls.push(String(url));
    if (String(url).startsWith('https://api.deezer.com/track/42')) return Response.json({ preview: 'https://cdnt-preview.dzcdn.net/fresh.mp3?hdnea=exp=9999999999' });
    if (String(url).includes('fresh.mp3')) return new Response(new Uint8Array(2000), { headers: { 'content-type': 'audio/mpeg' } });
    return new Response('expired', { status: 403 });
  }, () => preview({ request: get('/api/music/preview?id=dz-42&src=' + encodeURIComponent(old)) }));
  assert.equal(res.status, 200);
  assert.equal(calls[0], 'https://api.deezer.com/track/42'); // expired: refreshed before fetching
  assert.ok(calls.some((c) => c.includes('fresh.mp3')));
});

test('a Deezer link that fails is retried with a fresh one', async () => {
  let n = 0;
  const res = await withFetch(async (url) => {
    if (String(url).startsWith('https://api.deezer.com/track/7')) return Response.json({ preview: 'https://cdnt-preview.dzcdn.net/new.mp3' });
    if (String(url).includes('new.mp3')) return new Response(new Uint8Array(1500), { headers: { 'content-type': 'audio/mpeg' } });
    n++;
    return new Response('gone', { status: 403 });
  }, () => preview({ request: get('/api/music/preview?id=dz-7&src=' + encodeURIComponent('https://cdnt-preview.dzcdn.net/old.mp3')) }));
  assert.equal(res.status, 200);
  assert.equal(n, 1);
});

test('preview answers byte ranges (Safari needs them to play)', async () => {
  const bytes = Uint8Array.from({ length: 100 }, (_, i) => i);
  const src = encodeURIComponent('https://audio-ssl.itunes.apple.com/a.m4a');
  const ranged = await withFetch(async () => new Response(bytes, { headers: { 'content-type': 'audio/x-m4a' } }),
    () => preview({ request: get(`/api/music/preview?src=${src}`, { range: 'bytes=10-19' }) }));
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 10-19/100');
  assert.deepEqual([...new Uint8Array(await ranged.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  const probe = await withFetch(async () => new Response(bytes, { headers: { 'content-type': 'audio/x-m4a' } }),
    () => preview({ request: get(`/api/music/preview?src=${src}`, { range: 'bytes=0-1' }) }));
  assert.equal(probe.headers.get('content-length'), '2');
  const tail = await withFetch(async () => new Response(bytes, { headers: { 'content-type': 'audio/x-m4a' } }),
    () => preview({ request: get(`/api/music/preview?src=${src}`, { range: 'bytes=-5' }) }));
  assert.equal(tail.headers.get('content-range'), 'bytes 95-99/100');
});

const auTrack = (id, extra = {}) => ({ id, title: `Song ${id}`, duration: 200, user: { name: 'Artist' }, artwork: { '480x480': 'https://img.example/a.jpg' }, ...extra });

test('maps Audius full-length songs, skipping clips, odd ids and unstreamable tracks', () => {
  const out = fromAudius({ data: [auTrack('Ab12'), auTrack('short', { duration: 12 }), auTrack('bad/id'), auTrack('Nope', { is_streamable: false })] });
  assert.deepEqual(out, [{ id: 'au-Ab12', title: 'Song Ab12', artist: 'Artist', album: '', artwork: 'https://img.example/a.jpg', preview: null, full: true, duration: 200, explicit: false }]);
  assert.equal(audiusId('au-Ab12'), 'Ab12');
  assert.equal(audiusId('au-../x'), null);
  assert.equal(audiusId('dz-1'), null);
});

test('search returns full songs next to previews', async () => {
  const res = await withFetch(async (url) => {
    const u = String(url);
    if (u.includes('audius')) {
      assert.match(u, /^https:\/\/api\.audius\.co\/v1\/tracks\/search\?query=lofi%20beat&app_name=stylr$/);
      return Response.json({ data: [auTrack('Full1')] });
    }
    return Response.json({ data: [{ id: 1, title: 'P', artist: { name: 'A' }, album: {}, preview: 'https://cdnt-preview.dzcdn.net/1.mp3' }] });
  }, () => search({ request: get('/api/music/search?q=lofi%20beat') }));
  const data = await res.json();
  assert.equal(data.results[0].id, 'dz-1');
  assert.equal(data.full[0].id, 'au-Full1');
  assert.equal(data.full[0].full, true);
});

test('full songs stream from Audius by id, with a discovery-node fallback', async () => {
  const calls = [];
  const res = await withFetch(async (url) => {
    const u = String(url);
    calls.push(u);
    if (u === 'https://api.audius.co') return Response.json({ data: ['https://node.audius.example'] });
    if (u.startsWith('https://api.audius.co/v1/')) return new Response('down', { status: 502 });
    if (u === 'https://node.audius.example/v1/tracks/Full1/stream?app_name=stylr') return new Response(new Uint8Array(4000), { headers: { 'content-type': 'audio/mpeg' } });
    return new Response('?', { status: 404 });
  }, () => preview({ request: get('/api/music/preview?id=au-Full1&src=https%3A%2F%2Fevil.example%2Fx.mp3') }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  assert.equal((await res.arrayBuffer()).byteLength, 4000);
  assert.ok(!calls.some((u) => u.includes('evil')), 'the client-supplied src is ignored for full songs');
});
