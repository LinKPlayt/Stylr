import { analyzeBeats, createTapTempo, downbeatTimes, gridAnalysis, prepareSamples } from './beat.js';
import * as drafts from './drafts.js';
import { Engine, decodeAudio, makeClickBuffer, unlockAudio } from './engine.js';
import { FX_OPTIONS } from './fx.js';
import { PACES, makePlan } from './planner.js';
import { AI_VIBES, CATEGORIES, generateCaption, generateQuotes, loadLibrary } from './quotes.js';
import {
  CANVAS_H, CANVAS_W, DEFAULT_STYLE, POSITION_Y, STYLE_OPTIONS,
  buildOverlay, moveOverlay, overlayContains, pulseTimesFor,
} from './text.js';

const MAX_CLIPS = 12;
const SETTING_OPTIONS = {
  fx: FX_OPTIONS,
  order: { shuffle: 'Mix it up', ordered: 'As added' },
  quality: { 1080: '1080p (best)', 720: '720p (faster)' },
};

const $ = (id) => document.getElementById(id);
const newSeed = () => Math.floor(Math.random() * 2 ** 31);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const formatTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const state = {
  length: 15,
  pace: 'steady',
  clips: [],
  sound: null, // { name, buffer, analysis, file }
  manualBpm: 120,
  musicStart: null, // null = auto (most energetic part)
  quote: null,
  style: { ...DEFAULT_STYLE },
  fx: 'zoom',
  order: 'shuffle',
  quality: '1080',
  seed: newSeed(),
  plan: null,
  overlay: null,
  category: null,
  aiVibe: 'funny',
  aiQuotes: [],
  saved: drafts.loadSavedQuotes(),
  exportFile: null,
  captions: null,
};

const engine = new Engine($('canvas'));
const pool = $('video-pool');
const tapTempo = createTapTempo();
const isEditor = () => document.querySelector('[data-screen="editor"]').classList.contains('active');

// ---------- helpers ----------

let toastTimer;
function toast(message) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3800);
}

function show(screen) {
  if (screen !== 'editor') engine.stop();
  $('toast').hidden = true;
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.dataset.screen === screen));
  if (screen === 'home') refreshResume();
  if (screen === 'clips') renderClips();
  if (screen === 'sound') renderSound();
  if (screen === 'quote') renderQuotes();
  if (screen === 'editor') { renderSoundPanel(); rebuild(); }
}

const nextFrame = () => new Promise((r) => setTimeout(r, 30));

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function setSegmented(bind, value) {
  document.querySelectorAll(`.segmented[data-bind="${bind}"] button`).forEach((b) => {
    b.classList.toggle('on', b.dataset.value === String(value));
  });
}

function syncControls() {
  setSegmented('length', state.length);
  setSegmented('pace', state.pace);
  document.querySelectorAll('select[data-style]').forEach((s) => { s.value = state.style[s.dataset.style]; });
  document.querySelectorAll('select[data-setting]').forEach((s) => { s.value = state[s.dataset.setting]; });
  $('text-size').value = state.style.size;
}

window.addEventListener('error', () => toast('Something went wrong. If it keeps happening, reload stylr.'));
window.addEventListener('unhandledrejection', () => toast('Something went wrong. If it keeps happening, reload stylr.'));

// ---------- drafts (autosave) ----------

let draftsEnabled = true;
let metaTimer;

function draftWarn(error) {
  if (!draftsEnabled) return;
  draftsEnabled = false;
  console.warn('Draft autosave disabled', error);
  toast('Autosave is off: your phone is low on storage for stylr.');
}

function saveMetaSoon() {
  clearTimeout(metaTimer);
  metaTimer = setTimeout(() => {
    if (!draftsEnabled || !state.clips.length) return;
    drafts.saveMeta({
      savedAt: Date.now(),
      clips: state.clips.map((c) => ({ id: c.id, name: c.name })),
      sound: state.sound ? { name: state.sound.name, analysis: state.sound.analysis } : null,
      settings: {
        length: state.length, pace: state.pace, manualBpm: state.manualBpm, musicStart: state.musicStart,
        style: state.style, fx: state.fx, order: state.order, quality: state.quality, seed: state.seed,
      },
      quote: state.quote,
    }).catch(draftWarn);
  }, 400);
}

function saveMedia(id, blob) {
  if (!draftsEnabled || !blob) return;
  drafts.requestPersistence();
  drafts.putMedia(id, blob).catch(draftWarn);
}

