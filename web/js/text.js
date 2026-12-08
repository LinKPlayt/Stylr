// Quote rendering. Text is drawn once into an image at full 1080×1920 resolution, then
// composited (with beat pulse / pop-in) onto every frame, in the preview and in the export.

export const CANVAS_W = 1080;
export const CANVAS_H = 1920;

export const STYLE_OPTIONS = {
  look: { outline: 'Outline', shadow: 'Shadow', boxed: 'Boxed' },
  font: { heavy: 'Bold', rounded: 'Rounded', serif: 'Serif', typewriter: 'Typewriter' },
  position: { top: 'Top', center: 'Center', lower: 'Lower' },
  animation: { pulse: 'Beat pulse', popIn: 'Pop in', none: 'Static' },
};

// Kept clear of TikTok/Reels UI: top bar, right-side buttons, bottom caption.
const ANCHOR_Y = { top: 0.24, center: 0.46, lower: 0.64 };

function fontFor(name, size) {
  switch (name) {
    case 'rounded': return `800 ${size}px ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif`;
    case 'serif': return `italic 700 ${size}px Georgia, "Times New Roman", serif`;
    case 'typewriter': return `700 ${size}px "American Typewriter", "Courier New", monospace`;
    default: return `900 ${size}px system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`;
  }
}

function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push(''); continue; }
    let line = words[0];
    for (const word of words.slice(1)) {
      const candidate = `${line} ${word}`;
      if (ctx.measureText(candidate).width <= maxWidth) line = candidate;
      else { lines.push(line); line = word; }
    }
    lines.push(line);
  }
  return lines;
}

function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Renders text into a transparent canvas sized to fit it. */
export function renderTextImage(text, style, width = CANVAS_W) {
  const size = Math.round(width * (text.length < 90 ? 0.06 : text.length < 160 ? 0.051 : 0.044));
  const padding = Math.round(size * 0.55);
  const lineHeight = Math.round(size * 1.22);
  const maxWidth = width * 0.82;

  const measure = document.createElement('canvas').getContext('2d');
  measure.font = fontFor(style.font, size);
  const lines = wrapLines(measure, text, maxWidth);
  const textWidth = Math.ceil(Math.max(...lines.map((l) => measure.measureText(l).width), 1));

  const canvas = document.createElement('canvas');
  canvas.width = textWidth + padding * 2;
  canvas.height = lines.length * lineHeight + padding * 2;
  const ctx = canvas.getContext('2d');
  ctx.font = fontFor(style.font, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  if (style.look === 'boxed') {
    ctx.fillStyle = '#fff';
    const inset = padding * 0.35;
    roundedRect(ctx, inset, inset, canvas.width - inset * 2, canvas.height - inset * 2, size * 0.4);
    ctx.fill();
  }

  lines.forEach((line, i) => {
    if (!line) return;
    const x = canvas.width / 2;
    const y = padding + (i + 0.5) * lineHeight;
    if (style.look === 'outline') {
      ctx.strokeStyle = '#000';
      ctx.lineWidth = size * 0.14;
      ctx.strokeText(line, x, y);
      ctx.fillStyle = '#fff';
    } else if (style.look === 'shadow') {
      ctx.shadowColor = 'rgba(0,0,0,0.75)';
      ctx.shadowBlur = size * 0.3;
      ctx.shadowOffsetY = size * 0.05;
      ctx.fillStyle = '#fff';
    } else {
      ctx.fillStyle = '#000';
    }
    ctx.fillText(line, x, y);
  });
  return canvas;
}

/**
 * The rendered quote and where it sits on the canvas. With a punchline and a reveal time,
 * `setup` is shown first and `full` (setup + punchline) replaces it on the reveal downbeat.
 */
export function buildOverlay(quote, style, revealTime) {
  if (!quote || !quote.text?.trim()) return null;
  const text = quote.text.trim();
  const punchline = quote.punchline?.trim();
  let setup, full = null, reveal = null;
  if (punchline && revealTime != null) {
    setup = renderTextImage(text, style);
    full = renderTextImage(`${text}\n\n${punchline}`, style);
    reveal = revealTime;
  } else {
    setup = renderTextImage(punchline ? `${text}\n\n${punchline}` : text, style);
  }
  // Lay out using the final (biggest) block so the setup doesn't jump when the punchline lands.
  const ref = full ?? setup;
  const w = Math.max(setup.width, ref.width);
  const h = ref.height;
  const margin = CANVAS_H * 0.09;
  const centered = CANVAS_H * ANCHOR_Y[style.position] - h / 2;
  const y = Math.min(Math.max(margin, centered), Math.max(margin, CANVAS_H - margin - h));
  return { setup, full, revealTime: reveal, frame: { x: (CANVAS_W - w) / 2, y, w, h } };
}

const PULSE_PEAK = 1.07, PULSE_DECAY = 0.18, POP_DURATION = 0.35;

export function textScale(t, animation, pulseTimes) {
  if (animation === 'popIn') {
    if (t >= POP_DURATION) return 1;
    const x = Math.max(0, t) / POP_DURATION - 1;
    return 0.6 + 0.4 * (1 + 2.70158 * x * x * x + 1.70158 * x * x); // ease-out-back
  }
  if (animation === 'pulse') {
    let last = null;
    for (const p of pulseTimes) { if (p <= t) last = p; else break; }
    if (last == null || t - last >= PULSE_DECAY) return 1;
    return 1 + (PULSE_PEAK - 1) * (1 - (t - last) / PULSE_DECAY);
  }
  return 1;
}

export function textOpacity(t, animation) {
  return animation === 'popIn' ? Math.min(1, Math.max(0, t) / (POP_DURATION * 0.5)) : 1;
}

/** Draws the overlay for time t. `ctx` is already scaled to 1080×1920 units. */
export function drawOverlay(ctx, overlay, t, animation, pulseTimes) {
  if (!overlay) return;
  const { frame } = overlay;
  const scale = textScale(t, animation, pulseTimes);
  const alpha = textOpacity(t, animation);
  const image = overlay.full && t >= overlay.revealTime ? overlay.full : overlay.setup;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(frame.x + frame.w / 2, frame.y + frame.h / 2);
  ctx.scale(scale, scale);
  // Images are pinned to the top of the frame.
  ctx.drawImage(image, -image.width / 2, -frame.h / 2);
  ctx.restore();
}
