import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { APP_VERSION } from '../web/js/version.js';

test('app, version.json and service worker cache agree on the version', () => {
  const json = JSON.parse(readFileSync(new URL('../web/version.json', import.meta.url), 'utf8'));
  const sw = readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');
  assert.equal(json.version, APP_VERSION);
  assert.match(sw, new RegExp(`'stylr-v${APP_VERSION}'`));
  assert.match(sw, /'js\/version\.js'/);
});