async function refreshResume() {
  try {
    const meta = await drafts.loadMeta();
    const button = $('resume');
    button.hidden = !meta?.clips?.length;
    if (meta?.clips?.length) button.textContent = `↩︎ Continue last edit (${meta.clips.length} clip${meta.clips.length > 1 ? 's' : ''})`;
  } catch {}
}

async function resumeDraft() {
  const button = $('resume');
  button.disabled = true;
  button.textContent = 'Loading your edit…';
  try {
    const meta = await drafts.loadMeta();
    resetEdit();
    for (const { id, name } of meta.clips) {
      const blob = await drafts.getMedia(id);
      if (!blob) continue;
      try { state.clips.push(await loadClip(blob, { id, name })); } catch {}
    }
    if (meta.sound) {
      const blob = await drafts.getMedia('sound');
      if (blob) {
        const buffer = await decodeAudio(await blob.arrayBuffer());
        state.sound = { name: meta.sound.name, analysis: meta.sound.analysis, buffer, file: blob };
      }
    }
    Object.assign(state, meta.settings ?? {});
    state.style = { ...DEFAULT_STYLE, ...(meta.settings?.style ?? {}) };
    state.quote = meta.quote ?? null;
    syncControls();
    if (!state.clips.length) throw new Error('no clips');
    show('editor');
  } catch {
    toast('Couldn’t restore your last edit. Start a new one?');
  }
  button.disabled = false;
  refreshResume();
}

// ---------- clips ----------

function makeVideo(url) {
  const el = document.createElement('video');
  el.muted = true;
  el.defaultMuted = true;
  el.playsInline = true;
  el.setAttribute('playsinline', '');
  el.setAttribute('muted', '');
  el.preload = 'auto';
  el.src = url;
  pool.appendChild(el);
  return el;
}

function once(el, event, timeout) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, timeout);
    const ok = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('error')); };
    const cleanup = () => {
      clearTimeout(timer);
      el.removeEventListener(event, ok);
      el.removeEventListener('error', fail);
    };
    el.addEventListener(event, ok);
    el.addEventListener('error', fail);
  });
}

