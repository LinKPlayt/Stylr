import assert from 'node:assert/strict';
import test from 'node:test';
import { downbeatTimes } from '../web/js/beat.js';
import {
  NEURAL, aggregate, beatEnergy, beatsFromLogits, chunkAt, chunkStarts, logMel, melFilters, neuralAnalysis, peakFrames,
} from '../web/js/neural-core.js';

// Reference values from an independent numpy implementation of torchaudio's MelSpectrogram
// (checked against torchaudio's own filterbank and the model authors' log-mel export).
const REF = {
  weights: { '2,0': 0.5115261288480314, '3,0': 0.6454879861669842, '27,20': 0.4138267465273607, '84,60': 0.4682755103762824, '311,110': 0.15968740500661296, '500,127': 0.8161114393234093 },
  firstBins: [2, 3, 93, 485],
  frames: 26,
  mel: { '0,0': 6.016454185247408, '0,10': 5.807364219541537, '5,40': 3.4811632614074783, '12,64': 0.006878201848902053, '25,100': 3.09304923761795, '25,127': 2.840717822193508 },
  meanFrame10: 4.4195737143094895,
};

function referenceSignal() {
  const sr = NEURAL.sampleRate, n = sr / 2;
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.3 * Math.sin(2 * Math.PI * 220 * (i / sr)) + 0.1 * Math.sin(2 * Math.PI * 3000 * (i / sr)) + (i % 2205 === 0 ? 0.8 : 0);
  return x;
}

test('mel filters match torchaudio (Slaney scale, no normalisation)', () => {
  const filters = melFilters();
  assert.equal(filters.length, 128);
  const weight = (bin, mel) => { const f = filters[mel]; const k = bin - f.first; return k >= 0 && k < f.weights.length ? f.weights[k] : 0; };
  for (const [key, value] of Object.entries(REF.weights)) {
    const [bin, mel] = key.split(',').map(Number);
    assert.ok(Math.abs(weight(bin, mel) - value) < 1e-9, `weight ${key}: ${weight(bin, mel)} vs ${value}`);
  }
  assert.deepEqual([0, 1, 64, 127].map((m) => filters[m].first), REF.firstBins);
});

test('log-mel spectrogram matches the reference front end', () => {
  const { data, frames } = logMel(referenceSignal());
  assert.equal(frames, REF.frames);
  for (const [key, value] of Object.entries(REF.mel)) {
    const [f, m] = key.split(',').map(Number);
    assert.ok(Math.abs(data[f * 128 + m] - value) < 1e-4, `mel ${key}: ${data[f * 128 + m]} vs ${value}`);
  }
  let sum = 0;
  for (let m = 0; m < 128; m++) sum += data[10 * 128 + m];
  assert.ok(Math.abs(sum / 128 - REF.meanFrame10) < 1e-4);
});

test('windows cover every frame, the last one ending at the end of the piece', () => {
  const { chunk, border } = NEURAL;
  for (const frames of [1, 100, 1488, 1489, 1500, 1501, 2977, 15000]) {
    const starts = chunkStarts(frames);
    const covered = new Uint8Array(frames);
    for (const s of starts) for (let f = Math.max(0, s + border); f < Math.min(frames, s + chunk - border); f++) covered[f] = 1;
    assert.ok(covered.every(Boolean), `${frames} frames: ${starts}`);
    if (frames > chunk - 2 * border) assert.equal(starts.at(-1) + chunk - border, frames);
  }
  assert.deepEqual(chunkStarts(1501), [-6, 7]); // as the reference splits a 30s preview
});

test('a window is zero-padded outside the piece', () => {
  const mel = { data: Float32Array.from({ length: 10 * 128 }, (_, i) => 1 + Math.floor(i / 128)), frames: 10 };
  const w = chunkAt(mel, -6);
  assert.equal(w.length, NEURAL.chunk * 128);
  assert.equal(w[5 * 128], 0);
  assert.equal(w[6 * 128], 1); // frame 0
  assert.equal(w[15 * 128 + 3], 10); // frame 9
  assert.equal(w[16 * 128], 0);
});

test('aggregation keeps the earlier window where windows overlap, without their borders', () => {
  const { chunk } = NEURAL;
  const win = (start, value) => ({ start, beat: new Float32Array(chunk).fill(value), downbeat: new Float32Array(chunk).fill(-value) });
  const frames = 2000;
  const { beat, downbeat } = aggregate([win(-6, 1), win(494, 2)], frames);
  assert.equal(beat[0], 1);
  assert.equal(beat[1487], 1); // first window still (its border starts at 1488)
  assert.equal(beat[1488], 2);
  assert.equal(beat[1987], 2);
  assert.equal(beat[1988], -1000); // past the second window's border: no prediction
  assert.equal(downbeat[100], -1);
});

