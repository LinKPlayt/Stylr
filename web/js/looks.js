// Colour looks for the footage (not the text). Built from canvas blend modes, which every
// Safari supports (ctx.filter is missing on older iPhones), applied once per video frame.

export const LOOK_OPTIONS = {
  natural: 'Natural',
  vivid: 'Vivid',
  golden: 'Golden hour',
  cool: 'Cool',
  film: 'Film',
  moody: 'Moody',
  bw: 'B&W',
};

const vignettes = new WeakMap();
function vignette(ctx, W, H, strength) {
  let cached = vignettes.get(ctx);
  if (!cached || cached.W !== W || cached.H !== H) {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,1)');
    cached = { W, H, g };
    vignettes.set(ctx, cached);
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = strength;
  ctx.fillStyle = cached.g;
  ctx.fillRect(0, 0, W, H);
}

/**
 * Grades the frame already drawn on ctx.
 * @param redraw draws the same frame again (with the current blend mode), for contrast boosts
 */
export function applyLook(ctx, W, H, look, redraw) {
  if (!look || look === 'natural' || !LOOK_OPTIONS[look]) return;
  ctx.save();
  const fill = (mode, color, alpha) => {
    ctx.globalCompositeOperation = mode;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
  };
  const contrast = (alpha) => {
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = alpha;
    redraw();
  };
  switch (look) {
    case 'vivid':
      contrast(0.6);
      break;
    case 'golden':
      fill('soft-light', 'rgb(255,150,60)', 0.5);
      fill('screen', 'rgb(255,200,150)', 0.06);
      break;
    case 'cool':
      fill('soft-light', 'rgb(70,140,255)', 0.45);
      break;
    case 'film':
      fill('saturation', '#808080', 0.3);
      fill('soft-light', 'rgb(255,190,120)', 0.45);
      fill('screen', 'rgb(45,35,60)', 0.14); // lifted blacks
      vignette(ctx, W, H, 0.3);
      break;
    case 'moody':
      contrast(0.35);
      fill('saturation', '#808080', 0.35);
      fill('multiply', 'rgb(110,130,170)', 0.35);
      vignette(ctx, W, H, 0.45);
      break;
    case 'bw':
      contrast(0.45);
      fill('saturation', '#808080', 1);
      break;
  }
  ctx.restore();
}
