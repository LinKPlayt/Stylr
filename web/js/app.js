import { analyzeBeats, createTapTempo, gridAnalysis, prepareSamples } from './beat.js';
import { Engine, decodeAudio, unlockAudio } from './engine.js';
import { PACES, makePlan } from './planner.js';
import { AI_VIBES, CATEGORIES, generateQuotes, loadLibrary } from './quotes.js';
import { STYLE_OPTIONS, buildOverlay } from './text.js';

const MAX_CLIPS = 12;
const $ = (id) => document.getElementById(id);
const newSeed = () => Math.floor(Math.random() * 2 ** 31);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

const state = {
  length: 15,
  pace: 'steady',
  clips: [],
  sound: null, // { name, buffer, analysis }
  manualBpm: 120,
  quote: null,
  style: { look: 'outline', font: 'heavy', position: 'center', animation: 'pulse' },
  seed: newSeed(),
  plan: null,
  overlay: null,
  category: null,
  aiVibe: 'funny',
  aiQuotes: [],
  exportFile: null,
};

const engine = new Engine($('canvas'));
const pool = $('video-pool');
const tapTempo = createTapTempo();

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
  if (screen === 'clips') renderClips();
  if (screen === 'sound') renderSound();
  if (screen === 'quote') renderQuotes();
  if (screen === 'editor') rebuild();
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
    const ctx = canvas.getContext('2d');
    const scale = Math.max(180 / el.videoWidth, 320 / el.videoHeight);
    const w = 180 / scale, h = 320 / scale;
    ctx.drawImage(el, (el.videoWidth - w) / 2, (el.videoHeight - h) / 2, w, h, 0, 0, 180, 320);
    return canvas.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}

async function loadClip(file) {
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
    return { id: uid(), name: file.name, url, duration: el.duration, thumb, els: [el] };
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
    try {
      state.clips.push(await loadClip(list[i]));
      renderClips();
    } catch {
      toast(`Couldn't open “${list[i].name}”. Try a different video.`);
    }
  }
  $('clip-status').textContent = '';
  renderClips();
}

