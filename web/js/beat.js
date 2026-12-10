// On-device beat tracking.
// 1. Spectral-flux onset envelope (how much new sound starts in each ~23ms frame)
// 2. Tempo from the autocorrelation of that envelope, biased towards ~120 BPM
// 3. Beat positions by dynamic programming (Ellis 2007): strong AND evenly spaced onsets
// 4. Downbeat phase from low-frequency (kick drum) onsets + per-beat loudness

export const ANALYSIS_RATE = 11025;

/** Small radix-2 FFT, in place. */
export function createFFT(size) {
  if (size < 2 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
  const levels = Math.log2(size);
  const rev = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let x = i, r = 0;
    for (let l = 0; l < levels; l++) { r = (r << 1) | (x & 1); x >>= 1; }
    rev[i] = r;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = Math.sin((2 * Math.PI * i) / size);
  }
  return function transform(re, im) {
    for (let i = 0; i < size; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const half = len >> 1, step = size / len;
      for (let start = 0; start < size; start += len) {
        for (let j = 0; j < half; j++) {
          const wr = cos[j * step], wi = -sin[j * step];
          const a = start + j, b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
}

/** Downmixes an AudioBuffer to mono and decimates it to roughly 11 kHz. */
export function prepareSamples(audioBuffer, maxSeconds = 300) {
  const rate = audioBuffer.sampleRate;
  const factor = Math.max(1, Math.round(rate / ANALYSIS_RATE));
  const length = Math.min(audioBuffer.length, Math.floor(maxSeconds * rate));
  const outLength = Math.floor(length / factor);
  const out = new Float32Array(outLength);
  const channels = [];
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) channels.push(audioBuffer.getChannelData(c));
  const scale = 1 / (factor * channels.length);
  for (let i = 0; i < outLength; i++) {
    let sum = 0;
    const base = i * factor;
    for (const data of channels) for (let k = 0; k < factor; k++) sum += data[base + k];
    out[i] = sum * scale;
  }
  return { samples: out, sampleRate: rate / factor };
}

export function gridAnalysis(bpm, duration) {
  const interval = 60 / Math.max(bpm, 1);
  const beatTimes = [];
  for (let i = 0; i * interval <= duration + 1e-9; i++) beatTimes.push(i * interval);
  return { bpm, beatTimes, downbeatPhase: 0, beatStrengths: beatTimes.map(() => 1), duration, isGrid: true };
}

export function downbeatTimes(analysis) {
  const { beatTimes, downbeatPhase } = analysis;
  if (!beatTimes.length) return [];
  const out = [];
  for (let i = Math.min(Math.max(0, downbeatPhase), beatTimes.length - 1); i < beatTimes.length; i += 4) out.push(beatTimes[i]);
  return out;
}

/**
 * Where the edit should start in the song: a downbeat that gives a short build-up, then the drop
 * (the biggest jump in energy) about 2.5–5 seconds in, so the edit hits while people are still
 * deciding whether to scroll, and stays energetic after. Songs without a clear drop fall back
 * to the most energetic stretch.
 */
export function bestStart(analysis, length) {
  const { beatTimes, beatStrengths = [], downbeatPhase, duration } = analysis;
  const downs = downbeatTimes(analysis);
  const strength = (j) => beatStrengths[j] ?? 1;
  const values = beatTimes.map((_, j) => strength(j));
  const lo = Math.min(...values), range = Math.max(...values) - lo;
  const norm = (v) => (range > 0.05 ? (v - lo) / range : 0);
  const mean = (from, to) => {
    let sum = 0, n = 0;
    for (let j = Math.max(0, from); j < Math.min(beatTimes.length, to); j++) { sum += strength(j); n++; }
    return n ? sum / n : 0;
  };
  const ideal = Math.min(5, Math.max(2.5, length * 0.25));
  let best = { start: downs[0] ?? 0, score: -Infinity };
  for (let i = Math.max(0, downbeatPhase); i < beatTimes.length; i += 4) {
    const start = beatTimes[i];
    if (start + length > duration + 0.01) break;
    let end = i;
    while (end < beatTimes.length && beatTimes[end] < start + length) end++;
    let score = norm(mean(i, end));
    if (range > 0.05) {
      // A drop inside the opening part of the edit, best near `ideal` seconds in.
      let bonus = 0;
      for (let d = i + 4; d < end; d += 4) {
        const at = beatTimes[d] - start;
        if (at < 2 || at > length * 0.45) continue;
        const jump = norm(mean(d, d + 4)) - norm(mean(d - 4, d));
        const closeness = Math.max(0, 1 - Math.abs(at - ideal) / ideal);
        if (jump > 0.15) bonus = Math.max(bonus, 1.2 * jump * closeness);
      }
      score += bonus;
    }
    if (score > best.score + 1e-9) best = { start, score };
  }
  return best.start;
}

export function analyzeBeats(samples, sampleRate, options = {}) {
  const o = { frameSize: 512, hopSize: 256, minBPM: 60, maxBPM: 200, preferredBPM: 120, fastBPM: 180, tightness: 100, refine: true, ...options };
  const duration = samples.length / sampleRate;
  const fps = sampleRate / o.hopSize;
  const features = computeFeatures(samples, sampleRate, o);
  const period = features.onset.length > fps * 2 ? estimatePeriod(features.onset, fps, o, features.lowOnset) : null;
  if (!period) return gridAnalysis(o.preferredBPM, duration);
  const frames = trackBeats(features.onset, period, o.tightness);
  if (frames.length < 2) return gridAnalysis(o.preferredBPM, duration);
  return {
    bpm: (60 * fps) / period,
    beatTimes: (() => {
      const coarse = frames.map((f) => (f * o.hopSize + o.frameSize / 2) / sampleRate);
      return o.refine ? refineBeats(samples, sampleRate, coarse) : coarse;
    })(),
    downbeatPhase: downbeatPhase(frames, features.lowOnset),
    beatStrengths: beatStrengths(frames, features.rms, period),
    duration,
    isGrid: false,
  };
}

function computeFeatures(samples, sampleRate, o) {
  const n = o.frameSize;
  if (samples.length < n) return { onset: [], lowOnset: [], rms: [] };
  const frameCount = 1 + Math.floor((samples.length - n) / o.hopSize);
  const bins = n / 2;
  const lowLimit = Math.max(2, Math.min(bins, Math.floor((250 * n) / sampleRate)));
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const fft = createFFT(n);
  const re = new Float64Array(n), im = new Float64Array(n);
  const prev = new Float64Array(bins);
  const flux = new Float64Array(frameCount), lowFlux = new Float64Array(frameCount), rms = new Float64Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const offset = f * o.hopSize;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      const s = samples[offset + i];
      energy += s * s;
      re[i] = s * window[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(energy / n);
    fft(re, im);
    let total = 0, low = 0;
    for (let k = 1; k < bins; k++) {
      const mag = Math.log1p(10 * Math.sqrt(re[k] * re[k] + im[k] * im[k]));
      const rise = mag - prev[k];
      if (rise > 0) {
        total += rise;
        if (k < lowLimit) low += rise;
      }
      prev[k] = mag;
    }
    if (f > 0) { flux[f] = total; lowFlux[f] = low; }
  }
  return { onset: normalize(detrend(flux)), lowOnset: normalize(detrend(lowFlux)), rms };
}

function detrend(x, radius = 8) {
  const prefix = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) prefix[i + 1] = prefix[i] + x[i];
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const lo = Math.max(0, i - radius), hi = Math.min(x.length, i + radius + 1);
    out[i] = Math.max(0, x[i] - (prefix[hi] - prefix[lo]) / (hi - lo));
  }
  return out;
}

function normalize(x) {
  if (!x.length) return x;
  let mean = 0;
  for (const v of x) mean += v;
  mean /= x.length;
  let variance = 0;
  for (const v of x) variance += (v - mean) * (v - mean);
  const sd = Math.sqrt(variance / x.length);
  const out = new Float64Array(x.length);
  if (sd > 1e-9) for (let i = 0; i < x.length; i++) out[i] = x[i] / sd;
  return out;
}

/** Beat period in frames (fractional). */
function estimatePeriod(onset, fps, o, lowOnset = null) {
  const minLag = Math.max(2, Math.floor((60 * fps) / o.maxBPM));
  const maxLag = Math.min(onset.length - 2, Math.ceil((60 * fps) / o.minBPM));
  if (maxLag <= minLag + 2) return null;
  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let t = 0; t < onset.length - lag; t++) sum += onset[t] * onset[t + lag];
    const ac = sum / (onset.length - lag);
    const octaves = Math.log2((60 * fps) / lag / o.preferredBPM);
    scores[lag] = ac * Math.exp(-0.5 * octaves * octaves);
  }
  let bestLag = minLag;
  for (let lag = minLag; lag <= maxLag; lag++) if (scores[lag] > scores[bestLag]) bestLag = lag;
  if (scores[bestLag] <= 0) return null;
  // Snares and claps repeat every 2 beats, which can make half the real tempo win. Twice the
  // tempo is the beat when it's well supported overall AND the kick drum hits at that rate too
  // (hi-hats between the beats alone don't count).
  const half = Math.round(bestLag / 2);
  if (lowOnset && half >= minLag && (60 * fps) / half <= o.fastBPM) {
    let peak = half;
    for (let lag = half - 1; lag <= half + 1; lag++) if (lag >= minLag && scores[lag] > scores[peak]) peak = lag;
    const low = (lag) => {
      let sum = 0;
      for (let t = 0; t < lowOnset.length - lag; t++) sum += lowOnset[t] * lowOnset[t + lag];
      return sum / Math.max(1, lowOnset.length - lag);
    };
    if (scores[peak] >= scores[bestLag] * 0.5 && low(peak) >= low(bestLag) * 0.5) bestLag = peak;
  }
  const a = scores[bestLag - 1], b = scores[bestLag], c = scores[bestLag + 1];
  const d = a - 2 * b + c;
  const shift = Math.abs(d) > 1e-12 ? (0.5 * (a - c)) / d : 0;
  return bestLag + Math.max(-0.5, Math.min(0.5, shift));
}

