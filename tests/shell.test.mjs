import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const web = new URL('../web/', import.meta.url);
const sw = readFileSync(new URL('sw.js', web), 'utf8');
const html = readFileSync(new URL('index.html', web), 'utf8');
const shell = JSON.parse(`[${/const SHELL = \[([\s\S]*?)\];/.exec(sw)[1].replace(/'/g, '"').replace(/,\s*$/, '')}]`);
const modules = readdirSync(new URL('js/', web)).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`);

test('the service worker precaches every app module (so the app opens offline and instantly)', () => {
  for (const m of modules) assert.ok(shell.includes(m), `${m} missing from SHELL in sw.js`);
  for (const f of shell) {
    if (f === './') continue;
    assert.doesNotThrow(() => readFileSync(new URL(f, web)), `${f} is in SHELL but doesn't exist`);
  }
});

// Loaded on demand (exporting; finding clips' best moments; the AI beat check after a song is
// read), so not preloaded; still
// precached for offline use.
const LAZY = ['js/exporter.js', 'js/moments.js', 'js/neural.js', 'js/neural-core.js', 'js/neural-worker.js'];

test('index.html preloads every module the app starts with', () => {
  for (const m of modules.filter((x) => !LAZY.includes(x))) assert.ok(html.includes(`rel="modulepreload" href="${m}"`), `${m} not preloaded`);
  for (const m of LAZY) assert.ok(!html.includes(`href="${m}"`), `${m} is meant to load lazily`);
});

test('the export muxer is precached (exports work offline)', () => {
  assert.ok(shell.includes('vendor/mediabunny.js'));
});

test('the AI beat model and its runtime are kept by the service worker, and exist', () => {
  const files = JSON.parse(`[${/const MODEL_FILES = \[([\s\S]*?)\];/.exec(sw)[1].replace(/'/g, '"').replace(/,\s*$/, '')}]`);
  for (const f of files) assert.doesNotThrow(() => readFileSync(new URL(f, web)), `${f} is in MODEL_FILES but doesn't exist`);
  const worker = readFileSync(new URL('js/neural-worker.js', web), 'utf8');
  const model = /new URL\('\.\.\/(models\/[^']+)'/.exec(worker)[1];
  const runtime = /from '\.\.\/(vendor\/ort-[^']+)'/.exec(worker)[1];
  assert.ok(files.includes(model), `${model} not kept by the service worker`);
  assert.ok(files.includes(runtime), `${runtime} not kept by the service worker`);
  const dir = runtime.slice(0, runtime.lastIndexOf('/') + 1);
  for (const f of readdirSync(new URL(dir, web)).filter((x) => /\.(mjs|wasm)$/.test(x))) assert.ok(files.includes(dir + f), `${dir + f} not kept`);
});