async function grabThumbnail(el, time) {
  try {
    el.currentTime = time;
    await once(el, 'seeked', 4000);
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 320;
    const scale = Math.max(180 / el.videoWidth, 320 / el.videoHeight);
    const w = 180 / scale, h = 320 / scale;
    canvas.getContext('2d').drawImage(el, (el.videoWidth - w) / 2, (el.videoHeight - h) / 2, w, h, 0, 0, 180, 320);
    return canvas.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}

async function loadClip(file, { id = uid(), name = file.name ?? 'clip' } = {}) {
  const url = URL.createObjectURL(file);
  const el = makeVideo(url);
  try {
    const metadata = once(el, 'loadedmetadata', 20000);
    el.load();
    // iOS sometimes waits for playback before loading anything; a muted play nudges it.
    const nudge = setTimeout(() => el.play().then(() => el.pause()).catch(() => {}), 1200);
    await metadata;
    clearTimeout(nudge);
    if (!Number.isFinite(el.duration) || el.duration < 0.3) throw new Error('too short');
    const thumb = await grabThumbnail(el, Math.min(0.3, el.duration / 2));
    el.currentTime = 0;
    return { id, name, file, url, duration: el.duration, thumb, els: [el] };
  } catch (error) {
    el.remove();
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function addClips(files) {
  const list = [...files];
  for (let i = 0; i < list.length; i++) {
    if (state.clips.length >= MAX_CLIPS) {
      toast(`You can use up to ${MAX_CLIPS} clips per edit.`);
      break;
    }
    $('clip-status').textContent = `Importing ${i + 1} of ${list.length}…`;
    renderClips();
    try {
      const clip = await loadClip(list[i]);
      state.clips.push(clip);
      saveMedia(clip.id, clip.file);
    } catch {
      toast(`Couldn't open “${list[i].name}”. Try a different video.`);
    }
    renderClips();
  }
  $('clip-status').textContent = '';
  renderClips();
  saveMetaSoon();
}

function disposeClip(clip) {
  clip.els.forEach((el) => { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); });
  URL.revokeObjectURL(clip.url);
}

function removeClip(id) {
  const clip = state.clips.find((c) => c.id === id);
  if (!clip) return;
  disposeClip(clip);
  state.clips = state.clips.filter((c) => c.id !== id);
  if (draftsEnabled) drafts.deleteMedia(id).catch(() => {});
  renderClips();
  saveMetaSoon();
}

function renderClips() {
  const grid = $('clip-grid');
  grid.querySelectorAll('.clip').forEach((n) => n.remove());
  for (const clip of state.clips) {
    const tile = document.createElement('div');
    tile.className = 'clip';
    if (clip.thumb) tile.style.backgroundImage = `url(${clip.thumb})`;
    tile.innerHTML = `<span class="dur">${clip.duration.toFixed(1)}s</span><button class="remove" aria-label="Remove">✕</button>`;
    tile.querySelector('.remove').addEventListener('click', () => removeClip(clip.id));
    grid.appendChild(tile);
  }
  $('clips-next').disabled = state.clips.length === 0 || $('clip-status').textContent !== '';
}

// ---------- sound ----------

let analyzing = false;

async function importSound(file, name) {
  analyzing = true;
  renderSound();
  await nextFrame();
  try {
    const buffer = await decodeAudio(await file.arrayBuffer());
    renderSound('Finding the beat…');
    await nextFrame();
    const { samples, sampleRate } = prepareSamples(buffer);
    const analysis = analyzeBeats(samples, sampleRate);
    state.sound = { name, buffer, analysis, file };
    state.musicStart = null;
    saveMedia('sound', file);
    saveMetaSoon();
  } catch {
    toast('Couldn’t read the sound from that file. Try an MP3/M4A song or a different video.');
  }
  analyzing = false;
  renderSound();
}

function clearSound() {
  state.sound = null;
  state.musicStart = null;
  if (draftsEnabled) drafts.deleteMedia('sound').catch(() => {});
  saveMetaSoon();
}

function bpmControls(id) {
  return `<div class="bpm-row">
      <button class="stepper" data-bpm="-1">−</button>
      <span class="bpm" id="${id}">${state.manualBpm} BPM</span>
      <button class="stepper" data-bpm="1">+</button>
      <button class="small" data-tap>👆 Tap tempo</button>
    </div>`;
}

function wireBpm(container, labelId, onChange) {
  const set = (v) => {
    state.manualBpm = Math.min(200, Math.max(60, v));
    $(labelId).textContent = `${state.manualBpm} BPM`;
    saveMetaSoon();
    onChange?.();
  };
  container.querySelectorAll('[data-bpm]').forEach((b) => { b.onclick = () => set(state.manualBpm + Number(b.dataset.bpm)); });
  container.querySelector('[data-tap]').onclick = () => { const bpm = tapTempo(); if (bpm) set(bpm); };
}

function renderSound(message = 'Reading the sound…') {
  const status = $('sound-status');
  const fromVideo = state.sound?.name === 'Sound from video';
  $('opt-song').classList.toggle('selected', Boolean(state.sound) && !fromVideo);
  $('opt-video').classList.toggle('selected', fromVideo);
  $('opt-none').classList.toggle('selected', !state.sound && !analyzing);
  $('sound-next').disabled = analyzing;

  if (analyzing) {
    status.innerHTML = `<div><span class="spinner"></span><b>${message}</b></div>`;
  } else if (state.sound) {
    const { analysis, name } = state.sound;
    status.innerHTML = `<b>🎵 ${escapeHtml(name)}</b>
      <span class="muted">${Math.round(analysis.bpm)} BPM · ${analysis.beatTimes.length} beats found · ${Math.round(state.sound.buffer.duration)}s</span>
      <span class="muted">stylr starts at the most energetic part. You can change it in the editor.</span>`;
  } else {
    status.innerHTML = `<b>Beat grid</b>
      <span class="muted">Tap along to the sound you plan to use, or set the tempo. You'll hear a click in the preview (it's not in the export). When you post, line up the sound's first beat with the start of the video.</span>
      ${bpmControls('bpm-value')}`;
    wireBpm(status, 'bpm-value');
  }
}

/** Editor "Sound" tab: song start for songs, tempo for the beat grid. */
function renderSoundPanel() {
  const panel = $('sound-panel');
  if (state.sound) {
    const max = Math.max(0, state.sound.analysis.duration - state.length);
    const current = state.musicStart ?? state.plan?.musicStart ?? 0;
    panel.innerHTML = `<div class="sound-panel">
        <div class="row-label"><b>🎵 ${escapeHtml(state.sound.name)}</b><span>${Math.round(state.sound.analysis.bpm)} BPM</span></div>
        <div class="row-label"><span>Song starts at <b id="start-label">${formatTime(current)}</b>${state.musicStart == null ? ' (auto: best part)' : ''}</span></div>
        <input type="range" id="music-start" min="0" max="${max.toFixed(2)}" step="0.01" value="${Math.min(current, max).toFixed(2)}" ${max <= 0 ? 'disabled' : ''}>
        <button class="small" id="music-auto">✨ Auto: best part</button>
      </div>`;
    const slider = $('music-start');
    slider.oninput = () => { $('start-label').textContent = formatTime(Number(slider.value)); };
    slider.onchange = () => {
      // Snap to the nearest downbeat so cuts stay on the bar.
      const value = Number(slider.value);
      const downs = downbeatTimes(state.sound.analysis).filter((t) => t <= max + 0.01);
      state.musicStart = downs.length ? downs.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a)) : value;
      saveMetaSoon();
      rebuild();
    };
    $('music-auto').onclick = () => { state.musicStart = null; saveMetaSoon(); rebuild(); };
  } else {
    panel.innerHTML = `<div class="sound-panel">
        <div class="row-label"><b>No sound: beat grid</b><span>click plays in preview only</span></div>
        ${bpmControls('panel-bpm')}
      </div>`;
    wireBpm(panel, 'panel-bpm', () => rebuild());
  }
}

