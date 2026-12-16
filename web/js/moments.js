// Finds the best moments in each video, so the edit uses its best footage: how sharp, well exposed
// and contrasty each moment is, and how much is moving. Each clip is sampled 4 times a second, at
// a tiny size, looking only at the part that shows in the 9:16 frame. It runs in the background
// after import (decoding on the phone's video hardware) and waits while an export renders.
// The planner turns these measures into choices (see momentCurves in planner.js).

export const MOMENT_STEP = 0.25;
const W = 54, H = 96; // the 9:16 frame, small: enough to tell sharp from blurry, cheap to read

/**
 * Measures one frame (luma, W×H) against the one before.
 * @param {Uint8Array|Float32Array} luma
 * @param {Uint8Array|Float32Array|null} prev
 * @returns {{sharp: number, bright: number, contrast: number, motion: number}}
 */
export function measure(luma, prev, width = W, height = H) {
  const n = width * height;
  let sum = 0, sq = 0;
  for (let i = 0; i < n; i++) { sum += luma[i]; sq += luma[i] * luma[i]; }
  const bright = sum / n;
  const contrast = Math.sqrt(Math.max(0, sq / n - bright * bright));
  // Sharpness: variance of the Laplacian (edges are crisp in focus, smeared by blur and shake).
  let ls = 0, lsq = 0, m = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const l = 4 * luma[i] - luma[i - 1] - luma[i + 1] - luma[i - width] - luma[i + width];
      ls += l; lsq += l * l; m++;
    }
  }
  const sharp = m ? lsq / m - (ls / m) ** 2 : 0;
  let motion = 0;
  if (prev) {
    for (let i = 0; i < n; i++) motion += Math.abs(luma[i] - prev[i]);
    motion /= n;
  }
  return { sharp, bright, contrast, motion };
}

let paused = false;
let resumed = null;
let wake = null;
/** Holds the analysis (e.g. while an export renders); it carries on where it was. */
export function pauseMoments(value) {
  paused = value;
  if (paused && !resumed) resumed = new Promise((resolve) => { wake = resolve; });
  if (!paused && wake) { wake(); resumed = null; wake = null; }
}
const whilePaused = () => (paused ? resumed : null);

/**
 * Measures a video clip every MOMENT_STEP seconds.
 * @param {{file: Blob, duration: number, els: HTMLVideoElement[]}} clip
 * @param {{isActive?: () => boolean, video?: () => HTMLVideoElement}} options
 *   isActive: false stops early (the clip was removed); video: a spare <video> of the clip,
 *   used (seeking) when this browser can't decode it frame by frame
 * @returns {Promise<null|{step: number, sharp: number[], bright: number[], contrast: number[], motion: number[]}>}
 */
export async function analyzeClip(clip, { isActive = () => true, video = null } = {}) {
  const step = clip.duration > 120 ? MOMENT_STEP * 2 : MOMENT_STEP; // long clips: lighter
  const times = [];
  for (let t = step / 2; t < clip.duration - 0.02; t += step) times.push(t);
  if (!times.length) return null;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Scaled down in two steps, smoothly, so detail averages out rather than aliasing into noise.
  const mid = document.createElement('canvas');
  mid.width = W * 4;
  mid.height = H * 4;
  const midCtx = mid.getContext('2d');
  midCtx.imageSmoothingQuality = 'high';
  ctx.imageSmoothingQuality = 'high';
  const out = { step, sharp: [], bright: [], contrast: [], motion: [] };
  let prev = null;
  const add = () => {
    ctx.drawImage(mid, 0, 0, W, H);
    const { data } = ctx.getImageData(0, 0, W, H);
    const luma = new Float32Array(W * H);
    for (let i = 0, j = 0; i < luma.length; i++, j += 4) luma[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    const m = measure(luma, prev);
    prev = luma;
    out.sharp.push(round(m.sharp));
    out.bright.push(round(m.bright));
    out.contrast.push(round(m.contrast));
    out.motion.push(round(m.motion));
  };

  const { openClip } = await import('./exporter.js');
  const source = await openClip(clip.file);
  try {
    if (source) {
      for await (const sample of source.sink.samplesAtTimestamps(times.map((t) => t + source.offset))) {
        if (!isActive()) { sample?.close(); return null; }
        if (sample) {
          sample.drawWithFit(midCtx, { fit: 'cover' });
          sample.close();
        }
        add();
        await whilePaused();
      }
    } else {
      // No frame-by-frame decoding here: seek a spare <video> to each moment (slower).
      const el = video?.();
      if (!el) return null;
      try {
        for (const t of times) {
          if (!isActive()) return null;
          await seekTo(el, t);
          if (el.readyState >= 2 && el.videoWidth) {
            const s = Math.max(mid.width / el.videoWidth, mid.height / el.videoHeight);
            const sw = mid.width / s, sh = mid.height / s;
            midCtx.drawImage(el, (el.videoWidth - sw) / 2, (el.videoHeight - sh) / 2, sw, sh, 0, 0, mid.width, mid.height);
          }
          add();
          await whilePaused();
        }
      } finally {
        el.removeAttribute('src');
        el.load?.(); // releases its decoder
        el.remove?.();
      }
    }
  } finally {
    try { source?.input.dispose(); } catch {}
    canvas.width = canvas.height = mid.width = mid.height = 0; // free them now (iOS caps canvas memory)
  }
  out.motion[0] = out.motion[1] ?? 0; // the first moment has nothing before it
  return out;
}

const round = (x) => Math.round(x * 10) / 10;

function seekTo(el, time) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); el.removeEventListener('seeked', done); resolve(); };
    const timer = setTimeout(done, 3000);
    el.addEventListener('seeked', done);
    el.currentTime = time;
  });
}