test('peak picking: local maxima above 0 within ±3 frames, neighbours merged', () => {
  const logits = new Float32Array(40).fill(-5);
  logits[5] = 2; logits[7] = 1; // 7 isn't a maximum (5 is within 3 frames)
  logits[20] = 3; logits[21] = 3; // a flat top: merged to 20.5
  logits[30] = -0.5; // below 0
  logits[35] = 0.5;
  assert.deepEqual(peakFrames(logits), [5, 20.5, 35]);
});

test('downbeats are moved onto the nearest beat', () => {
  const beat = new Float32Array(300).fill(-5), downbeat = new Float32Array(300).fill(-5);
  for (const f of [25, 50, 75, 100, 125, 150]) beat[f] = 4;
  downbeat[27] = 3; downbeat[124] = 3;
  const { beats, downbeats } = beatsFromLogits({ beat, downbeat });
  assert.deepEqual(beats, [0.5, 1, 1.5, 2, 2.5, 3]);
  assert.deepEqual(downbeats, [0.5, 2.5]);
});

/** ~11 kHz clicks on the given beat times (louder on the "1"). */
function clicks(times, duration, sampleRate = 11025, accent = () => false) {
  const x = new Float32Array(Math.round(duration * sampleRate));
  times.forEach((t, i) => {
    const at = Math.round(t * sampleRate);
    for (let k = 0; k < 200 && at + k < x.length; k++) x[at + k] += (accent(i) ? 0.9 : 0.5) * Math.exp(-k / 40) * (k % 2 ? 1 : -1);
  });
  return x;
}

test('neural analysis: fills missed beats, drops doubled ones, finds the "1"', () => {
  const sampleRate = 11025, duration = 30, period = 0.5;
  const truth = Array.from({ length: 58 }, (_, i) => 0.5 + i * period);
  const samples = clicks(truth, duration, sampleRate, (i) => i % 4 === 2);
  const found = {
    // the network stayed silent for beats 20–23 and doubled beat 30
    beats: truth.filter((_, i) => i < 20 || i > 23).concat([truth[30] + 0.1]).sort((a, b) => a - b),
    downbeats: truth.filter((_, i) => i % 4 === 2),
  };
  const a = neuralAnalysis(found, { samples, sampleRate, duration });
  assert.ok(a && a.neural && !a.isGrid);
  assert.equal(a.beatTimes.length, truth.length);
  a.beatTimes.forEach((t, i) => assert.ok(Math.abs(t - truth[i]) < 0.012, `beat ${i}: ${t} vs ${truth[i]}`));
  assert.ok(Math.abs(a.bpm - 120) < 0.5, `bpm ${a.bpm}`);
  assert.equal(a.downbeatPhase, 2);
  assert.ok(downbeatTimes(a).every((t) => found.downbeats.some((d) => Math.abs(d - t) < 0.012)));
  assert.equal(a.beatStrengths.length, a.beatTimes.length);
  assert.equal(Math.max(...a.beatStrengths), 1);
  assert.equal(a.duration, duration);
});

test('neural analysis: no steady beat means the regular tracker stays (null)', () => {
  const sampleRate = 11025, duration = 30;
  const samples = new Float32Array(duration * sampleRate);
  const audio = { samples, sampleRate, duration };
  assert.equal(neuralAnalysis({ beats: [1, 2, 3], downbeats: [] }, audio), null); // too few
  const fast = Array.from({ length: 100 }, (_, i) => i * 0.2); // 300 BPM
  assert.equal(neuralAnalysis({ beats: fast, downbeats: [] }, audio), null);
  const fragment = Array.from({ length: 12 }, (_, i) => 3 + i * 0.5); // 6s of beat in 30s
  assert.equal(neuralAnalysis({ beats: fragment, downbeats: [] }, audio), null);
});

test('beat energy: RMS from each beat to the next, loudest = 1', () => {
  const sampleRate = 1000;
  const samples = new Float32Array(3000);
  samples.fill(0.2, 0, 1000);
  samples.fill(0.4, 1000, 2000);
  samples.fill(0.1, 2000, 3000);
  const e = beatEnergy(samples, sampleRate, [0, 1, 2]);
  assert.ok(Math.abs(e[0] - 0.5) < 1e-6 && e[1] === 1 && Math.abs(e[2] - 0.25) < 1e-6, String(e));
});
