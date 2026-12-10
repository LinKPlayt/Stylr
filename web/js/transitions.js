// Transitions between shots. The switch from one shot to the next always happens exactly on the
// beat; motion transitions (whip, zoom, spin) move fastest right at the cut, so the "hit" is on the
// beat too, and get motion blur so they read as one fluid move. Choosing is pure and seeded, so
// the same edit always gets the same transitions; drawing works on any canvas size.

export const TRANSITION_OPTIONS = { auto: 'Smart', smooth: 'Smooth', soft: 'Soft', cuts: 'Cuts only' };

// beats: length in beats (clamped to min..max seconds); pre: share of it before the cut.
const SPEC = {
  whip: { beats: 0.5, min: 0.16, max: 0.3, pre: 0.5 },
  zoom: { beats: 0.6, min: 0.18, max: 0.34, pre: 0.5 },
  spin: { beats: 0.75, min: 0.2, max: 0.4, pre: 0.5 },
  flash: { beats: 0.6, min: 0.18, max: 0.32, pre: 0.2 },
  fade: { beats: 1, min: 0.24, max: 0.55, pre: 0.5 },
  glitch: { beats: 0.4, min: 0.12, max: 0.22, pre: 0.5 },
};
export const TRANSITION_TYPES = Object.keys(SPEC);
/** Types that show both shots at once (the other one is a still frame on its side of the cut). */
export const NEEDS_OTHER = new Set(['fade', 'glitch']);
const MOTION = ['whip', 'zoom', 'whip', 'spin'];

/** 0 (quietest) .. 1 (loudest) energy at each beat, smoothed over about a bar. */
function energyLevels(strengths) {
  const smooth = strengths.map((_, i) => {
    let sum = 0, n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(strengths.length - 1, i + 2); k++) { sum += strengths[k]; n++; }
    return sum / n;
  });
  const min = Math.min(...smooth), max = Math.max(...smooth);
  return max - min > 0.05 ? smooth.map((s) => (s - min) / (max - min)) : smooth.map(() => 0.5);
}

/**
 * Picks a transition for every cut (segment index 0 never has one).
 * @param {{timelineStart: number, timelineDuration: number}[]} segments
 * @param {{beats: number[], strengths: number[], downs: number[], revealTime: number|null,
 *          period: number, mode?: string, random?: () => number}} context  times relative to the edit
 * @returns {(null|{type: string, duration: number, pre: number, dir: number})[]}
 */