function trackBeats(onset, period, tightness) {
  const count = onset.length;
  if (!count) return [];
  const minGap = Math.max(1, Math.round(period / 2));
  const maxGap = Math.max(minGap + 1, Math.round(period * 2));
  const penalty = new Float64Array(maxGap + 1);
  penalty[0] = Infinity;
  for (let g = 1; g <= maxGap; g++) {
    const r = Math.log(g / period);
    penalty[g] = tightness * r * r;
  }
  const score = new Float64Array(count);
  const back = new Int32Array(count).fill(-1);
  for (let t = 0; t < count; t++) {
    let best = -Infinity, bestIndex = -1;
    for (let p = Math.max(0, t - maxGap); p <= t - minGap; p++) {
      const candidate = score[p] - penalty[t - p];
      if (candidate > best) { best = candidate; bestIndex = p; }
    }
    score[t] = onset[t] + (bestIndex >= 0 ? best : 0);
    back[t] = bestIndex;
  }
  const tailStart = Math.max(0, count - Math.round(period) - 1);
  let end = tailStart;
  for (let t = tailStart; t < count; t++) if (score[t] > score[end]) end = t;
  const beats = [];
  for (let t = end; t >= 0; t = back[t]) beats.push(t);
  return beats.reverse();
}

function downbeatPhase(frames, lowOnset) {
  if (frames.length < 8) return 0;
  const sums = [0, 0, 0, 0];
  frames.forEach((f, i) => {
    let v = 0;
    for (let d = -2; d <= 2; d++) {
      const k = f + d;
      if (k >= 0 && k < lowOnset.length) v = Math.max(v, lowOnset[k]);
    }
    sums[i % 4] += v;
  });
  return sums.indexOf(Math.max(...sums));
}