function removeClip(id) {
  const clip = state.clips.find((c) => c.id === id);
  if (!clip) return;
  clip.els.forEach((el) => { el.pause(); el.removeAttribute('src'); el.load(); el.remove(); });
  URL.revokeObjectURL(clip.url);
  state.clips = state.clips.filter((c) => c.id !== id);
  renderClips();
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
    state.sound = { name, buffer, analysis };
  } catch {
    toast('Couldn’t read the sound from that file. Try an MP3/M4A song or a different video.');
  }
  analyzing = false;
  renderSound();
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
      <span class="muted">${Math.round(analysis.bpm)} BPM · ${analysis.beatTimes.length} beats found · ${Math.round(state.sound.buffer.duration)}s</span>`;
  } else {
    status.innerHTML = `<b>Beat grid</b>
      <span class="muted">Tap along to the sound you plan to use, or set the tempo. When you post, line up the sound's first beat with the start of the video.</span>
      <div class="bpm-row">
        <button class="stepper" id="bpm-down">−</button>
        <span class="bpm" id="bpm-value">${state.manualBpm} BPM</span>
        <button class="stepper" id="bpm-up">+</button>
        <button class="small" id="tap">👆 Tap tempo</button>
      </div>`;
    const setBpm = (v) => { state.manualBpm = Math.min(200, Math.max(60, v)); $('bpm-value').textContent = `${state.manualBpm} BPM`; };
    $('bpm-down').onclick = () => setBpm(state.manualBpm - 1);
    $('bpm-up').onclick = () => setBpm(state.manualBpm + 1);
    $('tap').onclick = () => { const bpm = tapTempo(); if (bpm) setBpm(bpm); };
  }
}

// ---------- quotes ----------

function quoteButton(quote, label) {
  const b = document.createElement('button');
  b.className = 'quote' + (state.quote?.id === quote.id ? ' selected' : '');
  b.innerHTML = `<div class="text">${escapeHtml(quote.text)}</div>`
    + (quote.punchline ? `<div class="punch">${escapeHtml(quote.punchline)}</div>` : '')
    + `<div class="cat">${escapeHtml(label)}</div>`;
  b.addEventListener('click', () => selectQuote(quote));
  return b;
}

function selectQuote(quote) {
  state.quote = quote;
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
  library
    .filter((q) => !state.category || q.category === state.category)
    .forEach((q) => list.appendChild(quoteButton(q, CATEGORIES[q.category] ?? q.category)));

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
  } catch {
    // Free tier exhausted or AI not set up: fall back to the built-in library.
    const library = await loadLibrary();
    state.aiQuotes = [...library].sort(() => Math.random() - 0.5).slice(0, 5).map((q) => ({ ...q, id: `lib-${q.id}` }));
    toast('AI ideas aren’t available right now, so here are some picks from the library.');
  }
  button.disabled = false;
  button.textContent = 'More ideas';
  renderQuotes();
}

// ---------- editor ----------

function effectiveAnalysis() {
  return state.sound ? state.sound.analysis : gridAnalysis(state.manualBpm, state.length + 2);
}

function pulseTimes() {
  const times = [...(state.plan?.downbeatTimes ?? [])];
  if (state.overlay?.revealTime != null) times.push(state.overlay.revealTime);
  return times.sort((a, b) => a - b);
}

function refreshOverlay() {
  state.overlay = buildOverlay(state.quote, state.style, state.plan?.revealTime ?? null);
  engine.setOverlay(state.overlay, state.style.animation, pulseTimes());
}

async function rebuild({ autoplay = false } = {}) {
  if (!state.clips.length) return;
  const wasPlaying = engine.playing || autoplay;
  // A single clip gets a twin <video> so the next shot can load while the current one plays.
  if (state.clips.length === 1 && state.clips[0].els.length === 1) {
    state.clips[0].els.push(makeVideo(state.clips[0].url));
  }
  try {
    state.plan = makePlan({
      clips: state.clips.map((c) => ({ id: c.id, duration: c.duration })),
      analysis: effectiveAnalysis(),
      targetLength: state.length,
      beatsPerCut: PACES[state.pace].beatsPerCut,
      seed: state.seed,
    });
  } catch (error) {
    toast(error.message);
    return;
  }
  state.overlay = buildOverlay(state.quote, state.style, state.plan.revealTime);
  engine.configure({
    plan: state.plan,
    clips: state.clips,
    audioBuffer: state.sound?.buffer ?? null,
    overlay: state.overlay,
    animation: state.style.animation,
    pulseTimes: pulseTimes(),
  });
  $('edit-info').textContent = `${state.plan.segments.length} cuts · ${state.plan.duration.toFixed(1)}s`;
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

// ---------- export ----------

let wakeLock = null;

async function exportVideo() {
  engine.stop();
  const sheet = $('export-sheet');
  sheet.hidden = false;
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
  } catch (error) {
    $('export-progress').hidden = true;
    $('export-error').hidden = false;
    $('export-error-text').textContent = error.message || 'Something went wrong while rendering.';
  } finally {
    try { await wakeLock?.release(); } catch {}
    wakeLock = null;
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

document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => show(b.dataset.go)));

document.querySelectorAll('.segmented').forEach((group) => {
  group.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const bind = group.dataset.bind;
    state[bind] = bind === 'length' ? Number(button.dataset.value) : button.dataset.value;
    setSegmented(bind, state[bind]);
    if (document.querySelector('[data-screen="editor"]').classList.contains('active')) rebuild();
  });
});

document.querySelectorAll('select[data-style]').forEach((select) => {
  const key = select.dataset.style;
  select.innerHTML = Object.entries(STYLE_OPTIONS[key])
    .map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  select.value = state.style[key];
  select.addEventListener('change', () => {
    state.style[key] = select.value;
    refreshOverlay();
  });
});

$('start').addEventListener('click', () => {
  for (const clip of [...state.clips]) removeClip(clip.id);
  Object.assign(state, { sound: null, quote: null, plan: null, overlay: null, seed: newSeed(), aiQuotes: [] });
  show('clips');
});

$('clip-input').addEventListener('change', async (e) => {
  const files = e.target.files;
  if (files?.length) await addClips(files);
  e.target.value = '';
});
$('clips-next').addEventListener('click', () => show('sound'));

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
$('opt-none').addEventListener('click', () => { state.sound = null; renderSound(); });
$('sound-next').addEventListener('click', () => show('quote'));

$('own-text').addEventListener('input', () => { $('own-use').disabled = !$('own-text').value.trim(); });
$('own-use').addEventListener('click', () => {
  const text = $('own-text').value.trim();
  const punchline = $('own-punch').value.trim();
  if (!text) return;
  selectQuote({ id: uid(), text, punchline: punchline || undefined, category: 'custom' });
  document.activeElement?.blur();
});
$('ai-go').addEventListener('click', runAI);
$('surprise').addEventListener('click', async () => {
  const library = await loadLibrary();
  const choices = library.filter((q) => !state.category || q.category === state.category);
  selectQuote(choices[Math.floor(Math.random() * choices.length)]);
});
$('quote-next').addEventListener('click', () => show('editor'));

$('play-overlay').addEventListener('click', startPlayback);
$('canvas').addEventListener('click', () => { if (engine.playing) engine.stop(); else startPlayback(); });
$('remix').addEventListener('click', () => { state.seed = newSeed(); rebuild(); });
$('export').addEventListener('click', exportVideo);

$('share').addEventListener('click', shareExport);
$('keep-editing').addEventListener('click', () => { $('export-sheet').hidden = true; engine.showStill(0); });
$('export-close').addEventListener('click', () => { $('export-sheet').hidden = true; engine.showStill(0); });
$('new-edit').addEventListener('click', () => { $('export-sheet').hidden = true; show('home'); });

// Install hint for Safari users who haven't added stylr to their home screen yet.
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!standalone && /iPhone|iPad|iPod/.test(navigator.userAgent)) $('install-hint').hidden = false;

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// Expose for debugging / automated smoke tests.
window.stylr = { state, engine };
