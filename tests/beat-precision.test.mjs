import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeBeats, refineBeats } from '../web/js/beat.js';
import { RATE, errors, song } from './helpers/synth.mjs';

test('beats land within a couple of milliseconds of the drum hits', () => {
  for (const [bpm, first] of [[123, 0.317], [96, 0.05], [128, 0.4]]) {
    const { samples, beats } = song({ bpm, first });
    const a = analyzeBeats(samples, RATE);
    const e = errors(a.beatTimes, beats);
    assert.ok(e.n >= beats.length - 3, `${bpm}: most beats found (${e.n}/${beats.length})`);
    assert.ok(e.p90 <= 3, `${bpm}: 90% of beats within 3ms (got ${e.p90}ms)`);
  }
});

test('refinement fixes a tracker that is a frame off', () => {
  const { samples, beats } = song({ bpm: 110, first: 0.123 });
  const off = beats.map((t, i) => t + (i % 2 ? 0.018 : -0.012)); // ±1 frame of jitter
  const e = errors(refineBeats(samples, RATE, off), beats);
  assert.ok(e.meanAbs <= 2, `mean error ${e.meanAbs}ms`);
});

test('fast songs are not read at half speed; slow ones are not doubled', () => {
  assert.ok(Math.abs(analyzeBeats(song({ bpm: 140, first: 0.21 }).samples, RATE).bpm - 140) < 3);
  for (const bpm of [70, 78, 90]) {
    assert.ok(Math.abs(analyzeBeats(song({ bpm, first: 0.21 }).samples, RATE).bpm - bpm) < 3, `${bpm} kept`);
  }
});
