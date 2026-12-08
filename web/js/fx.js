// Beat effects applied to the footage (not the text). Pure functions of time.

export const FX_OPTIONS = { zoom: 'Zoom punch', flash: 'Flash', shake: 'Shake', none: 'None' };

const ZOOM = { peak: 0.12, decay: 0.28 };
const FLASH = { peak: 0.55, decay: 0.16 };
const SHAKE = { amp: 26, decay: 0.25, zoom: 1.06 };

function lastBefore(times, t) {
  let last = null;
  for (const x of times) { if (x <= t) last = x; else break; }
  return last;
}

/**
 * @returns {{scale: number, dx: number, dy: number, flash: number}} at time t
 * @param cutTimes cut times (> 0) in seconds   @param downbeats downbeat times in seconds
 */
export function fxAt(t, fx, cutTimes, downbeats) {
  const out = { scale: 1, dx: 0, dy: 0, flash: 0 };
  if (fx === 'zoom') {
    const cut = lastBefore(cutTimes, t);
    if (cut != null && t - cut < ZOOM.decay) {
      const k = 1 - (t - cut) / ZOOM.decay;
      out.scale = 1 + ZOOM.peak * k * k;
    }
  } else if (fx === 'flash') {
    const beat = lastBefore(downbeats.filter((d) => d > 0), t);
    if (beat != null && t - beat < FLASH.decay) out.flash = FLASH.peak * (1 - (t - beat) / FLASH.decay);
  } else if (fx === 'shake') {
    out.scale = SHAKE.zoom; // hide the edges while shaking
    const cut = lastBefore(cutTimes, t);
    if (cut != null && t - cut < SHAKE.decay) {
      const dt = t - cut;
      const amp = SHAKE.amp * (1 - dt / SHAKE.decay);
      out.dx = amp * Math.sin(dt * 95);
      out.dy = amp * Math.cos(dt * 70);
    }
  }
  return out;
}