function beatStrengths(frames, rms, period) {
  const values = frames.map((f, i) => {
    const next = i + 1 < frames.length ? frames[i + 1] : f + Math.round(period);
    const lo = Math.min(Math.max(0, f), rms.length);
    const hi = Math.min(Math.max(lo + 1, next), rms.length);
    if (hi <= lo) return 0;
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += rms[k];
    return sum / (hi - lo);
  });
  const peak = Math.max(0, ...values);
  return peak > 0 ? values.map((v) => v / peak) : values;
}

/** Tap along to a song to estimate its BPM. */
export function createTapTempo() {
  let taps = [];
  return function tap(now = performance.now()) {
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
    taps.push(now);
    taps = taps.slice(-8);
    if (taps.length < 3) return null;
    const avg = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    return Math.min(200, Math.max(60, Math.round(60000 / avg)));
  };
}

/**
 * Fixes a misread beat: 'double' (twice as fast), 'half' (half as fast), 'shift' (move every beat
 * half a beat later, when it locked onto the off-beat) or 'bar' (move the "1" of the bar along).
 */
export function retime(analysis, fix) {
  const { beatTimes: t, beatStrengths: s = [], downbeatPhase: phase = 0 } = analysis;
  if (t.length < 2) return analysis;
  const str = (i) => s[i] ?? 1;
  if (fix === 'double') {
    const beatTimes = [], beatStrengths = [];
    t.forEach((time, i) => {
      beatTimes.push(time);
      beatStrengths.push(str(i));
      if (i < t.length - 1) { beatTimes.push((time + t[i + 1]) / 2); beatStrengths.push((str(i) + str(i + 1)) / 2); }
    });
    return { ...analysis, bpm: analysis.bpm * 2, beatTimes, beatStrengths, downbeatPhase: (phase * 2) % 4 };
  }
  if (fix === 'half') {
    if (t.length < 4) return analysis;
    const keep = phase % 2; // keep the beats the downbeats sit on
    const idx = t.map((_, i) => i).filter((i) => i % 2 === keep);
    return { ...analysis, bpm: analysis.bpm / 2, beatTimes: idx.map((i) => t[i]), beatStrengths: idx.map(str), downbeatPhase: Math.floor((phase - keep) / 2) % 4 };
  }
  if (fix === 'shift') {
    const beatTimes = t.slice(0, -1).map((time, i) => (time + t[i + 1]) / 2);
    const beatStrengths = beatTimes.map((_, i) => (str(i) + str(i + 1)) / 2);
    return { ...analysis, beatTimes, beatStrengths };
  }
  if (fix === 'bar') return { ...analysis, downbeatPhase: (phase + 1) % 4 };
  return analysis;
}

