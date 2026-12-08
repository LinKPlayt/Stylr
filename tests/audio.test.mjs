import assert from 'node:assert/strict';
import test from 'node:test';
import { extendAnalysis, loopChannels, loopRegion, needsLoop } from '../web/js/audio.js';
import { downbeatTimes, gridAnalysis } from '../web/js/beat.js';
import { makePlan } from '../web/js/planner.js';

const preview = () => ({ ...gridAnalysis(120, 30), downbeatPhase: 1, beatTimes: gridAnalysis(120, 30).beatTimes.map((t) => t + 0.2), duration: 30 });

test('loop region covers whole bars from a downbeat', () => {
  const a = preview();
  const r = loopRegion(a);
  assert.equal(r.startIndex, 1);
  assert.equal((r.endIndex - r.startIndex) % 4, 0);
  assert.ok(Math.abs(r.loopStart - 0.7) < 1e-9);
  assert.ok(r.loopEnd <= 30);
  assert.equal(loopRegion({ beatTimes: [0, 0.5, 1], downbeatPhase: 0, duration: 1.5 }), null);
});

test('extended analysis keeps a steady beat and downbeats on beat 1', () => {
  const a = preview();
  const r = loopRegion(a);
  const x = extendAnalysis(a, r, 60);
  assert.ok(x.duration >= 60);
  assert.equal(x.looped.originalDuration, 30);
  for (let i = 1; i < x.beatTimes.length; i++) {
    assert.ok(Math.abs(x.beatTimes[i] - x.beatTimes[i - 1] - 0.5) < 1e-6, `gap at ${i}`);
  }
  // every loop restart lands on a downbeat
  const downs = downbeatTimes(x).map((t) => t.toFixed(4));
  for (let t = r.loopEnd; t < x.duration; t += r.loopEnd - r.loopStart) assert.ok(downs.includes(t.toFixed(4)), `downbeat at ${t}`);
  assert.equal(x.beatStrengths.length, x.beatTimes.length);
});

test('a 30s preview can make a full 45s edit once looped', () => {
  const a = preview();
  assert.ok(needsLoop(a, 45));
  const x = extendAnalysis(a, loopRegion(a), 60);
  const plan = makePlan({ clips: [{ id: 'a', duration: 10 }, { id: 'b', duration: 10 }], analysis: x, targetLength: 45, beatsPerCut: 2, seed: 1 });
  assert.ok(plan.duration > 43.5 && plan.duration <= 45.01, String(plan.duration));
});

test('looped audio repeats the loop with a smooth join', () => {
  const rate = 100;
  const src = Float32Array.from({ length: 1000 }, (_, i) => i / 1000); // 10s ramp
  const region = { loopStart: 2, loopEnd: 8 };
  const [out] = loopChannels([src], rate, region, 20, 0.05);
  assert.equal(out.length, 2000);
  assert.equal(out[799], src[799]); // untouched before the first join
  assert.ok(Math.abs(out[800 + 10] - src[200 + 10]) < 1e-6); // after the fade: the loop start
  assert.ok(Math.abs(out[1400 + 20] - src[200 + 20]) < 1e-6); // second repeat
  // inside the fade the value moves from the natural tail toward the loop start
  assert.ok(Math.abs(out[800] - src[800]) < 0.05); // starts on the natural tail
  assert.ok(out[804] < out[800] && out[804] > src[204]); // and moves toward the loop start
});
