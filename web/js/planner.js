// Turns clips + beats into a beat-synced edit. Pure and deterministic: the same seed always
// produces the same edit, so "Remix" just picks a new seed.
import { bestStart, downbeatTimes } from './beat.js';

export const PACES = {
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
 * @param {{clips: {id: string, duration: number}[], analysis: object, targetLength: number,
 *          beatsPerCut: number, seed: number, musicStart?: number, ordered?: boolean}} input
 */
export function makePlan({ clips, analysis, targetLength, beatsPerCut, seed, musicStart, ordered = false, minimumShot = 0.35, maxStretch = 2 }) {
  const usable = clips.filter((c) => c.duration > 0.1);
  if (!usable.length) throw new Error('Add at least one video first.');

  // 1. Which part of the song.
  const start = musicStart ?? bestStart(analysis, targetLength);
  const available = analysis.duration > 0 ? analysis.duration - start : targetLength;
  const length = Math.max(1, Math.min(targetLength, available));
  const inWindow = (t) => t >= start - 0.001 && t <= start + length + 0.001;

  const beats = analysis.beatTimes.filter(inWindow).map((t) => Math.max(0, t - start));
  if (!beats.length || beats[0] > 0.05) beats.unshift(0);
  const downs = downbeatTimes(analysis).filter(inWindow).map((t) => Math.max(0, t - start));

  // 2. End exactly on a beat so the video loops cleanly.
  const lastBeat = [...beats].reverse().find((t) => t <= length + 1e-6) ?? length;
  const duration = lastBeat >= length - 1.5 && lastBeat > 1 ? lastBeat : length;

  // 3. Cut points. The opening shot is held longer so the quote can land.
  const openingHold = Math.max(beatsPerCut, Math.min(beatsPerCut * 2, 4));
  const cuts = [0];
  for (let i = openingHold; i < beats.length; ) {
    const t = beats[i];
    if (t >= duration - minimumShot) break;
    if (t - cuts[cuts.length - 1] >= minimumShot) {
      cuts.push(t);
      i += beatsPerCut;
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
      if (queue[i].id !== lastId && queue[i].duration * maxStretch >= shotLength) pick = i;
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
    const room = Math.max(0.1, clip.duration - 0.05);
    let sourceStart, sourceDuration;
    if (room >= timelineDuration) {
      let s = cursors.has(clip.id) ? cursors.get(clip.id) : between(0, (room - timelineDuration) * 0.5);
      if (s + timelineDuration > room) s = between(0, room - timelineDuration);
      sourceStart = s;
      sourceDuration = timelineDuration;
      cursors.set(clip.id, s + timelineDuration);
    } else {
      sourceStart = 0; // clip shorter than the shot: play it in slow motion
      sourceDuration = room;
    }
    segments.push({ clipId: clip.id, sourceStart, sourceDuration, timelineStart, timelineDuration });
  }

  // 5. Two-part quotes reveal their punchline on the first downbeat after ~35% of the edit.
  const threshold = Math.max(2, duration * 0.35);
  const revealTime = downs.find((t) => t >= threshold && t < duration - 1) ?? null;

  return {
    segments,
    duration,
    musicStart: start,
    beatTimes: beats.filter((t) => t <= duration + 1e-6),
    downbeatTimes: downs.filter((t) => t < duration),
    revealTime,
  };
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
