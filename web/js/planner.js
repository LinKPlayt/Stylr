// Turns clips + beats into a beat-synced edit. Pure and deterministic: the same seed always
// produces the same edit, so "Remix" just picks a new seed.
import { bestStart, downbeatTimes } from './beat.js';

export const PACES = {
  auto: { label: 'Auto', beatsPerCut: 'auto' }, // follows the song's energy
  chill: { label: 'Chill', beatsPerCut: 4 },
  steady: { label: 'Steady', beatsPerCut: 2 },
  hype: { label: 'Hype', beatsPerCut: 1 },
};

/** mulberry32 — tiny seeded PRNG returning floats in [0, 1). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * @param {{clips: {id: string, duration: number, photo?: boolean, start?: number, end?: number}[], analysis: object, targetLength: number,
 *          beatsPerCut: number, seed: number, musicStart?: number, ordered?: boolean}} input
 */
export function makePlan({ clips, analysis, targetLength, beatsPerCut, seed, musicStart, ordered = false, minimumShot = 0.35, maxStretch = 2 }) {
  // A trimmed clip only offers the part you kept (start..end).
  const span = (c) => Math.max(0, Math.min(c.duration, c.end ?? c.duration) - Math.max(0, c.start ?? 0));
  const usable = clips.filter((c) => span(c) > 0.1);
  if (!usable.length) throw new Error('Add at least one video first.');

  // 1. Which part of the song.
  const start = musicStart ?? bestStart(analysis, targetLength);
  const available = analysis.duration > 0 ? analysis.duration - start : targetLength;
  const length = Math.max(1, Math.min(targetLength, available));
  const inWindow = (t) => t >= start - 0.001 && t <= start + length + 0.001;

  const strengths = [];
  const beats = [];
  analysis.beatTimes.forEach((t, i) => {
    if (!inWindow(t)) return;
    beats.push(Math.max(0, t - start));
    strengths.push(analysis.beatStrengths?.[i] ?? 1);
  });
  if (!beats.length || beats[0] > 0.05) { beats.unshift(0); strengths.unshift(strengths[0] ?? 1); }
  const downs = downbeatTimes(analysis).filter(inWindow).map((t) => Math.max(0, t - start));

  // 2. End exactly on a beat so the video loops cleanly.
  const lastBeat = [...beats].reverse().find((t) => t <= length + 1e-6) ?? length;
  const duration = lastBeat >= length - 1.5 && lastBeat > 1 ? lastBeat : length;

  // 3. Cut points. The opening shot is held longer so the quote can land.
  const stepAt = beatsPerCut === 'auto' ? energySteps(strengths) : () => beatsPerCut;
  const openingHold = beatsPerCut === 'auto' ? 4 : Math.max(beatsPerCut, Math.min(beatsPerCut * 2, 4));
  const cuts = [0];
  for (let i = openingHold; i < beats.length; ) {
    const t = beats[i];
    if (t >= duration - minimumShot) break;
    if (t - cuts[cuts.length - 1] >= minimumShot) {
      cuts.push(t);
      i += stepAt(i);
    } else {
      i += 1;
    }
  }
  const bounds = [...cuts, duration];

  // 4. Fill each shot with footage, never repeating a clip back to back.
  const random = seededRandom(seed);
  const between = (lo, hi) => lo + random() * Math.max(0, hi - lo);
  let queue = [];
  let lastId = null;
  const cursors = new Map();

  let orderIndex = 0;
  const nextClip = (shotLength) => {
    if (ordered) return usable[orderIndex++ % usable.length]; // "as added" order
    if (!queue.length || (usable.length > 1 && queue.every((c) => c.id === lastId))) {
      queue = [...shuffled(usable, random), ...queue];
    }
    let pick = -1;
    for (let i = queue.length - 1; i >= 0 && pick < 0; i--) {
      if (queue[i].id !== lastId && span(queue[i]) * maxStretch >= shotLength) pick = i;
    }
    for (let i = queue.length - 1; i >= 0 && pick < 0; i--) if (queue[i].id !== lastId) pick = i;
    if (pick < 0) pick = queue.length - 1;
    return queue.splice(pick, 1)[0];
  };

  const segments = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const timelineStart = bounds[i];
    const timelineDuration = bounds[i + 1] - timelineStart;
    const clip = nextClip(timelineDuration);
    lastId = clip.id;
    // A clip you trimmed uses exactly the part you kept. Otherwise skip the first and last
    // moments of a video (pressing record, reaching for the phone) when there's enough without.
    const manual = clip.start != null || clip.end != null;
    const keepFrom = Math.max(0, clip.start ?? 0);
    const keepTo = Math.min(clip.duration, clip.end ?? clip.duration);
    const auto = !manual && !clip.photo && clip.duration > 2.5;
    let lo = auto ? Math.min(0.8, clip.duration * 0.1) : keepFrom;
    let hi = Math.max(lo + 0.1, keepTo - 0.05 - (auto ? Math.min(0.6, clip.duration * 0.08) : 0));
    if (hi - lo < timelineDuration) { lo = keepFrom; hi = Math.max(lo + 0.1, keepTo - (manual ? 0 : 0.05)); }
    const room = hi - lo;
    let sourceStart, sourceDuration;
    if (room >= timelineDuration) {
      let s = cursors.has(clip.id) ? cursors.get(clip.id) : lo + between(0, (room - timelineDuration) * 0.5);
      if (s < lo || s + timelineDuration > hi) s = lo + between(0, room - timelineDuration);
      sourceStart = s;
      sourceDuration = timelineDuration;
      cursors.set(clip.id, s + timelineDuration);
    } else {
      sourceStart = lo; // clip shorter than the shot: play it in slow motion
      sourceDuration = room;
    }
    segments.push({ clipId: clip.id, sourceStart, sourceDuration, timelineStart, timelineDuration });
  }

  // 5. Two-part quotes reveal their punchline on the beat drop: the downbeat where the song
  // gets loudest compared with the bar before it. Flat songs (or no song) fall back to the
  // first downbeat after ~35% of the edit.
  const revealTime = dropTime(beats, strengths, downs, duration);

  return {
    segments,
    duration,
    musicStart: start,
    beatTimes: beats.filter((t) => t <= duration + 1e-6),
    downbeatTimes: downs.filter((t) => t < duration),
    revealTime,
  };
}

