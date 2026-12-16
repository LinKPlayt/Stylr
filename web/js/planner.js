// Turns clips + beats into a beat-synced edit. Pure and deterministic: the same seed always
// produces the same edit, so "Remix" just picks a new seed.
import { bestStart, downbeatTimes } from './beat.js';
import { NEEDS_OTHER, chooseTransitions, transitionAt } from './transitions.js';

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
 * @param {{clips: {id: string, duration: number, photo?: boolean, start?: number, end?: number, moments?: object}[], analysis: object,
 *          targetLength: number, beatsPerCut: number|'auto', seed: number, musicStart?: number, ordered?: boolean,
 *          overrides?: Object<string, {clipId: string, sourceStart: number}>}} input
 *   overrides: shots you picked yourself, by shotKey(start time); used while that cut exists.
 */
export function makePlan({ clips, analysis, targetLength, beatsPerCut, seed, musicStart, ordered = false, minimumShot = 0.35, transitions = 'cuts', overrides = null }) {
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

  // 3. Cut points. The opening shot is held longer so the quote can land. Cuts stay on the bar:
  // every 2 beats means beats 1 and 3, every 4 means the "1", even when the pace changes.
  const stepAt = beatsPerCut === 'auto' ? energySteps(strengths) : () => beatsPerCut;
  const openingHold = beatsPerCut === 'auto' ? 4 : Math.max(beatsPerCut, Math.min(beatsPerCut * 2, 4));
  const barPos = barPositions(beats, downs);
  const onGrid = (i) => { const step = Math.min(4, stepAt(i)); return step <= 1 || barPos[i] % step === 0; };
  // The drop gets a cut of its own, exactly on it (the punchline appears there too).
  const revealTime = dropTime(beats, strengths, downs, duration);
  const cuts = [0];
  for (let i = openingHold; i < beats.length; ) {
    while (i < beats.length && !onGrid(i)) i++;
    if (i >= beats.length) break;
    const t = beats[i];
    if (t >= duration - minimumShot) break;
    if (t - cuts[cuts.length - 1] >= minimumShot) {
      cuts.push(t);
      i += stepAt(i);
    } else {
      i += 1;
    }
  }
  if (revealTime != null && revealTime >= minimumShot * 2 && revealTime <= duration - minimumShot) {
    const kept = cuts.filter((t) => t === 0 || Math.abs(t - revealTime) >= minimumShot);
    if (!kept.some((t) => Math.abs(t - revealTime) < 1e-6)) kept.push(revealTime);
    cuts.splice(0, cuts.length, ...kept.sort((a, b) => a - b));
  }
  const bounds = [...cuts, duration];

  // 4. Fill each shot with footage. Video always plays at its real speed (never slowed down or
  // frozen): a shot longer than the footage that's free for it is split on a beat. Each shot gets
  // the best part of its clip for that moment of the song (sharp, well exposed, and lively when
  // the music is loud), never footage already used, and never the same clip back to back.
  const random = seededRandom(seed);
  let queue = [];
  let lastId = null;
  const curves = momentCurves(usable);
  const used = new Map(); // clip id -> [[from, to], ...] footage already in the edit
  const level = energyAt(beats, strengths);
  const keepOf = (c) => {
    const manual = c.start != null || c.end != null;
    return { manual, from: Math.max(0, c.start ?? 0), to: Math.min(c.duration, c.end ?? c.duration) };
  };
  // Where a shot may take footage from: a clip you trimmed uses exactly the part you kept;
  // otherwise skip the first and last moments of a video (pressing record, reaching for the phone)
  // when there's enough without them.
  const rangeOf = (c, length) => {
    const { manual, from, to } = keepOf(c);
    const auto = !manual && !c.photo && c.duration > 2.5;
    let lo = auto ? Math.min(0.8, c.duration * 0.1) : from;
    let hi = Math.max(lo + 0.1, to - 0.05 - (auto ? Math.min(0.6, c.duration * 0.08) : 0));
    if (hi - lo < length) { lo = from; hi = Math.max(lo + 0.1, to - (manual ? 0 : 0.05)); }
    return { lo, hi };
  };
  const roomOf = (c) => { const { manual, from, to } = keepOf(c); return c.photo ? Infinity : to - from - (manual ? 0 : 0.05); };
  const fits = (c, length) => roomOf(c) >= length - 1e-6;

  const scoreWindows = (clip, length, shot) => {
    const { lo, hi } = rangeOf(clip, length);
    if (clip.photo || hi - lo < length) return [{ start: lo, length: Math.min(length, hi - lo), score: 0 }];
    const curve = curves.get(clip.id);
    const taken = used.get(clip.id) ?? [];
    const lastEnd = taken.length ? taken[taken.length - 1][1] : -1;
    const steps = Math.max(0, Math.min(200, Math.floor((hi - lo - length) / 0.1)));
    const out = [];
    for (let k = 0; k <= steps; k++) {
      const s = steps ? lo + ((hi - lo - length) * k) / steps : lo + (hi - lo - length) / 2;
      let overlap = 0;
      for (const [a, b] of taken) overlap += Math.max(0, Math.min(b, s + length) - Math.max(a, s));
      let score = -1.5 * (overlap / length);
      if (curve) {
        const q = curveMean(curve.quality, curve.step, s, s + length);
        const m = curveMean(curve.motion, curve.step, s, s + length);
        const first = curveMean(curve.quality, curve.step, s, s + Math.min(length, 0.3)); // open on a clean frame
        const target = 0.15 + 0.75 * shot.energy; // calmer footage in quiet parts, action when it's loud
        score += 0.5 * q + 0.15 * first + 0.25 * (1 - Math.abs(m - target)) + (shot.hook ? 0.2 * m + 0.1 * q : 0);
      }
      if (taken.length && s >= lastEnd - 1e-6) score += 0.04; // a clip's story moves forward
      out.push({ start: s, length, score });
    }
    return out;
  };
  // Seeded variety among the near-best (so Remix changes the edit without picking weak moments).
  const pickWindow = (windows) => {
    const top = Math.max(...windows.map((w) => w.score));
    const pool = windows.filter((w) => w.score >= top - 0.06);
    return pool[Math.floor(random() * pool.length)];
  };

  let orderIndex = 0;
  const nextClip = (shotLength) => {
    if (ordered) return usable[orderIndex++ % usable.length]; // "as added" order
    if (!queue.length || (usable.length > 1 && queue.every((c) => c.id === lastId))) {
      queue = [...shuffled(usable, random), ...queue];
    }
    let pick = -1;
    for (let i = queue.length - 1; i >= 0 && pick < 0; i--) if (queue[i].id !== lastId && fits(queue[i], shotLength)) pick = i;
    if (pick < 0 && usable.some((c) => c.id !== lastId && fits(c, shotLength))) {
      // Every clip in this round is too short: borrow one from the next round.
      const c = shuffled(usable.filter((x) => x.id !== lastId && fits(x, shotLength)), random)[0];
      queue.unshift(c);
      pick = 0;
    }
    for (let i = queue.length - 1; i >= 0 && pick < 0; i--) if (queue[i].id !== lastId) pick = i;
    if (pick < 0) pick = queue.length - 1;
    return queue.splice(pick, 1)[0];
  };
  // The best clip for a key moment (the opening hook, the drop): every clip's best window competes.
  const bestClip = (shotLength, shot) => {
    const options = usable.filter((c) => c.id !== lastId && fits(c, shotLength));
    if (!options.length || !curves.size) return null;
    const ranked = options.map((c) => ({ c, score: Math.max(...scoreWindows(c, shotLength, shot).map((w) => w.score)) }));
    const top = Math.max(...ranked.map((r) => r.score));
    const pool = ranked.filter((r) => r.score >= top - 0.05);
    const pick = pool[Math.floor(random() * pool.length)].c;
    queue = queue.filter((c) => c.id !== pick.id);
    return pick;
  };
  // A cut inside a shot that's too long for the footage: the latest beat (else half-beat) that
  // leaves the first part no longer than `maxLength`, keeping both parts watchable.
  const splitPoint = (a, b, maxLength) => {
    const latest = Math.min(a + maxLength, b - minimumShot) + 1e-6;
    const earliest = a + minimumShot - 1e-6;
    if (latest < earliest) return null;
    const halves = beats.slice(1).map((t, i) => (t + beats[i]) / 2);
    for (const grid of [beats, halves]) {
      const t = grid.filter((x) => x >= earliest && x <= latest).pop();
      if (t != null) return t;
    }
    return Math.max(a + minimumShot, Math.min(a + maxLength, (a + b) / 2));
  };

  const byId = new Map(usable.map((c) => [c.id, c]));
  const segments = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const timelineStart = bounds[i];
    let timelineDuration = bounds[i + 1] - timelineStart;
    const shot = { energy: level(timelineStart, timelineStart + timelineDuration), hook: i === 0 || (revealTime != null && Math.abs(timelineStart - revealTime) < 1e-6) };
    // Your pick for this shot, while its clip has enough footage for it (the song or pace changed).
    let chosen = pickFor(overrides, timelineStart)?.pick;
    if (chosen && !(byId.has(chosen.clipId) && fits(byId.get(chosen.clipId), timelineDuration))) chosen = null;
    let clip = chosen && byId.get(chosen.clipId);
    if (!clip) clip = (shot.hook && bestClip(timelineDuration, shot)) || nextClip(timelineDuration);
    if (!fits(clip, timelineDuration)) {
      // Not enough footage for the whole shot at real speed: cut sooner, on a beat.
      const cut = splitPoint(timelineStart, timelineStart + timelineDuration, Math.max(roomOf(clip), ...usable.filter((c) => c.id !== lastId).map(roomOf).filter((r) => r < timelineDuration)));
      if (cut != null && cut > timelineStart + 1e-6 && cut < bounds[i + 1] - 1e-6) {
        bounds.splice(i + 1, 0, cut);
        timelineDuration = cut - timelineStart;
        if (!fits(clip, timelineDuration)) {
          const swap = usable.find((c) => c.id !== lastId && fits(c, timelineDuration));
          if (swap) { queue = queue.filter((c) => c !== swap); queue.push(clip); clip = swap; } // the first clip goes next
        }
      }
    }
    lastId = clip.id;
    let sourceStart, sourceDuration;
    const room = rangeOf(clip, timelineDuration);
    if (chosen && Number.isFinite(chosen.sourceStart)) {
      sourceDuration = Math.min(timelineDuration, room.hi - room.lo);
      const { from, to } = keepOf(clip);
      sourceStart = clip.photo ? 0 : Math.min(Math.max(from, chosen.sourceStart), Math.max(from, to - sourceDuration));
    } else {
      const w = pickWindow(scoreWindows(clip, timelineDuration, shot));
      sourceStart = w.start;
      sourceDuration = clip.photo ? timelineDuration : w.length; // shorter only if the clip is (then it's slowed)
    }
    if (!clip.photo) used.set(clip.id, [...(used.get(clip.id) ?? []), [sourceStart, sourceStart + sourceDuration]].sort((x, y) => x[0] - y[0]));
    segments.push({ clipId: clip.id, sourceStart, sourceDuration, timelineStart, timelineDuration });
  }

  // 5. Two-part quotes reveal their punchline on the beat drop (found in step 3): the downbeat
  // where the song gets loudest compared with the bar before it. Flat songs (or no song) fall
  // back to the first downbeat after ~35% of the edit.

  // 6. Transitions between shots (own random stream: changing them never reshuffles the clips).
  const gaps = beats.slice(1).map((t, i) => t - beats[i]).filter((g) => g > 0.15).sort((x, y) => x - y);
  const period = gaps.length ? gaps[gaps.length >> 1] : 0.5;
  const picked = chooseTransitions(segments, {
    beats, strengths, downs: downs.filter((t) => t < duration), revealTime, period,
    mode: transitions, random: seededRandom((seed ^ 0x5bd1e995) >>> 0),
  });
  segments.forEach((s, i) => { s.transition = picked[i]; });

  return {
    segments,
    duration,
    musicStart: start,
    beatTimes: beats.filter((t) => t <= duration + 1e-6),
    downbeatTimes: downs.filter((t) => t < duration),
    revealTime,
    period,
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

/** Where each beat sits in its bar (0 = the "1"), from the downbeats (4 beats to a bar). */
export function barPositions(beats, downs) {
  const isDown = beats.map((t) => downs.some((d) => Math.abs(d - t) < 0.03));
  const first = isDown.indexOf(true);
  if (first < 0) return beats.map((_, i) => i % 4);
  let last = first;
  return beats.map((_, i) => {
    if (i < first) return (4 - ((first - i) % 4)) % 4;
    if (isDown[i]) last = i;
    return (i - last) % 4;
  });
}

export function dropTime(beats, strengths, downs, duration) {
  // Early enough to catch a drop a few seconds in (where the start is chosen to put it), late
  // enough that a setup line can be read first.
  const earliest = Math.max(2, Math.min(duration * 0.12, 4));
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

/** Key of a shot (by where it starts) for picks you make yourself; it survives Remix while the cut stays. */
export const shotKey = (timelineStart) => String(Math.round(timelineStart * 1000));

/**
 * Your pick for the shot starting at `timelineStart`: the one keyed nearest to it, within 0.12s
 * (so a pick stays when the beats are fine-tuned, e.g. by the AI beat check, and moves the cuts
 * a hair).
 * @returns {null|{key: string, pick: {clipId: string, sourceStart: number}}}
 */
export function pickFor(overrides, timelineStart) {
  let best = null;
  for (const [key, pick] of Object.entries(overrides ?? {})) {
    const d = Math.abs(Number(key) / 1000 - timelineStart);
    if (d < 0.12 && (!best || d < best.d)) best = { key, pick, d };
  }
  return best && { key: best.key, pick: best.pick };
}

/** Mean of a sampled curve between two times (seconds). */
export function curveMean(values, step, from, to) {
  const a = Math.max(0, Math.floor(from / step)), b = Math.min(values.length - 1, Math.max(a, Math.ceil(to / step) - 1));
  if (a >= values.length) return values.length ? values[values.length - 1] : 0;
  let sum = 0;
  for (let i = a; i <= b; i++) sum += values[i];
  return sum / (b - a + 1);
}

/** 0 (quietest) .. 1 (loudest) mean beat strength between two times. */
function energyAt(beats, strengths) {
  const min = Math.min(...strengths), max = Math.max(...strengths);
  const range = max - min;
  return (from, to) => {
    if (!(range > 0.05)) return 0.5;
    let sum = 0, n = 0;
    beats.forEach((t, i) => { if (t >= from - 1e-6 && t < to - 1e-6) { sum += strengths[i]; n++; } });
    return n ? (sum / n - min) / range : 0.5;
  };
}

/**
 * Turns each clip's measured moments (sharpness, brightness, contrast, motion, sampled every
 * `step` seconds) into 0..1 curves for choosing footage. Measures are compared across all the
 * clips, so a steady clip doesn't count as lively just because it's the liveliest part of itself.
 * @returns {Map<string, {step: number, quality: Float32Array, motion: Float32Array}>}
 */
export function momentCurves(clips) {
  const list = clips.filter((c) => !c.photo && c.moments?.step > 0 && c.moments.sharp?.length);
  const out = new Map();
  if (!list.length) return out;
  const ref = (key) => {
    const v = list.flatMap((c) => Array.from(c.moments[key])).sort((a, b) => a - b);
    return Math.max(1e-6, v[Math.min(v.length - 1, Math.floor(0.97 * v.length))]);
  };
  const sharpRef = ref('sharp'), motionRef = ref('motion'), contrastRef = ref('contrast');
  for (const c of list) {
    const m = c.moments;
    const n = m.sharp.length;
    const quality = new Float32Array(n), motion = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const b = m.bright[i];
      const exposure = b < 16 || b > 245 ? 0 : 1 - Math.min(1, Math.abs(b - 125) / 125) ** 2;
      quality[i] = 0.45 * Math.min(1, m.sharp[i] / sharpRef) + 0.3 * exposure + 0.25 * Math.min(1, m.contrast[i] / contrastRef);
      motion[i] = Math.min(1, m.motion[i] / motionRef);
    }
    out.set(c.id, { step: m.step, quality, motion });
  }
  return out;
}

/**
 * Which source frame every frame of an export shows. Frame k is drawn for the middle of its time on
 * screen ((k + ½) / fps). `cur` is the shot playing; `other` the shot on the other side of a cut
 * during a blend (fade, glitch), which keeps moving too (within its clip's footage).
 * @param {Map<string, number>} durations  clip id -> length of its footage
 * @returns {{t: number, cur: {seg: number, time: number}, other: null|{seg: number, time: number}}[]}
 */
export function exportFrames(plan, fps, durations = new Map()) {
  const segs = plan.segments;
  const at = (j, t) => {
    const s = segs[j];
    const rate = s.sourceDuration / s.timelineDuration;
    const end = durations.get(s.clipId) ?? Infinity;
    return { seg: j, time: Math.min(Math.max(0, s.sourceStart + (t - s.timelineStart) * rate), Math.max(0, end - 0.001)) };
  };
  const total = Math.max(1, Math.round(plan.duration * fps));
  const frames = [];
  for (let k = 0; k < total; k++) {
    const t = Math.min(plan.duration - 0.001, (k + 0.5) / fps);
    const i = segmentIndexAt(plan, t);
    const tr = transitionAt(segs, t, i);
    const other = tr && NEEDS_OTHER.has(tr.type) ? at(tr.u < 0 ? tr.index : tr.index - 1, t) : null;
    frames.push({ t, cur: at(i, t), other });
  }
  return frames;
}
