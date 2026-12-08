// Bumps the app version everywhere it lives: run before each deploy so open apps offer the update.
//   node scripts/bump-version.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../web/', import.meta.url);
const read = (f) => readFileSync(new URL(f, root), 'utf8');
const current = JSON.parse(read('version.json')).version;
const next = current + 1;
writeFileSync(new URL('version.json', root), `${JSON.stringify({ version: next })}\n`);
writeFileSync(new URL('js/version.js', root), read('js/version.js').replace(/APP_VERSION = \d+/, `APP_VERSION = ${next}`));
writeFileSync(new URL('sw.js', root), read('sw.js').replace(/stylr-v\d+/, `stylr-v${next}`));
console.log(`stylr ${current} → ${next}`);