export function chooseTransitions(segments, { beats, strengths, downs, revealTime, period, mode = 'auto', random = Math.random }) {
  const out = segments.map(() => null);
  if (mode === 'cuts' || segments.length < 2) return out;
  const levels = energyLevels(strengths.length ? strengths : [1]);
  const levelAt = (t) => {
    let best = 0;
    for (let i = 0; i < beats.length; i++) if (Math.abs(beats[i] - t) < Math.abs(beats[best] - t)) best = i;
    return levels[best] ?? 0.5;
  };
  const near = (list, t) => list.findIndex((x) => Math.abs(x - t) < 0.03);
  const dropCut = revealTime == null ? -1
    : segments.findIndex((s, i) => i > 0 && s.timelineStart >= revealTime - 0.03 && s.timelineStart - revealTime < period * 1.01);
  let motion = Math.floor(random() * MOTION.length);
  let lastType = null;
  let lastGlitch = -Infinity;

  const fit = (type, i) => {
    const spec = SPEC[type];
    const room = Math.min(segments[i - 1].timelineDuration, segments[i].timelineDuration);
    if (room < 0.3) return null; // very short shots read best as plain cuts
    // Keep most of each shot clean: a transition may take up to 70% of the shorter neighbour
    // (fades, which are gentle, up to 90%).
    const max = Math.min(spec.max, room * (type === 'fade' ? 0.9 : 0.7));
    const duration = Math.min(max, Math.max(spec.min, spec.beats * period));
    if (duration < spec.min * 0.8) return null;
    return { type, duration, pre: spec.pre, dir: random() < 0.5 ? -1 : 1 };
  };
  const nextMotion = (i) => {
    for (let k = 0; k < MOTION.length; k++) {
      const type = MOTION[(motion + k) % MOTION.length];
      if (type === lastType) continue;
      const t = fit(type, i);
      if (t) { motion = (motion + k + 1) % MOTION.length; return t; }
    }
    return null;
  };

  for (let i = 1; i < segments.length; i++) {
    const cut = segments[i].timelineStart;
    const level = levelAt(cut);
    const down = near(downs, cut);
    let pick = null;
    if (mode === 'soft') {
      pick = i === dropCut ? fit('flash', i) : fit('fade', i);
    } else if (mode === 'smooth') {
      // The drop gets the push-in (or a flash, if the cut before it was already a zoom).
      pick = i === dropCut ? (lastType !== 'zoom' && fit('zoom', i)) || fit('flash', i) || nextMotion(i) : nextMotion(i);
    } else if (i === dropCut) {
      const zoom = lastType !== 'zoom' && !(level > 0.6 && random() < 0.5);
      pick = fit(zoom ? 'zoom' : 'flash', i) ?? fit('flash', i);
    } else if (down >= 0 && down % 2 === 0) {
      // Every second bar (a phrase): the edit moves with the music.
      // Mid-energy phrases alternate a push-in with a bigger move, so a steady song doesn't get
      // the same zoom every time.
      pick = level < 0.3 ? fit('fade', i) : level < 0.55 && lastType !== 'zoom' ? fit('zoom', i) : nextMotion(i);
    } else if (down >= 0 && level < 0.3 && segments[i].timelineDuration >= 1.2) {
      pick = fit('fade', i);
    } else if (down < 0 && level >= 0.75 && !out[i - 1] && cut - lastGlitch >= 4 && random() < 0.15) {
      // A rare accent on a loud off-beat cut: never two close together, so it stays a surprise.
      pick = fit('glitch', i);
    }
    out[i] = pick;
    if (pick) lastType = pick.type;
    if (pick?.type === 'glitch') lastGlitch = cut;
  }
  return out;
}

/**
 * The transition playing at time t, if any.
 * @returns {null|{type: string, index: number, cut: number, u: number, dir: number}}
 *   index = incoming segment; u runs -1..0 before the cut and 0..1 after it.
 */
export function transitionAt(segments, t, i) {
  const check = (k) => {
    const tr = segments[k]?.transition;
    if (!tr) return null;
    const cut = segments[k].timelineStart;
    const before = tr.duration * tr.pre, after = tr.duration - before;
    if (t < cut && cut - t <= before) return { type: tr.type, index: k, cut, u: (t - cut) / before, dir: tr.dir };
    if (t >= cut && t - cut < after) return { type: tr.type, index: k, cut, u: (t - cut) / after, dir: tr.dir };
    return null;
  };
  return check(i) ?? check(i + 1);
}

const smoothstep = (x) => { const c = Math.min(1, Math.max(0, x)); return c * c * (3 - 2 * c); };

/** Average of n copies of a drawing, each given a 0..1 position along the blur (equal weights). */
function blurred(ctx, n, draw) {
  for (let k = 0; k < n; k++) {
    ctx.globalAlpha = 1 / (k + 1);
    draw(n === 1 ? 0.5 : k / (n - 1));
  }
  ctx.globalAlpha = 1;
}

/** Draws an image shifted sideways, wrapping round so no black edge ever shows. */
function drawWrapped(ctx, img, x, W, H) {
  const off = ((x % W) + W) % W; // 0..W
  ctx.drawImage(img, off, 0, W, H);
  if (off > 0) ctx.drawImage(img, off - W, 0, W, H);
}

