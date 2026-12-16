import assert from 'node:assert/strict';
import test from 'node:test';
import { measure } from '../web/js/moments.js';

const W = 54, H = 96;
const image = (f) => Float32Array.from({ length: W * H }, (_, i) => f(i % W, Math.floor(i / W)));
const checker = image((x, y) => (((x >> 2) + (y >> 2)) % 2 ? 220 : 30));
const blur = (img, r = 3) => image((x, y) => {
  let s = 0, n = 0;
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    const xx = Math.min(W - 1, Math.max(0, x + dx)), yy = Math.min(H - 1, Math.max(0, y + dy));
    s += img[yy * W + xx]; n++;
  }
  return s / n;
});

test('a sharp frame scores sharper than the same frame blurred', () => {
  assert.ok(measure(checker, null).sharp > 10 * measure(blur(checker), null).sharp);
});

test('brightness and contrast are measured', () => {
  const dark = image(() => 12);
  const m = measure(dark, null);
  assert.equal(Math.round(m.bright), 12);
  assert.equal(Math.round(m.contrast), 0);
  assert.ok(measure(checker, null).contrast > 80);
});

test('motion is the change from the frame before (none for the first frame)', () => {
  const moved = image((x, y) => (((x + 2 >> 2) + (y >> 2)) % 2 ? 220 : 30));
  assert.equal(measure(checker, null).motion, 0);
  assert.equal(measure(checker, checker).motion, 0);
  assert.ok(measure(moved, checker).motion > 40);
});
