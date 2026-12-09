// Quote rendering. Text is laid out once at full 1080×1920 resolution, rendered into one
// image per "stage" (for punchlines and line-by-line reveals), then composited with motion
// onto every frame, identically in the preview and the export.

export const CANVAS_W = 1080;
export const CANVAS_H = 1920;

export const STYLE_OPTIONS = {
  look: { outline: 'Outline', shadow: 'Shadow', boxed: 'Boxed' },
  font: { heavy: 'Bold', rounded: 'Rounded', serif: 'Serif', typewriter: 'Typewriter' },
  color: { white: 'White', yellow: 'Yellow', pink: 'Pink', black: 'Black' },
  textCase: { asis: 'As typed', lower: 'lowercase', upper: 'UPPERCASE' },
  position: { top: 'Top', center: 'Center', lower: 'Lower', custom: 'Custom' },
  animation: { pulse: 'Beat pulse', words: 'Word by word', lines: 'Line by line', popIn: 'Pop in', none: 'Static' },
};

// Kept clear of TikTok/Reels UI: top bar, right-side buttons, bottom caption.
export const POSITION_Y = { top: 0.24, center: 0.46, lower: 0.64 };
const SAFE_MARGIN = CANVAS_H * 0.09;

const COLORS = {
  white: { fill: '#ffffff', ink: '#000000' },
  yellow: { fill: '#ffe14d', ink: '#000000' },
  pink: { fill: '#ff4f9a', ink: '#000000' },
  black: { fill: '#111111', ink: '#ffffff' },
};

export const DEFAULT_STYLE = {
  look: 'outline', font: 'heavy', color: 'white', textCase: 'asis',
  position: 'center', y: POSITION_Y.center, size: 1, animation: 'pulse',
};

function fontFor(name, size) {
  switch (name) {
    case 'rounded': return `800 ${size}px ui-rounded, "SF Pro Rounded", "Arial Rounded MT Bold", system-ui, sans-serif`;
    case 'serif': return `italic 700 ${size}px Georgia, "Times New Roman", serif`;
    case 'typewriter': return `700 ${size}px "American Typewriter", "Courier New", monospace`;
    default: return `900 ${size}px system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif`;
  }
}

function applyCase(text, textCase) {
  if (textCase === 'lower') return text.toLowerCase();
  if (textCase === 'upper') return text.toUpperCase();
  return text;
}