/** Cheap deterministic noise for the glitch. */
function hash(n) {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

/**
 * Draws the footage for one frame: `cur` is the shot playing now; `other` the shot on the
 * other side of the cut (its last or first frame), used by blends.
 */
export function drawShots(ctx, W, H, cur, other, tr, t = 0) {
  // Builds on the caller's transform (beat effects may already zoom or shake the frame).
  if (!tr) { ctx.drawImage(cur, 0, 0, W, H); return; }
  const before = tr.u < 0;
  const a = before ? 1 + tr.u : 1 - tr.u; // 0 at the edge of the transition, 1 right at the cut
  const speed = a * a; // motion is fastest at the cut (ease-in, then ease-out)
  const n = speed > 0.08 ? 6 : 1;
  ctx.save();
  switch (tr.type) {
    case 'whip': {
      // The picture keeps sliding one way across the cut: out with the old shot, in with the new.
      const x = (before ? -1 : 1) * tr.dir * 0.5 * W * a * a * a;
      const blur = W * 0.16 * speed;
      blurred(ctx, n, (k) => drawWrapped(ctx, cur, x - tr.dir * blur * (k - 0.5), W, H));
      break;
    }
    case 'zoom': {
      const s = 1 + 0.9 * a * a * a;
      blurred(ctx, n, (k) => {
        const z = s * (1 + 0.07 * speed * k);
        ctx.save();
        ctx.transform(z, 0, 0, z, (W - W * z) / 2, (H - H * z) / 2);
        ctx.drawImage(cur, 0, 0, W, H);
        ctx.restore();
      });
      break;
    }
    case 'spin': {
      const angle = (before ? 1 : -1) * tr.dir * 0.45 * a * a * a;
      blurred(ctx, n, (k) => {
        const th = angle - tr.dir * 0.06 * speed * (k - 0.5);
        const c = Math.abs(Math.cos(th)), s = Math.abs(Math.sin(th));
        const z = Math.max((W * c + H * s) / W, (W * s + H * c) / H) * (1 + 0.08 * a);
        ctx.save();
        ctx.translate(W / 2, H / 2);
        ctx.rotate(th);
        ctx.scale(z, z);
        ctx.drawImage(cur, -W / 2, -H / 2, W, H);
        ctx.restore();
      });
      break;
    }
    case 'flash': {
      const z = 1 + 0.05 * a;
      ctx.save();
      ctx.transform(z, 0, 0, z, (W - W * z) / 2, (H - H * z) / 2);
      ctx.drawImage(cur, 0, 0, W, H);
      ctx.restore();
      ctx.globalAlpha = before ? 0.9 * a * a : 0.95 * Math.pow(a, 1.5);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, W, H);
      break;
    }
    case 'fade': {
      // Half-way through the dissolve is exactly on the beat.
      const incoming = smoothstep((tr.u + 1) / 2);
      ctx.drawImage(cur, 0, 0, W, H);
      ctx.globalAlpha = before ? incoming : 1 - incoming;
      ctx.drawImage(other, 0, 0, W, H);
      break;
    }
    case 'glitch': {
      ctx.drawImage(cur, 0, 0, W, H);
      const frame = Math.floor(t * 40);
      // Slices torn from the other shot, then a bright doubled copy.
      for (let k = 0; k < 6; k++) {
        const r = hash(frame * 31 + k);
        const h = Math.max(4, H * (0.02 + 0.07 * hash(frame * 17 + k)));
        const y = r * (H - h);
        const dx = (hash(frame * 7 + k) - 0.5) * W * 0.16 * a;
        const src = k % 2 ? other : cur;
        ctx.drawImage(src, 0, y * (src.height / H), src.width, h * (src.height / H), dx, y, W, h);
      }
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.25 * a;
      ctx.drawImage(cur, 14 * a * (W / 1080), 0, W, H);
      break;
    }
    default:
      ctx.drawImage(cur, 0, 0, W, H);
  }
  ctx.restore();
}