// ---------- quotes ----------

const isSaved = (quote) => state.saved.some((q) => q.text === quote.text && (q.punchline ?? '') === (quote.punchline ?? ''));

function toggleSaved(quote) {
  if (isSaved(quote)) state.saved = state.saved.filter((q) => !(q.text === quote.text && (q.punchline ?? '') === (quote.punchline ?? '')));
  else state.saved = [{ ...quote, id: `saved-${uid()}` }, ...state.saved];
  drafts.storeSavedQuotes(state.saved);
}

function quoteButton(quote, label) {
  const b = document.createElement('div');
  b.className = 'quote' + (state.quote?.text === quote.text && state.quote?.punchline === quote.punchline ? ' selected' : '');
  b.setAttribute('role', 'button');
  b.innerHTML = `<div class="text">${escapeHtml(quote.text)}</div>`
    + (quote.punchline ? `<div class="punch">${escapeHtml(quote.punchline)}</div>` : '')
    + `<div class="cat">${escapeHtml(label)}</div>`
    + `<button class="star${isSaved(quote) ? ' on' : ''}" aria-label="Save quote">${isSaved(quote) ? '★' : '☆'}</button>`;
  b.addEventListener('click', (e) => {
    if (e.target.closest('.star')) { toggleSaved(quote); renderQuotes(); return; }
    selectQuote(quote);
  });
  return b;
}

function selectQuote(quote) {
  state.quote = quote;
  saveMetaSoon();
  renderQuotes();
}

function renderChips(container, options, current, onPick, allLabel) {
  container.innerHTML = '';
  const entries = allLabel ? [[null, allLabel], ...Object.entries(options)] : Object.entries(options);
  for (const [value, label] of entries) {
    const chip = document.createElement('button');
    chip.className = 'chip' + (current === value ? ' on' : '');
    chip.textContent = label;
    chip.addEventListener('click', () => onPick(value));
    container.appendChild(chip);
  }
}

async function renderQuotes() {
  const library = await loadLibrary();
  renderChips($('categories'), CATEGORIES, state.category, (v) => { state.category = v; renderQuotes(); }, 'All');
  renderChips($('ai-vibes'), AI_VIBES, state.aiVibe, (v) => { state.aiVibe = v; renderQuotes(); });

  const list = $('quote-list');
  list.innerHTML = '';
  const source = state.category === 'saved' ? state.saved : library.filter((q) => !state.category || q.category === state.category);
  if (state.category === 'saved' && !source.length) {
    list.innerHTML = '<p class="muted center">Tap ☆ on any quote to save it here. Quotes you write are saved automatically.</p>';
  }
  source.forEach((q) => list.appendChild(quoteButton(q, CATEGORIES[q.category] ?? (q.category === 'custom' ? 'Yours' : q.category === 'ai' ? 'AI idea' : q.category))));

  const ai = $('ai-results');
  ai.innerHTML = '';
  state.aiQuotes.forEach((q) => ai.appendChild(quoteButton(q, 'AI idea')));

  $('own-card').classList.toggle('selected', state.quote?.category === 'custom');
  $('quote-next').disabled = !state.quote;
}

