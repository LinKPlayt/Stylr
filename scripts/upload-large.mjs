// Uploads the files that build-embedded.mjs left out of the Function (over 1 MB: the AI beat
// model and its WebAssembly runtime) to a Workers KV namespace, and binds it as FILES in
// .deploy/wrangler.toml. Run it after build-embedded.mjs, before `wrangler pages deploy`:
//
//   node scripts/build-embedded.mjs
//   node scripts/upload-large.mjs            (WRANGLER=/path/to/wrangler.js to use a given copy)
//   cd .deploy && npx wrangler pages deploy public --project-name stylr-app
//
// Keys carry each file's content hash, so unchanged files aren't uploaded again and a deploy
// never serves a half-updated file. KV values can be up to 25 MiB; the free plan has 1 GB.

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const deploy = join(root, '.deploy');
const NAMESPACE = 'stylr-files';
const MAX_VALUE = 25 * 1024 * 1024;

function wrangler(...args) {
  const [cmd, pre] = process.env.WRANGLER ? [process.execPath, [process.env.WRANGLER]] : ['npx', ['wrangler']];
  return execFileSync(cmd, [...pre, ...args], { cwd: deploy, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
}
const json = (text) => JSON.parse(text.slice(text.search(/[[{]/)));

const large = JSON.parse(readFileSync(join(deploy, 'large.json'), 'utf8'));
const files = Object.values(large);
if (!files.length) {
  console.log('No large files: nothing to upload.');
  process.exit(0);
}
// Each file, and its gzipped copy where the build made one.
const uploads = files.flatMap((f) => [{ key: f.key, path: f.path, size: f.size }, ...(f.gzKey ? [{ key: f.gzKey, path: f.gzPath, size: f.gzSize }] : [])]);
for (const f of uploads) if (f.size > MAX_VALUE) throw new Error(`${f.path} is over the 25 MiB KV limit`);

let namespace = json(wrangler('kv', 'namespace', 'list')).find((n) => n.title === NAMESPACE);
if (!namespace) {
  wrangler('kv', 'namespace', 'create', NAMESPACE);
  namespace = json(wrangler('kv', 'namespace', 'list')).find((n) => n.title === NAMESPACE);
  if (!namespace) throw new Error(`couldn't create the KV namespace ${NAMESPACE}`);
}
const have = new Set(json(wrangler('kv', 'key', 'list', `--namespace-id=${namespace.id}`, '--remote')).map((k) => k.name));
for (const f of uploads) {
  if (have.has(f.key)) { console.log(`up to date: ${f.key}`); continue; }
  console.log(`uploading ${f.key} (${(f.size / 1048576).toFixed(1)} MB)…`);
  wrangler('kv', 'key', 'put', f.key, `--path=${f.path}`, `--namespace-id=${namespace.id}`, '--remote');
}
appendFileSync(join(deploy, 'wrangler.toml'), `\n# Large files (see scripts/upload-large.mjs).\n[[kv_namespaces]]\nbinding = "FILES"\nid = "${namespace.id}"\n`);
console.log(`KV namespace ${NAMESPACE} (${namespace.id}) bound as FILES in .deploy/wrangler.toml.`);