/** Beats per cut for each beat: 1 in the loudest parts, 2 in the middle, 4 when it's quiet. */
export function energySteps(strengths) {
  const min = Math.min(...strengths), max = Math.max(...strengths);
  if (!(max - min > 0.05)) return () => 2; // flat energy: steady
  const level = (s) => (s - min) / (max - min); // 0 = quietest part, 1 = loudest
  // Smooth over a bar so one loud hit doesn't flip the pace.
  const bar = (i) => {
    let sum = 0, n = 0;
    for (let k = Math.max(0, i - 1); k < Math.min(strengths.length, i + 3); k++) { sum += strengths[k]; n++; }
    return n ? sum / n : 0;
  };
  return (i) => {
    const l = level(bar(i));
    return l >= 0.66 ? 1 : l >= 0.33 ? 2 : 4;
  };
}

export function dropTime(beats, strengths, downs, duration) {
  const earliest = Math.max(2, duration * 0.25);
  const latest = duration - 1.5;
  const mean = (from, to) => {
    let sum = 0, n = 0;
    for (let i = Math.max(0, from); i < Math.min(strengths.length, to); i++) { sum += strengths[i]; n++; }
    return n ? sum / n : 0;
  };
  const range = Math.max(...strengths) - Math.min(...strengths);
  let best = null;
  for (const d of downs) {
    if (d < earliest || d > latest) continue;
    const i = beats.findIndex((t) => Math.abs(t - d) < 1e-6);
    if (i < 4) continue;
    const jump = mean(i, i + 4) - mean(i - 4, i);
    if (!best || jump > best.jump + 1e-9) best = { time: d, jump };
  }
  if (best && range > 0.05 && best.jump > range * 0.15) return best.time;
  const threshold = Math.max(2, duration * 0.35);
  return downs.find((t) => t >= threshold && t < duration - 1) ?? null;
}

/** Index of the segment playing at time t. */
export function segmentIndexAt(plan, t) {
  const segs = plan.segments;
  let lo = 0, hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].timelineStart <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