async function runAI() {
  const button = $('ai-go');
  button.disabled = true;
  button.textContent = 'Thinking…';
  try {
    state.aiQuotes = await generateQuotes(state.aiVibe, $('ai-topic').value);
  } catch (error) {
    const library = await loadLibrary();
    state.aiQuotes = [...library].sort(() => Math.random() - 0.5).slice(0, 5).map((q) => ({ ...q, id: `lib-${q.id}` }));
    toast(/slow down/i.test(error.message) ? error.message : 'AI ideas aren’t available right now, so here are some picks from the library.');
  }
  button.disabled = false;
  button.textContent = 'More ideas';
  renderQuotes();
}

// ---------- editor ----------

function effectiveAnalysis() {
  return state.sound ? state.sound.analysis : gridAnalysis(state.manualBpm, state.length + 2);
}

function overlayTiming() {
  const p = state.plan;
  return p ? { revealTime: p.revealTime, beatTimes: p.beatTimes, duration: p.duration } : {};
}

function refreshOverlay() {
  state.overlay = buildOverlay(state.quote, state.style, overlayTiming());
  engine.setOverlay(state.overlay, state.style.animation, pulseTimesFor(state.overlay, state.style.animation, state.plan?.downbeatTimes ?? []));
}

function renderTimeline() {
  const timeline = $('timeline');
  timeline.querySelectorAll('.tick').forEach((t) => t.remove());
  if (!state.plan) return;
  for (const seg of state.plan.segments.slice(1)) {
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.style.left = `${(seg.timelineStart / state.plan.duration) * 100}%`;
    timeline.appendChild(tick);
  }
  $('timeline-fill').style.width = '0%';
}

let buildToken = 0;
async function rebuild({ autoplay = false } = {}) {
  if (!state.clips.length) return;
  const token = ++buildToken;
  const wasPlaying = engine.playing || autoplay;
  // A single clip gets a twin <video> so the next shot can load while the current one plays.
  if (state.clips.length === 1 && state.clips[0].els.length === 1) {
    state.clips[0].els.push(makeVideo(state.clips[0].url));
  }
  if (state.sound && state.musicStart != null && state.musicStart > state.sound.analysis.duration - 1) state.musicStart = null;
  try {
    state.plan = makePlan({
      clips: state.clips.map((c) => ({ id: c.id, duration: c.duration })),
      analysis: effectiveAnalysis(),
      targetLength: state.length,
      beatsPerCut: PACES[state.pace].beatsPerCut,
      seed: state.seed,
      musicStart: state.sound ? state.musicStart ?? undefined : undefined,
      ordered: state.order === 'ordered',
    });
  } catch (error) {
    toast(error.message);
    return;
  }
  state.overlay = buildOverlay(state.quote, state.style, overlayTiming());
  engine.setResolution(Number(state.quality));
  engine.configure({
    plan: state.plan,
    clips: state.clips,
    audioBuffer: state.sound?.buffer ?? null,
    clickBuffer: state.sound ? null : makeClickBuffer(state.plan),
    overlay: state.overlay,
    animation: state.style.animation,
    pulseTimes: pulseTimesFor(state.overlay, state.style.animation, state.plan.downbeatTimes),
    fx: state.fx,
  });
  $('edit-info').textContent = `${state.plan.segments.length} cuts · ${state.plan.duration.toFixed(1)}s`;
  renderTimeline();
  if (state.sound) renderSoundPanel();
  saveMetaSoon();
  if (token !== buildToken) return;
  if (wasPlaying) await startPlayback();
  else await engine.showStill(0);
}

const unlocked = new WeakSet();
function unlockVideos() {
  // Starting each clip once inside a tap lets iOS play it later from code.
  for (const clip of state.clips) {
    for (const el of clip.els) {
      if (unlocked.has(el)) continue;
      unlocked.add(el);
      const p = el.play();
      if (p) p.then(() => el.pause()).catch(() => {});
    }
  }
}

async function startPlayback() {
  unlockVideos();
  await unlockAudio();
  engine.play({ loop: true });
}

engine.onStateChange = (playing) => { $('play-overlay').hidden = playing; };
engine.onTime = (t) => { if (state.plan) $('timeline-fill').style.width = `${Math.min(100, (t / state.plan.duration) * 100)}%`; };

