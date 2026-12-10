import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeBeats, bestStart, createFFT, gridAnalysis } from '../web/js/beat.js';

const RATE = 11025;

function clickTrack(bpm, duration = 20, first = 0.5) {
  const samples = new Float32Array(Math.floor(RATE * duration));
  const clicks = [];
  for (let t = first; t < duration - 0.1; t += 60 / bpm) {
    clicks.push(t);
    const start = Math.floor(t * RATE);
    for (let i = 0; i < 0.03 * RATE && start + i < samples.length; i++) {
      samples[start + i] = Math.sin((2 * Math.PI * 1000 * i) / RATE) * Math.exp(-i / (0.005 * RATE));
    }
  }
  return { samples, clicks };
}

test('detects the tempo of click tracks', () => {
  for (const bpm of [100, 120, 128, 150]) {
    const { samples } = clickTrack(bpm);
    const a = analyzeBeats(samples, RATE);
    assert.ok(Math.abs(a.bpm - bpm) < bpm * 0.03, `${bpm} BPM detected as ${a.bpm}`);
  }
});

test('beats line up with the clicks', () => {
  const { samples, clicks } = clickTrack(120);
  const a = analyzeBeats(samples, RATE);
  assert.ok(a.beatTimes.length > 30);
  for (const beat of a.beatTimes.slice(2, -2)) {
    const nearest = Math.min(...clicks.map((c) => Math.abs(c - beat)));
    assert.ok(nearest < 0.06, `beat at ${beat}s is ${nearest}s from a click`);
  }
});

test('silence falls back to a 120 BPM grid', () => {
  const a = analyzeBeats(new Float32Array(RATE * 5), RATE);
  assert.equal(a.bpm, 120);
  assert.ok(a.beatTimes.length > 0);
});

test('FFT puts a cosine in the right bins', () => {
  const n = 64;
  const re = Float64Array.from({ length: n }, (_, i) => Math.cos((2 * Math.PI * 4 * i) / n));
  const im = new Float64Array(n);
  createFFT(n)(re, im);
  assert.ok(Math.abs(re[4] - n / 2) < 1e-9);
  assert.ok(Math.abs(re[60] - n / 2) < 1e-9);
  assert.ok(Math.abs(re[5]) + Math.abs(im[5]) < 1e-9);
});

test('best start: a short build-up, then the drop a few seconds in', () => {
  const a = gridAnalysis(120, 60);
  a.beatStrengths = a.beatTimes.map((t) => (t >= 30 && t < 45 ? 1 : 0.2));
  const start = bestStart(a, 15);
  assert.ok(30 - start >= 2.5 && 30 - start <= 5, `drop ${30 - start}s in`);
  assert.equal(start % 2, 0); // on a downbeat (2s bars at 120 BPM)
});

test('best start: no clear drop → the most energetic stretch', () => {
  const a = gridAnalysis(120, 60);
  a.beatStrengths = a.beatTimes.map((t) => 0.2 + (0.8 * t) / 60); // a slow build, no sudden drop
  assert.equal(bestStart(a, 15), 44); // the loudest stretch that fits
});
