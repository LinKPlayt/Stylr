// AI beat tracking with "Beat This!" (Foscarin, Schlüter & Widmer, ISMIR 2024; CPJKU, MIT licence).
// The network runs in a worker (neural-worker.js); this file holds everything around it, ported
// from the reference package (beat-this 1.1.0) so the results match it:
//   log-mel front end  → torchaudio MelSpectrogram (22050 Hz, n_fft 1024, hop 441 = 50 fps,
//                        periodic Hann, centred with reflect padding, magnitude / √n_fft,
//                        128 Slaney-scale mels 30–11000 Hz, no filter normalisation),
//                        then log1p(1000·x)
//   split / aggregate  → inference.split_piece + aggregate_prediction (1500-frame windows,
//                        6-frame borders, "keep_first")
//   peak picking       → Postprocessor "minimal" (local maxima within ±3 frames with logit > 0,
//                        adjacent peaks merged, downbeats moved onto the nearest beat)
// Pure functions only (no DOM, no workers), so they run in tests too.
import { createFFT, refineBeats } from './beat.js';

export const NEURAL = { sampleRate: 22050, nFft: 1024, hop: 441, mels: 128, fMin: 30, fMax: 11000, fps: 50, chunk: 1500, border: 6 };

const F_SP = 200 / 3, MIN_LOG_HZ = 1000, MIN_LOG_MEL = MIN_LOG_HZ / F_SP, LOGSTEP = Math.log(6.4) / 27;
const hzToMel = (f) => (f >= MIN_LOG_HZ ? MIN_LOG_MEL + Math.log(f / MIN_LOG_HZ) / LOGSTEP : f / F_SP);
const melToHz = (m) => (m >= MIN_LOG_MEL ? MIN_LOG_HZ * Math.exp(LOGSTEP * (m - MIN_LOG_MEL)) : F_SP * m);

/**
 * The triangular Slaney mel filters, stored sparsely: for each mel band, its first FFT bin and
 * weights. weight(bin, mel) equals torchaudio's melscale_fbanks(513, 30, 11000, 128, 22050,
 * norm=None, mel_scale='slaney').
 */
export function melFilters() {
  const { nFft, mels, fMin, fMax, sampleRate } = NEURAL;
  const bins = nFft / 2 + 1;
  const nyquist = Math.floor(sampleRate / 2);
  const freqs = Array.from({ length: bins }, (_, i) => (nyquist * i) / (bins - 1));
  const lo = hzToMel(fMin), hi = hzToMel(fMax);
  const pts = Array.from({ length: mels + 2 }, (_, i) => melToHz(lo + ((hi - lo) * i) / (mels + 1)));
  const filters = [];
  for (let m = 0; m < mels; m++) {
    const left = pts[m], centre = pts[m + 1], right = pts[m + 2];
    const weights = [];
    let first = -1;
    for (let b = 0; b < bins; b++) {
      const w = Math.max(0, Math.min((freqs[b] - left) / (centre - left), (right - freqs[b]) / (right - centre)));
      if (w > 0) { if (first < 0) first = b; weights[b - first] = w; } else if (first >= 0) break;
    }
    filters.push({ first: Math.max(0, first), weights: Float64Array.from(weights) });
  }
  return filters;
}

/**
 * Log-mel spectrogram of mono 22050 Hz audio: one row of 128 values per 20ms frame.
 * @param {Float32Array} x
 * @returns {{data: Float32Array, frames: number}}  data is frames × 128, row-major
 */