// Drag the text to move it; a tap (no drag) plays/pauses.
(() => {
  const canvas = $('canvas');
  let drag = null;
  const toCanvas = (e) => {
    const r = canvas.getBoundingClientRect();
    const w = Math.min(r.width, (r.height * 9) / 16), h = (w * 16) / 9; // object-fit: contain
    return { x: ((e.clientX - r.left - (r.width - w) / 2) / w) * CANVAS_W, y: ((e.clientY - r.top - (r.height - h) / 2) / h) * CANVAS_H };
  };
  canvas.addEventListener('pointerdown', (e) => {
    const p = toCanvas(e);
    drag = { startY: e.clientY, startX: e.clientX, onText: overlayContains(state.overlay, p.x, p.y), moved: false, offset: 0 };
    if (drag.onText) drag.offset = p.y - (state.overlay.frame.y + state.overlay.frame.h / 2);
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 6) drag.moved = true;
    if (drag.moved && drag.onText && state.overlay) {
      const y = Math.min(0.9, Math.max(0.1, (toCanvas(e).y - drag.offset) / CANVAS_H));
      state.style.y = y;
      state.style.position = 'custom';
      moveOverlay(state.overlay, y);
      engine.redraw();
    }
  });
  const end = () => {
    if (!drag) return;
    if (!drag.moved) { if (engine.playing) engine.stop(); else startPlayback(); }
    else if (drag.onText) { syncControls(); saveMetaSoon(); }
    drag = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', () => { drag = null; });
})();

// ---------- export ----------

let wakeLock = null;

async function exportVideo() {
  engine.stop();
  $('export-sheet').hidden = false;
  $('export-progress').hidden = false;
  $('export-done').hidden = true;
  $('export-error').hidden = true;
  $('export-bar').style.width = '0%';
  $('export-pct').textContent = '0%';

  unlockVideos();
  await unlockAudio();
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    await engine.showStill(0);
    const blob = await engine.record({
      onProgress: (p) => {
        const pct = Math.min(100, Math.round(p * 100));
        $('export-bar').style.width = `${pct}%`;
        $('export-pct').textContent = `${pct}%`;
      },
    });
    const ext = blob.type.includes('webm') ? 'webm' : 'mp4';
    state.exportFile = new File([blob], `stylr-${Date.now()}.${ext}`, { type: blob.type || 'video/mp4' });
    const link = $('download');
    if (link.href) URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(state.exportFile);
    link.download = state.exportFile.name;
    $('export-progress').hidden = true;
    $('export-done').hidden = false;
    loadCaptions();
  } catch (error) {
    $('export-progress').hidden = true;
    $('export-error').hidden = false;
    $('export-error-text').textContent = error.message || 'Something went wrong while rendering.';
  } finally {
    try { await wakeLock?.release(); } catch {}
    wakeLock = null;
  }
}

async function loadCaptions() {
  const list = $('caption-list');
  list.innerHTML = '<p class="muted"><span class="spinner"></span>Writing captions…</p>';
  state.captions = await generateCaption(state.quote);
  const tags = state.captions.hashtags.join(' ');
  list.innerHTML = '';
  for (const caption of state.captions.captions) {
    const b = document.createElement('button');
    b.className = 'caption';
    b.innerHTML = `${escapeHtml(caption)}<small>${escapeHtml(tags)}</small>`;
    b.addEventListener('click', async () => {
      const text = `${caption}\n\n${tags}`;
      try {
        await navigator.clipboard.writeText(text);
        list.querySelectorAll('.caption').forEach((c) => c.classList.remove('copied'));
        b.classList.add('copied');
        toast('Caption copied. Paste it when you post!');
      } catch {
        toast('Couldn’t copy automatically. Press and hold the caption to copy it.');
      }
    });
    list.appendChild(b);
  }
}

async function shareExport() {
  const file = state.exportFile;
  if (!file) return;
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'stylr edit' });
    } catch (error) {
      if (error.name !== 'AbortError') toast('Sharing failed. Use “Download file” instead.');
    }
  } else {
    $('download').click();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    engine.cancelRecording();
    engine.stop();
  }
});

// ---------- wiring ----------

function resetEdit() {
  for (const clip of state.clips) disposeClip(clip);
  Object.assign(state, {
    clips: [], sound: null, quote: null, plan: null, overlay: null, musicStart: null,
    seed: newSeed(), aiQuotes: [], exportFile: null, captions: null,
  });
}

document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));

