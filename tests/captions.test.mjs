import assert from 'node:assert/strict';
import test from 'node:test';
import { localCaptions } from '../web/js/quotes.js';
import { seededRandom } from '../web/js/planner.js';

test('offline captions: three different lines, and "More" gives a new set', () => {
  const a = localCaptions({ category: 'gym' }, seededRandom(1));
  const b = localCaptions({ category: 'gym' }, seededRandom(2));
  assert.equal(a.captions.length, 3);
  assert.equal(new Set(a.captions).size, 3);
  assert.notDeepEqual(a.captions, b.captions);
  assert.ok(a.hashtags.includes('#gymtok'));
});

test('offline captions: punchline quotes can get a "wait for it" line, others never do', () => {
  for (let seed = 1; seed < 40; seed++) {
    const plain = localCaptions({ text: 'x' }, seededRandom(seed)).captions;
    assert.ok(!plain.some((c) => /ending|wait for it/.test(c)));
  }
  const seen = new Set();
  for (let seed = 1; seed < 80; seed++) localCaptions({ text: 'x', punchline: 'y' }, seededRandom(seed)).captions.forEach((c) => seen.add(c));
  assert.ok(seen.has('the ending though 💀'));
});
