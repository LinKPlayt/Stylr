import assert from 'node:assert/strict';
import test from 'node:test';
import { downbeatTimes, gridAnalysis, retime } from '../web/js/beat.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

test('double puts a beat between every pair and keeps the downbeats', () => {
  const a = gridAnalysis(60, 8);
  const d = retime(a, 'double');
  assert.equal(d.bpm, 120);
  assert.equal(d.beatTimes.length, a.beatTimes.length * 2 - 1);
  close(d.beatTimes[1], 0.5);
  assert.deepEqual(downbeatTimes(d).slice(0, 2), [0, 2]);
});

test('half keeps every other beat, on the downbeats', () => {
  const a = { ...gridAnalysis(120, 8), downbeatPhase: 1 };
  const h = retime(a, 'half');
  assert.equal(h.bpm, 60);
  close(h.beatTimes[0], 0.5);
  assert.ok(h.beatTimes.every((t, i) => i === 0 || Math.abs(t - h.beatTimes[i - 1] - 1) < 1e-9));
  assert.ok(downbeatTimes(h).every((t) => downbeatTimes(a).includes(t)), 'downbeats are kept');
});

test('shift moves beats half a beat later; bar moves the 1', () => {
  const a = gridAnalysis(120, 4);
  const s = retime(a, 'shift');
  close(s.beatTimes[0], 0.25);
  assert.equal(s.beatTimes.length, a.beatTimes.length - 1);
  const b = retime(retime(a, 'bar'), 'bar');
  assert.equal(b.downbeatPhase, 2);
  close(downbeatTimes(b)[0], 1);
  assert.equal(retime(retime(b, 'bar'), 'bar').downbeatPhase, 0);
});

test('double then half gives the original beats back', () => {
  const a = { ...gridAnalysis(100, 10), downbeatPhase: 3 };
  const r = retime(retime(a, 'double'), 'half');
  assert.deepEqual(r.beatTimes.map((t) => t.toFixed(6)), a.beatTimes.map((t) => t.toFixed(6)));
  assert.equal(r.bpm, 100);
});