/**
 * Moves each beat onto the exact start of its drum hit. The tracker works in ~23ms frames, so its
 * beats can sit up to a frame off; here the attack is found in 2ms steps near each beat. Beats
 * without a clear attack (pads, vocals) move by the typical correction of the others, so the
 * grid stays even.
 */
export function refineBeats(samples, sampleRate, beatTimes, { search = 0.035, prior = 0.02, minRise = 1.2 } = {}) {
  if (beatTimes.length < 2) return beatTimes.slice();
  const block = Math.max(1, Math.round(sampleRate * 0.002));
  const count = Math.floor(samples.length / block);
  // Log energy of the sample-to-sample difference (emphasises attacks over sustained bass).
  const energy = new Float32Array(count);
  for (let b = 0; b < count; b++) {
    let sum = 0;
    const start = b * block;
    for (let i = start; i < start + block; i++) {
      const d = samples[i] - (i > 0 ? samples[i - 1] : 0);
      sum += d * d;
    }
    energy[b] = Math.log(1e-10 + sum / block);
  }
  // Rise against the previous 8ms: large where a hit starts.
  const rise = (b) => {
    let before = -Infinity;
    for (let k = 1; k <= 4; k++) if (b - k >= 0) before = Math.max(before, energy[b - k]);
    return b >= 1 ? energy[b] - before : 0;
  };
  const step = block / sampleRate;
  const moved = [];
  const shifts = [];
  for (let i = 0; i < beatTimes.length; i++) {
    const t = beatTimes[i];
    const gap = Math.min(i > 0 ? t - beatTimes[i - 1] : Infinity, i < beatTimes.length - 1 ? beatTimes[i + 1] - t : Infinity);
    const reach = Math.min(search, gap * 0.25);
    let best = null;
    for (let b = Math.max(1, Math.floor((t - reach) / step)); b <= Math.min(count - 1, Math.ceil((t + reach) / step)); b++) {
      const r = rise(b);
      if (r < minRise) continue;
      const dt = b * step - t;
      const score = r * Math.exp(-0.5 * (dt / prior) ** 2);
      if (!best || score > best.score) best = { score, time: b * step };
    }
    moved.push(best ? best.time : null);
    if (best) shifts.push(best.time - t);
  }
  shifts.sort((a, b) => a - b);
  const typical = shifts.length ? shifts[shifts.length >> 1] : 0;
  const out = beatTimes.map((t, i) => moved[i] ?? Math.max(0, t + typical));
  for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) out[i] = out[i - 1] + step; // keep order
  return out;
}