export function logMel(x) {
  const { nFft, hop, mels } = NEURAL;
  const half = nFft / 2;
  const frames = 1 + Math.floor(x.length / hop);
  const at = (i) => {
    // centre=True with reflect padding (the edge sample itself isn't repeated)
    const n = x.length;
    if (n === 1) return x[0];
    let k = i;
    while (k < 0 || k >= n) k = k < 0 ? -k : 2 * (n - 1) - k;
    return x[k];
  };
  const window = new Float64Array(nFft);
  for (let i = 0; i < nFft; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nFft);
  const fft = createFFT(nFft);
  const re = new Float64Array(nFft), im = new Float64Array(nFft), mag = new Float64Array(half + 1);
  const filters = melFilters();
  const scale = 1 / Math.sqrt(nFft);
  const data = new Float32Array(frames * mels);
  for (let f = 0; f < frames; f++) {
    const start = f * hop - half;
    if (start >= 0 && start + nFft <= x.length) for (let i = 0; i < nFft; i++) { re[i] = x[start + i] * window[i]; im[i] = 0; }
    else for (let i = 0; i < nFft; i++) { re[i] = at(start + i) * window[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b <= half; b++) mag[b] = Math.sqrt(re[b] * re[b] + im[b] * im[b]) * scale;
    const row = f * mels;
    for (let m = 0; m < mels; m++) {
      const { first, weights } = filters[m];
      let sum = 0;
      for (let k = 0; k < weights.length; k++) sum += mag[first + k] * weights[k];
      data[row + m] = Math.log1p(1000 * sum);
    }
  }
  return { data, frames };
}

/**
 * Window start frames for a piece of `frames` frames (split_piece with avoid_short_end: the last
 * window ends at the end of the piece). One difference: a piece just shorter than a window
 * (1489–1500 frames) gets two windows, where the reference moves its only window and loses the
 * first 12 frames.
 */
export function chunkStarts(frames) {
  const { chunk, border } = NEURAL;
  const starts = [];
  for (let s = -border; s < frames - border; s += chunk - 2 * border) starts.push(s);
  if (frames > chunk - 2 * border) {
    if (starts.length === 1) starts.push(starts[0]);
    starts[starts.length - 1] = frames - (chunk - border);
  }
  return starts.length ? starts : [-border];
}

/** One model input window (1500 × 128), zero-padded outside the piece like the reference. */
export function chunkAt(mel, start) {
  const { chunk, mels } = NEURAL;
  const out = new Float32Array(chunk * mels);
  const from = Math.max(0, start), to = Math.min(mel.frames, start + chunk);
  if (to > from) out.set(mel.data.subarray(from * mels, to * mels), (from - start) * mels);
  return out;
}

/**
 * Puts the windows' predictions back together ("keep_first": where windows overlap, the earlier
 * one wins). Each window's first and last 6 frames are discarded.
 * @param {{start: number, beat: Float32Array, downbeat: Float32Array}[]} windows
 */
export function aggregate(windows, frames) {
  const { chunk, border } = NEURAL;
  const beat = new Float32Array(frames).fill(-1000), downbeat = new Float32Array(frames).fill(-1000);
  for (let w = windows.length - 1; w >= 0; w--) {
    const { start, beat: b, downbeat: d } = windows[w];
    for (let f = Math.max(0, start + border); f < Math.min(frames, start + chunk - border); f++) {
      beat[f] = b[f - start];
      downbeat[f] = d[f - start];
    }
  }
  return { beat, downbeat };
}

/** Frames that are the highest within ±3 frames and above logit 0, adjacent ones merged. */
export function peakFrames(logits) {
  const peaks = [];
  for (let i = 0; i < logits.length; i++) {
    const v = logits[i];
    if (!(v > 0)) continue;
    let max = -Infinity;
    for (let k = Math.max(0, i - 3); k <= Math.min(logits.length - 1, i + 3); k++) max = Math.max(max, logits[k]);
    if (v === max) peaks.push(i);
  }
  // deduplicate_peaks(width=1): runs of frames ≤ 1 apart become their running mean
  const out = [];
  let p = null, c = 0;
  for (const q of peaks) {
    if (p !== null && q - p <= 1) { c++; p += (q - p) / c; } else { if (p !== null) out.push(p); p = q; c = 1; }
  }
  if (p !== null) out.push(p);
  return out;
}

/** Beat and downbeat times (seconds) from the aggregated logits. */
export function beatsFromLogits({ beat, downbeat }) {
  const { fps } = NEURAL;
  const beats = peakFrames(beat).map((f) => f / fps);
  const snapped = peakFrames(downbeat).map((f) => {
    const d = f / fps;
    let best = 0;
    for (let i = 1; i < beats.length; i++) if (Math.abs(beats[i] - d) < Math.abs(beats[best] - d)) best = i;
    return beats.length ? beats[best] : d;
  });
  const downbeats = [...new Set(snapped)].sort((a, b) => a - b);
  return { beats, downbeats };
}

const median = (values) => {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * Turns the network's beats into stylr's beat analysis (the same shape analyzeBeats returns),
 * or null if they don't look like a steady beat (speech, ambient sound): then the regular
 * tracker's result stays.
 * - Beats it dropped in quiet, drumless bars are filled in; doubled beats are removed.
 * - Each beat is moved onto the exact start of its drum hit (the network works in 20ms frames).
 * - The bar's "1" comes from the network's downbeats, which is what it is best at.
 * @param {{beats: number[], downbeats: number[]}} found
 * @param {{samples: Float32Array, sampleRate: number, duration: number}} audio  ~11 kHz mono (prepareSamples)
 */
export function neuralAnalysis(found, { samples, sampleRate, duration }) {
  let beats = found.beats.filter((t) => t >= 0 && t <= duration);
  if (beats.length < 8) return null;
  const typical = beatLength(beats);
  const bpm = 60 / typical;
  if (!(bpm >= 50 && bpm <= 220)) return null;
  if (beats.at(-1) - beats[0] < Math.min(duration * 0.5, 20)) return null; // only a fragment has a beat
  // Remove beats far too close to the previous one (a flam or an off-beat accent).
  const cleaned = [beats[0]];
  for (const t of beats.slice(1)) if (t - cleaned.at(-1) >= typical * 0.55) cleaned.push(t);
  const filled = fillGaps(cleaned, typical);
  beats = refineBeats(samples, sampleRate, filled).map((t) => Math.min(Math.max(t, 0), duration));
  // The "1": whichever beat position (mod 4) the network's downbeats agree on most.
  const votes = [0, 0, 0, 0];
  let j = 0;
  for (const d of found.downbeats) {
    while (j + 1 < filled.length && Math.abs(filled[j + 1] - d) < Math.abs(filled[j] - d)) j++;
    if (Math.abs(filled[j] - d) < 0.07) votes[j % 4]++;
  }
  const phase = votes.indexOf(Math.max(...votes));
  return {
    bpm,
    beatTimes: beats,
    downbeatPhase: votes[phase] > 0 ? phase : 0,
    beatStrengths: beatEnergy(samples, sampleRate, beats),
    duration,
    isGrid: false,
    neural: true,
  };
}

/**
 * The beat length, finer than the network's 20ms frames: the median gap says roughly how long a
 * beat is; then every gap of whole beats (a missed beat counts as two) gives the average.
 */
function beatLength(beats) {
  const gaps = beats.slice(1).map((t, i) => t - beats[i]);
  const rough = median(gaps);
  let time = 0, count = 0;
  for (const gap of gaps) {
    const n = Math.round(gap / rough);
    if (n >= 1 && n <= 8 && Math.abs(gap / n - rough) < rough * 0.12) { time += gap; count += n; }
  }
  return count ? time / count : rough;
}

/** Fills gaps (the network can stay silent through a drumless bar) at the typical beat length. */
function fillGaps(beats, typical) {
  const filled = [beats[0]];
  for (let i = 1; i < beats.length; i++) {
    const gap = beats[i] - filled.at(-1);
    const n = Math.round(gap / typical);
    if (n >= 2 && gap > typical * 1.5) for (let k = 1; k < n; k++) filled.push(filled.at(-1) + gap / n);
    filled.push(beats[i]);
  }
  return filled;
}

/** Loudness of each beat (RMS from it to the next), scaled so the loudest is 1. */
export function beatEnergy(samples, sampleRate, beatTimes) {
  const values = beatTimes.map((t, i) => {
    const next = i + 1 < beatTimes.length ? beatTimes[i + 1] : t + (i > 0 ? t - beatTimes[i - 1] : 0.5);
    const lo = Math.max(0, Math.floor(t * sampleRate)), hi = Math.min(samples.length, Math.ceil(next * sampleRate));
    if (hi <= lo) return 0;
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += samples[k] * samples[k];
    return Math.sqrt(sum / (hi - lo));
  });
  const peak = Math.max(0, ...values);
  return peak > 0 ? values.map((v) => v / peak) : values;
}