document.querySelectorAll('.segmented').forEach((group) => {
  group.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const bind = group.dataset.bind;
    state[bind] = bind === 'length' ? Number(button.dataset.value) : button.dataset.value;
    setSegmented(bind, state[bind]);
    saveMetaSoon();
    if (isEditor()) rebuild();
  });
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t === tab));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.dataset.panel !== tab.dataset.tab; });
  });
});

document.querySelectorAll('select[data-style]').forEach((select) => {
  const key = select.dataset.style;
  select.innerHTML = Object.entries(STYLE_OPTIONS[key]).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  select.value = state.style[key];
  select.addEventListener('change', () => {
    state.style[key] = select.value;
    if (key === 'position' && POSITION_Y[select.value]) state.style.y = POSITION_Y[select.value];
    refreshOverlay();
    saveMetaSoon();
  });
});

document.querySelectorAll('select[data-setting]').forEach((select) => {
  const key = select.dataset.setting;
  select.innerHTML = Object.entries(SETTING_OPTIONS[key]).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  select.value = state[key];
  select.addEventListener('change', () => {
    state[key] = select.value;
    saveMetaSoon();
    if (key === 'fx') engine.setOptions({ fx: state.fx });
    else if (key === 'order') rebuild();
    else if (key === 'quality') { engine.setResolution(Number(state.quality)); if (!engine.playing) engine.showStill(engine.stillTime ?? 0); }
  });
});

let sizeFrame = 0;
$('text-size').addEventListener('input', (e) => {
  state.style.size = Number(e.target.value);
  cancelAnimationFrame(sizeFrame);
  sizeFrame = requestAnimationFrame(() => { refreshOverlay(); saveMetaSoon(); });
});
$('guides').addEventListener('change', (e) => engine.setOptions({ showGuides: e.target.checked }));

$('start').addEventListener('click', () => {
  resetEdit();
  drafts.clearDraft().catch(() => {});
  show('clips');
});
$('resume').addEventListener('click', resumeDraft);

$('clip-input').addEventListener('change', async (e) => {
  const files = e.target.files;
  if (files?.length) await addClips(files);
  e.target.value = '';
});
$('clips-next').addEventListener('click', () => show(state.plan ? 'editor' : 'sound'));

$('song-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) importSound(file, file.name.replace(/\.[^.]+$/, ''));
  e.target.value = '';
});
$('sound-video-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) importSound(file, 'Sound from video');
  e.target.value = '';
});
$('opt-none').addEventListener('click', () => { clearSound(); renderSound(); });
$('sound-next').addEventListener('click', () => show('quote'));

$('own-text').addEventListener('input', () => { $('own-use').disabled = !$('own-text').value.trim(); });
$('own-use').addEventListener('click', () => {
  const text = $('own-text').value.trim();
  const punchline = $('own-punch').value.trim();
  if (!text) return;
  const quote = { id: uid(), text, punchline: punchline || undefined, category: 'custom' };
  if (!isSaved(quote)) toggleSaved(quote); // your own lines are kept under ★ Saved
  selectQuote(quote);
  document.activeElement?.blur();
});
$('ai-go').addEventListener('click', runAI);
$('surprise').addEventListener('click', async () => {
  const library = await loadLibrary();
  const choices = library.filter((q) => !state.category || state.category === 'saved' || q.category === state.category);
  selectQuote(choices[Math.floor(Math.random() * choices.length)]);
});
$('quote-next').addEventListener('click', () => show('editor'));
$('quote-skip').addEventListener('click', () => { state.quote = null; saveMetaSoon(); show('editor'); });

$('remix').addEventListener('click', () => { state.seed = newSeed(); rebuild(); });
$('export').addEventListener('click', exportVideo);

$('share').addEventListener('click', shareExport);
$('caption-more').addEventListener('click', loadCaptions);
$('keep-editing').addEventListener('click', () => { $('export-sheet').hidden = true; engine.showStill(0); });
$('export-close').addEventListener('click', () => { $('export-sheet').hidden = true; engine.showStill(0); });
$('new-edit').addEventListener('click', () => { $('export-sheet').hidden = true; show('home'); });

// Install hint for Safari users who haven't added stylr to their home screen yet.
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!standalone && /iPhone|iPad|iPod/.test(navigator.userAgent)) $('install-hint').hidden = false;

syncControls();
refreshResume();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// Exposed for debugging and automated smoke tests.
window.stylr = { state, engine };
