import assert from 'node:assert/strict';
import test from 'node:test';
import { onRequestGet as preview, allowedPreview } from '../functions/api/music/preview.js';
import { onRequestGet as search, fromItunes, fromDeezer } from '../functions/api/music/search.js';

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
    if (String(url).includes('deezer')) return new Response('nope', { status: 503 });
    return Response.json({ results: [{ kind: 'song', trackId: 1, trackName: 'Fallback', artistName: 'X', previewUrl: 'https://audio-ssl.itunes.apple.com/1.m4a' }] });
  }, () => search({ request: get('/api/music/search?q=blinding%20lights') }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, 'itunes');
  assert.equal(data.results[0].title, 'Fallback');
  assert.match(calls[0], /api\.deezer\.com\/search\?q=blinding%20lights/);
  assert.match(calls[1], /itunes\.apple\.com\/search\?term=blinding%20lights/);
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
