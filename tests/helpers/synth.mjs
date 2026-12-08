// Test helper (not a test file).
// A drum-machine style song with exact beat times, for measuring beat accuracy.
export const RATE = 11025;
export function song({ bpm = 123, duration = 30, first = 0.317, seed = 1, swingNoise = 0 } = {}) {
  let a = seed >>> 0; const rnd = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const s = new Float32Array(Math.floor(RATE * duration));
  const beats = [];
  const iv = 60 / bpm;
  for (let k = 0, t = first; t < duration - 0.2; k++, t = first + k * iv) {
    beats.push(t);
    const st = Math.floor(t * RATE);
    // kick: pitch-dropping sine with a click
    for (let i = 0; i < 0.25 * RATE && st + i < s.length; i++) {
      const tt = i / RATE; const f = 50 + 120 * Math.exp(-tt * 30);
      s[st + i] += 0.9 * Math.sin(2 * Math.PI * f * tt) * Math.exp(-tt * 9) + (i < 30 ? (rnd() - 0.5) * 0.5 : 0);
    }
    // snare on 2 and 4
    if (k % 2 === 1) for (let i = 0; i < 0.15 * RATE && st + i < s.length; i++) s[st + i] += (rnd() - 0.5) * 0.6 * Math.exp(-i / RATE * 25);
    // offbeat hat
    const h = Math.floor((t + iv / 2) * RATE);
    for (let i = 0; i < 0.04 * RATE && h + i < s.length; i++) s[h + i] += (rnd() - 0.5) * 0.25 * Math.exp(-i / RATE * 80);
  }
  // pad + noise floor
  for (let i = 0; i < s.length; i++) s[i] += 0.15 * Math.sin(2 * Math.PI * 220 * i / RATE) * Math.sin(2 * Math.PI * 0.2 * i / RATE) + (rnd() - 0.5) * 0.02;
  return { samples: s, beats };
}
export function errors(found, truth) {
  const errs = [];
  for (const b of found) { let best = Infinity, sgn = 0; for (const t of truth) { const d = b - t; if (Math.abs(d) < Math.abs(best)) best = d; } if (Math.abs(best) < 0.1) errs.push(best); }
  errs.sort((x, y) => x - y);
  const abs = errs.map(Math.abs).sort((x, y) => x - y);
  return { n: errs.length, median: +(errs[errs.length >> 1] * 1000).toFixed(1), meanAbs: +(abs.reduce((p, c) => p + c, 0) / abs.length * 1000).toFixed(1), p90: +(abs[Math.floor(abs.length * 0.9)] * 1000).toFixed(1) };
}