/** Splits a word too wide for a line (a link, "sooooooo…") into pieces that fit. */
function breakWord(ctx, word, maxWidth) {
  if (ctx.measureText(word).width <= maxWidth) return [word];
  const pieces = [];
  let piece = '';
  for (const ch of word) { // by code point, so emoji stay whole
    if (piece && ctx.measureText(piece + ch).width > maxWidth) { pieces.push(piece); piece = ch; }
    else piece += ch;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

function wrap(ctx, paragraph, maxWidth) {
  const words = paragraph.split(/\s+/).filter(Boolean).flatMap((w) => breakWord(ctx, w, maxWidth));
  if (!words.length) return [''];
  const lines = [];
  let line = words[0];
  for (const word of words.slice(1)) {
    const candidate = `${line} ${word}`;
    if (ctx.measureText(candidate).width <= maxWidth) line = candidate;
    else { lines.push(line); line = word; }
  }
  lines.push(line);
  return lines;
}

/** Greedy wrap, then narrowed as far as possible without adding lines (no lonely last word). */
function wrapBalanced(ctx, paragraph, maxWidth) {
  const lines = wrap(ctx, paragraph, maxWidth);
  if (lines.length < 2) return lines;
  let lo = maxWidth * 0.4, hi = maxWidth;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    if (wrap(ctx, paragraph, mid).length === lines.length) hi = mid;
    else lo = mid;
  }
  return wrap(ctx, paragraph, hi);
}

export const wordCount = (text) => text.split(/\s+/).filter(Boolean).length;

/**
 * Lays out blocks of text (block 0 = quote, block 1 = punchline) separated by a blank line.
 * Returns wrapped lines tagged with their block, plus measurements.
 */
export function layoutText(blocks, style, width = CANVAS_W) {
  const chars = blocks.join(' ').length;
  const base = chars < 90 ? 0.06 : chars < 160 ? 0.051 : 0.044;
  let size = Math.round(width * base * (style.size ?? 1));
  // Long text (many lines, or big text size) shrinks until it fits between the safe margins.
  const maxHeight = (width / CANVAS_W) * (CANVAS_H - SAFE_MARGIN * 2);
  for (let i = 0; i < 8; i++) {
    const layout = layoutAt(blocks, style, width, size);
    if (layout.height <= maxHeight || size <= 18) return layout;
    size = Math.max(18, Math.floor(size * Math.max(0.6, Math.sqrt(maxHeight / layout.height))));
  }
  return layoutAt(blocks, style, width, size);
}

function layoutAt(blocks, style, width, size) {
  const padding = Math.round(size * 0.55);
  const lineHeight = Math.round(size * 1.22);
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = fontFor(style.font, size);
  const lines = [];
  let para = 0;
  blocks.forEach((block, b) => {
    if (b > 0) lines.push({ text: '', block: b, para: -1 });
    for (const paragraph of block.split('\n')) {
      for (const text of wrapBalanced(ctx, paragraph, width * 0.82)) lines.push({ text, block: b, para });
      para++;
    }
  });
  const textWidth = Math.ceil(Math.max(1, ...lines.map((l) => ctx.measureText(l.text).width)));
  return {
    lines, size, padding, lineHeight,
    width: textWidth + padding * 2,
    height: lines.length * lineHeight + padding * 2,
  };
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

/**
 * Renders the first `visible` lines of a layout (and only the first `words` words, for the
 * word-by-word reveal). Every stage has the same size, and words never shift as more appear.
 */
export function renderStage(layout, style, visible = Infinity, words = Infinity) {
  const { lines, size, padding, lineHeight, width, height } = layout;
  const colors = COLORS[style.color] ?? COLORS.white;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.font = fontFor(style.font, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  let shown = Math.min(visible, lines.length);
  while (shown > 0 && !lines[shown - 1].text) shown--; // don't box trailing blank lines

  if (style.look === 'boxed' && shown > 0) {
    ctx.fillStyle = colors.fill;
    const inset = padding * 0.35;
    roundedRect(ctx, inset, inset, width - inset * 2, shown * lineHeight + (padding - inset) * 2, size * 0.4);
    ctx.fill();
  }

  let wordsLeft = words;
  for (let i = 0; i < shown; i++) {
    let { text } = lines[i];
    if (!text) continue;
    if (wordsLeft <= 0) break;
    let x = width / 2;
    const all = text.split(/\s+/).filter(Boolean);
    if (all.length > wordsLeft) {
      // Part of this line: draw it where it sits in the finished line.
      x = width / 2 - ctx.measureText(text).width / 2;
      text = all.slice(0, wordsLeft).join(' ');
      ctx.textAlign = 'left';
    }
    wordsLeft -= all.length;
    const y = padding + (i + 0.5) * lineHeight;
    ctx.save();
    if (style.look === 'outline') {
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = size * 0.14;
      ctx.strokeText(text, x, y);
      ctx.fillStyle = colors.fill;
    } else if (style.look === 'shadow') {
      ctx.shadowColor = colors.ink === '#000000' ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.6)';
      ctx.shadowBlur = size * 0.3;
      ctx.shadowOffsetY = size * 0.05;
      ctx.fillStyle = colors.fill;
    } else {
      ctx.fillStyle = colors.ink;
    }
    ctx.fillText(text, x, y);
    ctx.restore();
    ctx.textAlign = 'center';
  }
  return canvas;
}

/** When each stage of the text appears. Pure: depends only on line structure and timing. */
const MAX_WORD_STAGES = 40;

export function stageSchedule(lines, { animation, hasPunchline, revealTime, beatTimes = [], duration = Infinity }) {
  const all = lines.length;
  const totalWords = lines.reduce((n, l) => n + wordCount(l.text), 0);
  if (animation === 'words' && totalWords > 0 && totalWords <= MAX_WORD_STAGES) {
    // One word per beat (two per beat for long quotes); the punchline waits for its drop.
    const lineOfWord = [];
    const punchStart = lines.reduce((n, l) => n + (l.block === 0 ? wordCount(l.text) : 0), 0);
    lines.forEach((l, i) => { for (let k = 0; k < wordCount(l.text); k++) lineOfWord.push(i); });
    const beats = beatTimes.filter((t) => t < duration - 0.5);
    const grid = [];
    for (let i = 0; i < beats.length; i++) {
      grid.push(beats[i]);
      if (totalWords > 16 && i + 1 < beats.length) grid.push((beats[i] + beats[i + 1]) / 2);
    }
    if (!grid.length || grid[0] > 0.05) grid.unshift(0);
    const stages = [];
    let g = 0;
    let lastTime = -1;
    for (let w = 0; w < totalWords; w++) {
      if (hasPunchline && revealTime != null && w === punchStart) {
        while (g < grid.length && grid[g] < revealTime - 1e-6) g++;
      }
      const time = g < grid.length ? grid[g] : lastTime + 0.25;
      g++;
      lastTime = time;
      stages.push({ time, visible: lineOfWord[w] + 1, words: w + 1 });
    }
    return stages;
  }
  if (animation === 'lines') {
    // Reveal each line as typed (a wrapped sentence stays together). A single long sentence
    // falls back to revealing one wrapped line at a time.
    const paragraphs = new Set(lines.filter((l) => l.text && l.para >= 0).map((l) => l.para));
    const visibleCounts = [];
    lines.forEach((l, i) => {
      if (!l.text) return;
      const next = lines[i + 1];
      const endOfUnit = paragraphs.size < 2 || !next || next.para !== l.para;
      if (endOfUnit) visibleCounts.push(i + 1);
    });
    const count = visibleCounts.length;
    let slots = [];
    for (const step of [count >= 4 ? 2 : 4, 1]) {
      slots = beatTimes.filter((t, i) => i % step === 0 && t < duration - 0.5);
      if (slots.length >= count) break;
    }
    if (!slots.length || slots[0] > 0.05) slots.unshift(0);
    const stages = visibleCounts.map((visible, k) => ({
      time: slots[Math.min(k, slots.length - 1)] + (k >= slots.length ? (k - slots.length + 1) * 0.5 : 0),
      visible,
    }));
    // A punchline still lands on the drop, then any further lines follow on the beat.
    const first = stages.findIndex((st) => lines[st.visible - 1]?.block === 1);
    if (hasPunchline && revealTime != null && first > 0) {
      const after = beatTimes.filter((t) => t > revealTime + 0.2 && t < duration - 0.5);
      stages.slice(first).forEach((st, j) => {
        st.time = j === 0 ? revealTime : after[j - 1] ?? revealTime + j * 0.5;
      });
    }
    return stages;
  }
  if (hasPunchline && revealTime != null) {
    // Every setup line shows first; the blank line (tagged block 1) starts the punchline.
    const setupLines = lines.findIndex((l) => l.block === 1);
    return [{ time: 0, visible: Math.max(1, setupLines) }, { time: revealTime, visible: all }];
  }
  return [{ time: 0, visible: all }];
}

/**
 * @param quote {text, punchline?}
 * @param timing {revealTime, beatTimes, duration} relative to the edit
 */
export function buildOverlay(quote, style, timing = {}) {
  if (!quote || !quote.text?.trim()) return null;
  const blocks = [applyCase(quote.text.trim(), style.textCase)];
  const punchline = quote.punchline?.trim();
  if (punchline) blocks.push(applyCase(punchline, style.textCase));
  const layout = layoutText(blocks, style);
  const schedule = stageSchedule(layout.lines, { ...timing, animation: style.animation, hasPunchline: Boolean(punchline) });
  const stages = schedule.map(({ time, visible, words }) => ({ time, image: renderStage(layout, style, visible, words) }));
  const overlay = { stages, frame: { x: (CANVAS_W - layout.width) / 2, y: 0, w: layout.width, h: layout.height } };
  moveOverlay(overlay, style.y ?? POSITION_Y[style.position] ?? POSITION_Y.center);
  return overlay;
}

/** Re-centres the overlay at `yFraction` of the canvas height, kept inside the safe area. */
export function moveOverlay(overlay, yFraction) {
  const { frame } = overlay;
  const centered = CANVAS_H * yFraction - frame.h / 2;
  frame.y = Math.min(Math.max(SAFE_MARGIN, centered), Math.max(SAFE_MARGIN, CANVAS_H - SAFE_MARGIN - frame.h));
  return overlay;
}

export function overlayContains(overlay, x, y, slop = 40) {
  if (!overlay) return false;
  const { frame } = overlay;
  return x >= frame.x - slop && x <= frame.x + frame.w + slop && y >= frame.y - slop && y <= frame.y + frame.h + slop;
}

/** Times the text pops: stage changes, plus every downbeat for the pulse animation. */
export function pulseTimesFor(overlay, animation, downbeatTimes) {
  const stageTimes = (overlay?.stages ?? []).map((s) => s.time).filter((t) => t > 0);
  const times = animation === 'pulse' ? [...downbeatTimes, ...stageTimes] : stageTimes;
  return [...new Set(times)].sort((a, b) => a - b);
}

const PULSE_PEAK = 1.07, PULSE_DECAY = 0.18, POP_DURATION = 0.35;

export function textScale(t, animation, pulseTimes) {
  if (animation === 'popIn') {
    if (t >= POP_DURATION) return 1;
    const x = Math.max(0, t) / POP_DURATION - 1;
    return 0.6 + 0.4 * (1 + 2.70158 * x * x * x + 1.70158 * x * x); // ease-out-back
  }
  if (animation === 'pulse' || animation === 'lines') {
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
  const { frame, stages } = overlay;
  let stage = stages[0];
  for (const s of stages) if (s.time <= t) stage = s;
  const scale = textScale(t, animation, pulseTimes);
  ctx.save();
  ctx.globalAlpha = textOpacity(t, animation);
  ctx.translate(frame.x + frame.w / 2, frame.y + frame.h / 2);
  ctx.scale(scale, scale);
  ctx.drawImage(stage.image, -frame.w / 2, -frame.h / 2);
  ctx.restore();
}

/** Areas TikTok/Reels cover with their own UI (preview only). */
export function drawSafeZones(ctx) {
  ctx.save();
  ctx.fillStyle = 'rgba(255, 61, 135, 0.22)';
  ctx.strokeStyle = 'rgba(255, 61, 135, 0.8)';
  ctx.lineWidth = 3;
  ctx.setLineDash([14, 10]);
  const zones = [
    [0, 0, CANVAS_W, CANVAS_H * 0.08, 'top bar'],
    [CANVAS_W * 0.86, CANVAS_H * 0.38, CANVAS_W * 0.14, CANVAS_H * 0.42, 'buttons'],
    [0, CANVAS_H * 0.8, CANVAS_W, CANVAS_H * 0.2, 'caption & sound'],
  ];
  ctx.font = '600 30px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [x, y, w, h, label] of zones) {
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    if (w < h) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(label, 0, 0);
    } else {
      ctx.fillText(label, x + w / 2, y + h / 2);
    }
    ctx.restore();
  }
  ctx.restore();
}
