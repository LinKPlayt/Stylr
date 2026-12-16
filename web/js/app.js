import { LOOP_TARGET, extendAnalysis, loopChannels, loopRegion, needsLoop } from './audio.js';
import { analyzeBeats, createTapTempo, downbeatTimes, gridAnalysis, prepareSamples, retime } from './beat.js';
import * as drafts from './drafts.js';
import { Engine, audioContext, decodeAudio, makeClickBuffer, unlockAudio } from './engine.js';
import { FX_OPTIONS } from './fx.js';
import { LOOK_OPTIONS } from './looks.js';
import { APP_VERSION } from './version.js';
import { PHOTO_SECONDS, cloneVideo, disposeVideo, dropWorkerMedia, grabThumbnail, isImageFile, loadPhoto, loadVideo } from './media.js';
import { MAX_SOUND_BYTES, SOUND_ACCEPT, fetchPreview, searchSongs, stopPreview, togglePreview } from './music.js';
import { PACES, curveMean, makePlan, momentCurves, pickFor, segmentIndexAt, shotKey } from './planner.js';
import { TRANSITION_OPTIONS } from './transitions.js';
import { AI_VIBES, CATEGORIES, generateCaption, generateQuotes, loadLibrary } from './quotes.js';
import {
  CANVAS_H, CANVAS_W, DEFAULT_STYLE, POSITION_Y, STYLE_OPTIONS,
  buildOverlay, moveOverlay, overlayContains, pulseTimesFor,
} from './text.js';

const MAX_CLIPS = 20; // photos are light; videos are capped lower (iOS decoder limits)
const MAX_VIDEOS = 12;
// The preview renders at 720 wide (smooth on older iPhones); exports use the chosen quality.
const PREVIEW_WIDTH = 720;
const SETTING_OPTIONS = {
  fx: FX_OPTIONS,
  transitions: TRANSITION_OPTIONS,
  look: LOOK_OPTIONS,
  order: { shuffle: 'Mix it up', ordered: 'As added' },
  quality: { 1080: '1080p (best)', '1080-60': '1080p · 60 fps (smoothest)', 720: '720p (lighter)' },
  exportAudio: { song: 'Include the song', none: 'Leave it out (add it in TikTok)' },
};

// One-tap looks: cut speed, beat effect, filter and text style together.
const VIBES = {
  clean: { label: '✨ Clean', pace: 'auto', transitions: 'auto', fx: 'zoom', look: 'natural', style: { look: 'outline', font: 'heavy', color: 'white', textCase: 'asis', animation: 'pulse' } },
  hype: { label: '⚡ Hype', pace: 'hype', transitions: 'smooth', fx: 'shake', look: 'vivid', style: { look: 'outline', font: 'heavy', color: 'yellow', textCase: 'upper', animation: 'pulse' } },
  aesthetic: { label: '🌸 Aesthetic', pace: 'chill', transitions: 'soft', fx: 'none', look: 'film', style: { look: 'shadow', font: 'serif', color: 'white', textCase: 'lower', animation: 'words' } },
  golden: { label: '🌅 Golden hour', pace: 'auto', transitions: 'auto', fx: 'zoom', look: 'golden', style: { look: 'shadow', font: 'rounded', color: 'white', textCase: 'asis', animation: 'lines' } },
  moody: { label: '🖤 Moody', pace: 'steady', transitions: 'soft', fx: 'flash', look: 'moody', style: { look: 'boxed', font: 'typewriter', color: 'black', textCase: 'lower', animation: 'words' } },
  vintage: { label: '🎞️ Vintage', pace: 'steady', transitions: 'cuts', fx: 'none', look: 'bw', style: { look: 'boxed', font: 'typewriter', color: 'white', textCase: 'lower', animation: 'popIn' } },
};
const BEAT_FIXES = { half: '½ speed', double: '2× speed', shift: 'Shift ½ beat', bar: 'Move the “1”' };

const $ = (id) => document.getElementById(id);
const newSeed = () => Math.floor(Math.random() * 2 ** 31);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);
const formatTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const state = {
  length: 15,
  pace: 'auto', // cuts follow the song's energy
  clips: [],
  sound: null, // { name, artist, artwork, kind, buffer, analysis, baseAnalysis, file }
  songResults: [],
  fullResults: [], // full-length songs (Audius)
  playingPreview: null,
  manualBpm: 120,
  musicStart: null, // null = auto (most energetic part)
  quote: null,
  style: { ...DEFAULT_STYLE },
  transitions: 'auto', // smart transitions on phrases, drops and quiet parts
  fx: 'zoom',
  look: 'natural',
  order: 'shuffle',
  quality: '1080',
  exportAudio: 'song', // 'none': export silent, add the official sound in TikTok/Reels
  seed: newSeed(),
  seedHistory: [], // earlier remixes, for Undo
  plan: null,
  overlay: null,
  category: null,
  aiVibe: 'funny',
  aiQuotes: [],
  saved: drafts.loadSavedQuotes(),
  exportFile: null,
  captions: null,
  shots: {}, // shots you picked yourself: shotKey(start) -> { clipId, sourceStart }
};

const engine = new Engine($('canvas'));
// Picture/sound delay of this phone's video recorder, measured once (see Engine.calibrate).
const SYNC_KEY = 'stylr.exportSync';
const loadSync = () => { try { const v = JSON.parse(localStorage.getItem(SYNC_KEY)); return v?.ua === navigator.userAgent ? v.lead : null; } catch { return null; } };
let measuredLead = loadSync();
if (measuredLead != null) engine.exportLead = measuredLead;
const pool = $('video-pool');
const tapTempo = createTapTempo();
const isEditor = () => document.querySelector('[data-screen="editor"]').classList.contains('active');

// ---------- helpers ----------

let toastTimer;
/** @param {{label: string, run: () => void}} [action]  a button in the toast (e.g. Undo) */
function toast(message, action) {
  const el = $('toast');
  el.textContent = message;
  if (action) {
    const b = document.createElement('button');
    b.className = 'link toast-action';
    b.textContent = action.label;
    b.addEventListener('click', () => { el.hidden = true; action.run(); });
    el.append(' ', b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 6000 : 3800);
}

function show(screen) {
  if (screen !== 'editor') engine.stop();
  if (screen !== 'sound') stopPreview();
  $('toast').hidden = true;
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.dataset.screen === screen));
  if (screen === 'home') refreshResume();
  if (screen === 'clips') renderClips();
  if (screen === 'sound') renderSound();
  if (screen === 'quote') renderQuotes();
  if (screen === 'editor') {
    state.visitedEditor = true;
    renderSoundPanel();
    renderUndo();
    rebuild();
    setTimeout(() => loadExporter().catch(() => {}), 1500); // ready by the time Export is tapped
  }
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
  renderVibes();
  setSegmented('length', state.length);
  setSegmented('pace', state.pace);
  document.querySelectorAll('select[data-style]').forEach((s) => { s.value = state.style[s.dataset.style]; });
  document.querySelectorAll('select[data-setting]').forEach((s) => { s.value = state[s.dataset.setting]; });
  $('text-size').value = state.style.size;
}

// Only our own failures (not browser extensions or harmless media aborts) show a message.
window.addEventListener('error', (e) => {
  if (e.filename && !e.filename.startsWith(location.origin)) return;
  console.error(e.error ?? e.message);
  toast('Something went wrong. If it keeps happening, reload stylr.');
});
window.addEventListener('unhandledrejection', (e) => {
  if (['AbortError', 'NotAllowedError', 'NotSupportedError'].includes(e.reason?.name)) return;
  console.error(e.reason);
  toast('Something went wrong. If it keeps happening, reload stylr.');
});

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
  renderVibes();
  clearTimeout(metaTimer);
  metaTimer = setTimeout(saveMetaNow, 400);
}

/** Writes the draft right away (e.g. before an update reloads the app). */
function saveMetaNow() {
  clearTimeout(metaTimer);
  if (!draftsEnabled || !state.clips.length) return Promise.resolve();
  return drafts.saveMeta({
    savedAt: Date.now(),
    clips: state.clips.map((c) => ({ id: c.id, name: c.name, start: c.start, end: c.end, moments: c.moments ?? undefined })),
    sound: state.sound ? {
      name: state.sound.name, artist: state.sound.artist, artwork: state.sound.artwork, kind: state.sound.kind,
      id: state.sound.id, clipId: state.sound.clipId, full: Boolean(state.sound.full), baseAnalysis: state.sound.baseAnalysis, beatFixes: state.sound.beatFixes ?? [],
      aiOff: Boolean(state.sound.ai?.off),
    } : null,
    settings: {
      length: state.length, pace: state.pace, manualBpm: state.manualBpm, musicStart: state.musicStart,
      style: state.style, transitions: state.transitions, fx: state.fx, look: state.look, order: state.order, quality: state.quality, exportAudio: state.exportAudio, seed: state.seed,
      shots: state.shots,
    },
    quote: state.quote,
  }).catch(draftWarn);
}

let mediaWarned = false;
const pendingMedia = new Set(); // autosaves still being written
function saveMedia(id, blob) {
  if (!draftsEnabled || !blob) return;
  drafts.requestPersistence();
  const write = drafts.putMedia(id, blob);
  pendingMedia.add(write);
  write.finally(() => pendingMedia.delete(write)).catch(() => {});
  write.catch((error) => {
    // Out of space turns autosave off; anything else only skips this one item.
    if (error?.name === 'QuotaExceededError') { draftWarn(error); return; }
    console.warn('autosave skipped', id, error);
    if (!mediaWarned) { mediaWarned = true; toast('One item couldn’t be autosaved. Your edit still works.'); }
  });
}

async function refreshResume() {
  try {
    const meta = await drafts.loadMeta();
    const button = $('resume');
    button.hidden = !meta?.clips?.length;
    if (meta?.clips?.length) button.textContent = `↩︎ Continue last edit (${meta.clips.length} clip${meta.clips.length > 1 ? 's' : ''})`;
  } catch {}
}

async function resumeDraft({ screen = 'editor' } = {}) {
  const button = $('resume');
  button.disabled = true;
  button.textContent = 'Loading your edit…';
  try {
    const meta = await drafts.loadMeta();
    resetEdit();
    for (const { id, name, start, end, moments } of meta.clips) {
      const blob = await drafts.getMedia(id);
      if (!blob) continue;
      try {
        const clip = await loadClip(blob, { id, name });
        if (!clip.photo && Number.isFinite(start) && Number.isFinite(end) && end - start >= MIN_TRIM) Object.assign(clip, { start, end });
        if (moments?.step > 0) clip.moments = moments;
        state.clips.push(clip);
        findMoments(clip); // saved before it was measured (or by an older version)
      } catch {}
    }
    if (meta.sound) {
      const blob = await drafts.getMedia('sound');
      const baseAnalysis = meta.sound.baseAnalysis ?? meta.sound.analysis;
      if (blob && baseAnalysis) {
        const decoded = await decodeAudio(await blob.arrayBuffer());
        const { buffer, analysis } = finishSound(decoded, baseAnalysis);
        const beatFixes = meta.sound.beatFixes ?? [];
        const { aiOff, ...saved } = meta.sound;
        state.sound = {
          ...saved, kind: meta.sound.kind ?? 'file', baseAnalysis, buffer, file: blob,
          unfixed: analysis, beatFixes, analysis: beatFixes.reduce(retime, analysis),
          ai: baseAnalysis.neural ? { done: true } : aiOff ? { off: true } : null,
        };
        // Saved before the AI check finished (or by an older version): check it now.
        if (!state.sound.ai) aiCheck(state.sound, decoded);
      }
    }
    Object.assign(state, meta.settings ?? {});
    state.style = { ...DEFAULT_STYLE, ...(meta.settings?.style ?? {}) };
    state.shots = meta.settings?.shots && typeof meta.settings.shots === 'object' ? meta.settings.shots : {};
    state.quote = meta.quote ?? null;
    syncControls();
    if (!state.clips.length) throw new Error('no clips');
    show(['clips', 'sound', 'quote', 'editor'].includes(screen) ? screen : 'editor');
  } catch {
    toast('Couldn’t restore your last edit. Start a new one?');
  }
  button.disabled = false;
  refreshResume();
}

// ---------- best moments ----------
// Each video is measured in the background after import (moments.js), so the edit can use its
// best footage. An edit planned before its clips are measured gets their best moments once
// they are (same cuts, better footage).
let momentsModule = null;
const loadMoments = () => (momentsModule ??= import('./moments.js').catch((error) => { momentsModule = null; throw error; }));
let momentsQueue = Promise.resolve();
let momentsPending = 0;
let momentsFound = false;
let momentsAfterExport = false;

function findMoments(clip) {
  if (clip.photo || clip.moments !== undefined || clip.measuring) return;
  clip.measuring = true;
  momentsPending++;
  const live = () => state.clips.includes(clip) || removed?.clip === clip;
  momentsQueue = momentsQueue.then(async () => {
    if (!live()) return;
    try {
      const mod = await loadMoments();
      if (exporting) mod.pauseMoments(true);
      const found = await mod.analyzeClip(clip, { isActive: live, video: () => cloneVideo(pool, clip.source) });
      clip.moments = found ?? null;
      if (found && state.clips.includes(clip)) { momentsFound = true; saveMetaSoon(); }
    } catch (error) {
      clip.moments = null;
      console.warn('best moments', clip.name, error);
    }
  }).finally(() => {
    clip.measuring = false;
    if (--momentsPending === 0) momentsDone();
  });
}

function momentsDone() {
  if (!momentsFound) return;
  if (exporting) { momentsAfterExport = true; return; }
  momentsFound = false;
  if (!isEditor() || !state.plan) return; // the editor plans with them when it opens
  rebuild();
  toast('✨ Picked the best moments from your clips.');
}

// ---------- clips ----------

async function loadClip(file, { id = uid(), name = file.name ?? 'clip' } = {}) {
  if (isImageFile(file)) {
    const photo = await loadPhoto(file);
    return {
      id, name, photo: true, file: photo.blob, source: photo.source, duration: PHOTO_SECONDS,
      width: photo.width, height: photo.height, thumb: await grabThumbnail(photo.el), els: [photo.el],
    };
  }
  const video = await loadVideo(pool, file, id);
  const clip = {
    id, name, file: video.blob, source: video.source, duration: video.duration,
    width: video.width, height: video.height, thumb: null, els: [video.el],
  };
  clip.thumb = await grabThumbnail(video.el, Math.min(0.5, video.duration / 3));
  try { video.el.currentTime = 0; } catch {}
  return clip;
}

/** Clips imported before iOS decoded a frame get their cover once one is available. */
let thumbsBusy = false;
async function refreshThumbs() {
  if (thumbsBusy) return;
  thumbsBusy = true;
  let changed = false;
  const onClips = () => document.querySelector('[data-screen="clips"]').classList.contains('active');
  for (const clip of state.clips) {
    if (!onClips()) break; // never seek a clip the editor might be playing
    if (clip.thumb || clip.els[0].readyState < 2) continue;
    clip.thumb = await grabThumbnail(clip.els[0], Math.min(0.5, clip.duration / 3));
    changed ||= Boolean(clip.thumb);
  }
  thumbsBusy = false;
  if (changed) renderClips();
}

let importQueue = Promise.resolve();
/** Imports run one batch at a time, even if more clips are picked meanwhile. */
function addClips(files) {
  const list = [...files];
  importQueue = importQueue.then(() => importClips(list)).catch((error) => console.warn(error));
  return importQueue;
}

async function importClips(list) {
  const failed = [];
  for (let i = 0; i < list.length; i++) {
    if (state.clips.length >= MAX_CLIPS) {
      toast(`You can use up to ${MAX_CLIPS} clips and photos per edit.`);
      break;
    }
    if (!isImageFile(list[i]) && state.clips.filter((c) => !c.photo).length >= MAX_VIDEOS) {
      toast(`You can use up to ${MAX_VIDEOS} videos per edit (plus photos).`);
      continue;
    }
    $('clip-status').textContent = `Importing ${i + 1} of ${list.length}…`;
    renderClips();
    try {
      const clip = await loadClip(list[i]);
      state.clips.push(clip);
      saveMedia(clip.id, clip.file);
      findMoments(clip);
    } catch (error) {
      failed.push(list[i].name || 'file');
      console.warn('clip import failed', list[i].name, list[i].type, list[i].size, error);
    }
    renderClips();
  }
  $('clip-status').textContent = '';
  renderClips();
  saveMetaSoon();
  if (failed.length) {
    toast(failed.length === list.length
      ? 'Couldn’t open that. Try a video or photo from your camera roll, or save it to Photos first.'
      : `Couldn’t open ${failed.length} of your files. The rest were added.`);
  }
}

function disposeClip(clip) {
  clip.els.forEach(disposeVideo);
  if (clip.source.revoke) URL.revokeObjectURL(clip.source.value);
  dropWorkerMedia(clip.id);
}

// A removed clip is kept for a few seconds so it can be put back (Undo).
let removed = null; // { clip, index, timer }

function forgetRemoved() {
  if (!removed) return;
  clearTimeout(removed.timer);
  const { clip } = removed;
  removed = null;
  disposeClip(clip);
  if (draftsEnabled) drafts.deleteMedia(clip.id).catch(() => {});
}

function removeClip(id) {
  const index = state.clips.findIndex((c) => c.id === id);
  if (index < 0) return;
  forgetRemoved();
  const clip = state.clips[index];
  state.clips.splice(index, 1);
  if (selectedClip === id) selectedClip = null;
  state.plan = null;
  removed = { clip, index, timer: setTimeout(forgetRemoved, 6500) };
  // No clips left: nothing to continue (saveMetaNow skips empty edits so the home screen
  // can't overwrite a draft).
  if (draftsEnabled && !state.clips.length) drafts.saveMeta({ savedAt: Date.now(), clips: [] }).catch(() => {});
  renderClips();
  saveMetaSoon();
  toast(clip.photo ? 'Photo removed.' : 'Clip removed.', { label: 'Undo', run: undoRemove });
}

function undoRemove() {
  if (!removed) return;
  clearTimeout(removed.timer);
  const { clip, index } = removed;
  removed = null;
  state.clips.splice(Math.min(index, state.clips.length), 0, clip);
  state.plan = null;
  renderClips();
  saveMetaSoon();
}

let selectedClip = null;

function moveClip(id, delta) {
  const i = state.clips.findIndex((c) => c.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= state.clips.length) return;
  [state.clips[i], state.clips[j]] = [state.clips[j], state.clips[i]];
  state.plan = null; // order changed: re-plan when the editor opens
  renderClips();
  saveMetaSoon();
}

function renderClips() {
  const grid = $('clip-grid');
  grid.querySelectorAll('.clip').forEach((n) => n.remove());
  state.clips.forEach((clip, index) => {
    const tile = document.createElement('div');
    tile.className = 'clip' + (clip.thumb ? '' : ' nothumb') + (selectedClip === clip.id ? ' picked' : '');
    if (clip.thumb) tile.style.backgroundImage = `url(${clip.thumb})`;
    tile.innerHTML = `<span class="num">${index + 1}</span>`
      + (clip.thumb ? '' : '<span class="film">🎬</span>')
      + `<span class="dur">${clip.photo ? '📷' : clip.start != null ? `✂️ ${(clip.end - clip.start).toFixed(1)}s` : `${clip.duration.toFixed(1)}s`}</span>`
      + '<button class="remove" aria-label="Remove">✕</button>'
      + (selectedClip === clip.id
        ? `<div class="move"><button data-move="-1" aria-label="Move earlier" ${index === 0 ? 'disabled' : ''}>‹</button>${clip.photo || clip.duration < 1 ? '' : '<button class="trim-btn" data-trim aria-label="Trim">✂️</button>'}<button data-move="1" aria-label="Move later" ${index === state.clips.length - 1 ? 'disabled' : ''}>›</button></div>`
        : '');
    tile.addEventListener('click', (e) => {
      if (e.target.closest('.remove')) { removeClip(clip.id); return; }
      if (e.target.closest('[data-trim]')) { openTrim(clip); return; }
      const move = e.target.closest('[data-move]');
      if (move) { moveClip(clip.id, Number(move.dataset.move)); return; }
      selectedClip = selectedClip === clip.id ? null : clip.id;
      renderClips();
    });
    grid.appendChild(tile);
  });
  $('clips-next').disabled = state.clips.length === 0 || $('clip-status').textContent !== '';
  $('clips-next').textContent = state.visitedEditor ? 'Back to the editor' : 'Next: pick a sound';
  $('clip-hint').hidden = state.clips.length < 2;
  if (state.clips.some((c) => !c.thumb)) refreshThumbs();
}

// ---------- trim ----------
// Choose the part of a video the edit may use. A separate <video> shows the exact frame at each
// handle; the clip's own elements stay untouched in the pool.

const MIN_TRIM = 0.5;
let trim = null; // { clip, el, start, end }
const trimTime = (s) => `${formatTime(s)}.${Math.floor((s % 1) * 10)}`;

function openTrim(clip) {
  if (clip.photo || trim) return;
  const el = cloneVideo($('trim-stage'), clip.source);
  el.preload = 'auto';
  trim = { clip, el, start: clip.start ?? 0, end: clip.end ?? clip.duration };
  for (const id of ['trim-start', 'trim-end']) $(id).max = clip.duration.toFixed(2);
  $('trim-start').value = trim.start;
  $('trim-end').value = trim.end;
  renderTrim();
  seekTrim(trim.start);
  $('trim-sheet').hidden = false;
}

function renderTrim() {
  $('trim-start-label').textContent = trimTime(trim.start);
  $('trim-end-label').textContent = trimTime(trim.end);
  const all = trim.start <= 0.05 && trim.end >= trim.clip.duration - 0.05;
  $('trim-info').textContent = all
    ? `Using all ${trim.clip.duration.toFixed(1)}s (stylr skips the very start and end)`
    : `Using ${(trim.end - trim.start).toFixed(1)}s of ${trim.clip.duration.toFixed(1)}s`;
}

function seekTrim(t) {
  trim.el.pause();
  $('trim-play').textContent = '▶ Play this part';
  try { trim.el.currentTime = Math.min(Math.max(0, t), Math.max(0, trim.clip.duration - 0.05)); } catch {}
}

function onTrimInput(which) {
  let start = Number($('trim-start').value);
  let end = Number($('trim-end').value);
  // Keep at least MIN_TRIM seconds: the handle being dragged pushes the other one.
  if (end - start < MIN_TRIM) {
    if (which === 'start') {
      end = Math.min(trim.clip.duration, start + MIN_TRIM);
      start = end - MIN_TRIM;
    } else {
      start = Math.max(0, end - MIN_TRIM);
      end = start + MIN_TRIM;
    }
  }
  Object.assign(trim, { start, end });
  $('trim-start').value = start;
  $('trim-end').value = end;
  renderTrim();
  seekTrim(which === 'start' ? start : end);
}

function closeTrim(save) {
  if (!trim) return;
  const { clip, el, start, end } = trim;
  if (save) {
    const all = start <= 0.05 && end >= clip.duration - 0.05;
    if (all) { delete clip.start; delete clip.end; } else Object.assign(clip, { start, end });
    state.plan = null; // the editor plans again with the new part
    saveMetaSoon();
  }
  disposeVideo(el);
  trim = null;
  $('trim-sheet').hidden = true;
  renderClips();
}

$('trim-start').addEventListener('input', () => onTrimInput('start'));
$('trim-end').addEventListener('input', () => onTrimInput('end'));
$('trim-play').addEventListener('click', () => {
  const { el } = trim;
  if (!el.paused) { seekTrim(trim.start); return; }
  try { el.currentTime = trim.start; } catch {}
  el.play().catch(() => {});
  $('trim-play').textContent = '❚❚ Stop';
});
$('trim-stage').addEventListener('timeupdate', () => {
  if (trim && !trim.el.paused && trim.el.currentTime >= trim.end) { try { trim.el.currentTime = trim.start; } catch {} } // loop the part
}, true);
$('trim-reset').addEventListener('click', () => {
  $('trim-start').value = 0;
  $('trim-end').value = trim.clip.duration;
  Object.assign(trim, { start: 0, end: trim.clip.duration });
  renderTrim();
  seekTrim(0);
});
$('trim-done').addEventListener('click', () => closeTrim(true));
$('trim-sheet').addEventListener('click', (e) => { if (e.target === $('trim-sheet')) closeTrim(false); });

// ---------- sound ----------

let analyzing = false;

/** Loops short songs (e.g. 30s previews) on whole bars so every edit length works. */
function finishSound(buffer, baseAnalysis) {
  const region = needsLoop(baseAnalysis) ? loopRegion(baseAnalysis) : null;
  if (!region) return { buffer, analysis: baseAnalysis };
  const analysis = extendAnalysis(baseAnalysis, region, LOOP_TARGET);
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  const looped = loopChannels(channels, buffer.sampleRate, region, analysis.duration);
  const out = audioContext().createBuffer(buffer.numberOfChannels, looped[0].length, buffer.sampleRate);
  looped.forEach((data, c) => out.copyToChannel ? out.copyToChannel(data, c) : out.getChannelData(c).set(data));
  return { buffer: out, analysis };
}

/**
 * @param {Blob} file  the song (or a video to take the sound from)
 * @param {{name: string, artist?: string, artwork?: string, kind: 'search'|'file'|'video'}} meta
 */
async function importSound(file, meta) {
  if (analyzing) { toast('Still reading the last sound. One moment…'); return; }
  if (file.size > MAX_SOUND_BYTES) {
    toast('That file is too big to read on a phone. Trim it or pick a shorter one.');
    return;
  }
  stopPreview();
  stopAiCheck();
  analyzing = true;
  renderSound();
  await nextFrame();
  try {
    const decoded = await decodeAudio(await file.arrayBuffer());
    if (!decoded.duration || decoded.duration < 2) throw new Error('too short');
    renderSound('Finding the beat…');
    await nextFrame();
    const { samples, sampleRate } = prepareSamples(decoded);
    const baseAnalysis = analyzeBeats(samples, sampleRate);
    const { buffer, analysis } = finishSound(decoded, baseAnalysis);
    state.sound = { ...meta, buffer, analysis, baseAnalysis, file, unfixed: analysis, beatFixes: [], ai: null };
    state.musicStart = null;
    state.plan = null;
    saveMedia('sound', file);
    saveMetaSoon();
    aiCheck(state.sound, decoded, { samples, sampleRate });
  } catch (error) {
    console.warn('sound import failed', error);
    toast(meta.kind === 'video'
      ? 'That video has no sound we can read. Try another one.'
      : 'Couldn’t read that sound. Try an MP3/M4A/WAV file, or search for the song instead.');
  }
  analyzing = false;
  renderSound();
}

// ---------- AI beat check ----------
// After a song is read, the AI model (Beat This!) checks its beats in the background. The regular
// tracker's beats are used until it's done, and stay if the model doesn't find a steady beat.
let neuralModule = null;
const loadNeural = () => (neuralModule ??= import('./neural.js').catch((error) => { neuralModule = null; throw error; }));
let aiJob = null; // AbortController of the running check
let aiAfterExport = null; // a result that arrived while exporting: applied once it's done

function stopAiCheck() {
  aiJob?.abort();
  aiJob = null;
  aiAfterExport = null;
}

/**
 * @param {object} sound  state.sound when the check started (a newer song cancels it)
 * @param {AudioBuffer} decoded  the song as read (not looped)
 * @param {{samples: Float32Array, sampleRate: number}} [prepared]  prepareSamples(decoded), if at hand
 */
async function aiCheck(sound, decoded, prepared) {
  stopAiCheck();
  const job = new AbortController();
  aiJob = job;
  // Gives up (keeping the regular beats) if nothing moves for 3 minutes, e.g. a download that
  // never finishes; the time spent paused for an export doesn't count.
  let watchdog = 0;
  const watch = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      if (exporting) { watch(); return; }
      job.abort();
      neuralModule?.then((m) => m.resetBeats()).catch(() => {});
    }, 180_000);
  };
  try {
    const neural = await loadNeural();
    if (job.signal.aborted || !neural.neuralSupported()) return;
    sound.ai = { progress: 0 };
    renderAiStatus();
    watch();
    const found = await neural.findBeats(decoded, {
      signal: job.signal,
      onProgress: (p) => { sound.ai.progress = p; renderAiStatus(); watch(); },
    });
    if (job.signal.aborted || state.sound !== sound) return;
    const { samples, sampleRate } = prepared ?? prepareSamples(decoded);
    const base = neural.neuralAnalysis(found, { samples, sampleRate, duration: sound.baseAnalysis.duration });
    console.info(`AI beat check: ${found.beats.length} beats in ${found.ms} ms${base ? '' : ' (no steady beat: kept the regular tracker)'}`);
    if (!base) { sound.ai = { done: true, kept: true }; return; }
    applyAiBeats(sound, decoded, base);
  } catch (error) {
    if (error?.name !== 'AbortError') console.warn('AI beat check failed', error);
    if (sound.ai && !sound.ai.done) sound.ai = null;
  } finally {
    clearTimeout(watchdog);
    if (aiJob === job) aiJob = null;
    renderAiStatus();
  }
}

function applyAiBeats(sound, decoded, base) {
  if (state.sound !== sound) return;
  if (exporting) { aiAfterExport = () => applyAiBeats(sound, decoded, base); return; }
  const before = {
    baseAnalysis: sound.baseAnalysis, unfixed: sound.unfixed, analysis: sound.analysis, beatFixes: sound.beatFixes,
    buffer: sound.buffer, musicStart: state.musicStart,
  };
  const { buffer, analysis } = finishSound(decoded, base);
  Object.assign(sound, { baseAnalysis: base, buffer, unfixed: analysis, analysis, beatFixes: [], ai: { done: true } });
  if (state.musicStart != null) {
    // Keep the chosen part of the song, on the bar's "1" as the model hears it.
    const max = analysis.duration - state.length;
    const downs = downbeatTimes(analysis).filter((t) => t <= max + 0.01);
    state.musicStart = downs.length ? downs.reduce((a, b) => (Math.abs(b - before.musicStart) < Math.abs(a - before.musicStart) ? b : a)) : null;
  }
  saveMetaSoon();
  if (!isEditor()) { renderSound(); return; }
  renderSoundPanel();
  rebuild();
  if (beatsMoved(before.analysis, analysis)) {
    toast('🎯 AI fine-tuned the beat.', { label: 'Undo', run: () => undoAiBeats(sound, before) });
  }
}

function undoAiBeats(sound, before) {
  if (state.sound !== sound || exporting) return;
  const { musicStart, ...rest } = before;
  Object.assign(sound, rest, { ai: { off: true } });
  state.musicStart = musicStart;
  saveMetaSoon();
  renderSoundPanel();
  rebuild();
  toast('Back to the beat stylr found first.');
}

/** Whether a listener would notice: a different tempo, bar start or beat positions. */
function beatsMoved(a, b) {
  if (Math.abs(a.bpm / b.bpm - 1) > 0.02) return true;
  const near = (list, t) => list.reduce((best, x) => (Math.abs(x - t) < Math.abs(best - t) ? x : best), Infinity);
  const downsA = downbeatTimes(a);
  if (downbeatTimes(b).filter((t) => Math.abs(near(downsA, t) - t) > 0.07).length > 2) return true;
  const off = b.beatTimes.filter((t) => Math.abs(near(a.beatTimes, t) - t) > 0.025).length;
  return off > b.beatTimes.length * 0.1;
}

function aiStatusText() {
  const ai = state.sound?.ai;
  if (!ai || ai.off) return '';
  if (ai.done) return ai.kept ? '' : '🎯 Beat checked by AI';
  return ai.progress > 0 ? `🎯 AI is checking the beat… ${Math.round(ai.progress * 100)}%` : '🎯 Getting the AI beat check ready…';
}

function renderAiStatus() {
  const text = aiStatusText();
  document.querySelectorAll('.ai-status').forEach((el) => { el.textContent = text; el.hidden = !text; });
}

let searchToken = 0;
async function runSongSearch(query) {
  const box = $('song-results');
  if (query.trim().length < 2) return;
  const token = ++searchToken;
  box.innerHTML = '<p class="muted"><span class="spinner"></span>Searching…</p>';
  try {
    const { previews, full } = await searchSongs(query);
    if (token !== searchToken) return; // a newer search has started: its results win
    state.songResults = previews;
    state.fullResults = full;
    if (!previews.length && !full.length) box.innerHTML = '<p class="muted">No songs found. Try the artist name, or fewer words.</p>';
    else renderSongResults();
  } catch (error) {
    if (token !== searchToken) return;
    state.songResults = [];
    state.fullResults = [];
    box.innerHTML = `<p class="muted">${escapeHtml(error.message)} You can still import a song file below.</p>`;
  }
}

const RECENT_KEY = 'stylr.recentSongs';
const loadRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) ?? []; } catch { return []; } };
function rememberSong(song) {
  const recent = [song, ...loadRecent().filter((s) => s.id !== song.id)].slice(0, 8);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch {}
}

function renderSongResults() {
  const box = $('song-results');
  box.innerHTML = '';
  const sections = [];
  if (!state.songResults.length && !state.fullResults.length && !$('song-query').value.trim()) {
    sections.push(['Recently used', loadRecent()]);
  } else {
    sections.push(['Full songs', state.fullResults], ['30-second previews', state.songResults]);
  }
  for (const [heading, songs] of sections) {
    if (!songs.length) continue;
    box.insertAdjacentHTML('beforeend', `<small class="muted section">${heading}</small>`);
    songs.forEach(addSongRow);
  }
}

const songLength = (song) => (song.full ? `Full · ${formatTime(song.duration ?? 0)}` : '0:30 preview');

function addSongRow(song) {
  const box = $('song-results');
  const row = document.createElement('div');
  const chosen = state.sound?.kind === 'search' && state.sound.id === song.id;
  row.className = 'song' + (chosen ? ' selected' : '');
  row.innerHTML = `<button class="art" aria-label="Play preview">${song.artwork ? `<img src="${escapeHtml(song.artwork)}" alt="" loading="lazy" onerror="this.remove()">` : ''}<span>${state.playingPreview === song.id ? '❚❚' : '▶'}</span></button>
    <div class="meta"><b>${escapeHtml(song.title)}${song.explicit ? ' <i class="e">E</i>' : ''}</b><small>${escapeHtml(song.artist)} · <span class="${song.full ? 'full' : ''}">${songLength(song)}</span></small></div>
    <button class="small use">${chosen ? '✓ Using' : 'Use'}</button>`;
  row.querySelector('.art').addEventListener('click', () => {
    togglePreview(song, (id) => { state.playingPreview = id; renderSongResults(); });
  });
  row.querySelector('.use').addEventListener('click', () => useSearchedSong(song));
  box.appendChild(row);
}

async function useSearchedSong(song) {
  if (analyzing) return;
  stopPreview();
  analyzing = true;
  const label = song.full ? 'Downloading the full song…' : 'Downloading the song…';
  renderSound(label);
  let blob;
  try {
    let shown = -1;
    blob = await fetchPreview(song, (f) => {
      const pct = Math.round(f * 100);
      if (pct === shown || !analyzing) return;
      shown = pct;
      const b = $('sound-status').querySelector('b');
      if (b) b.textContent = `${label.replace('…', '')} ${pct}%`;
    });
  } catch (error) {
    analyzing = false;
    renderSound();
    toast(error.message);
    return;
  }
  analyzing = false;
  await importSound(blob, { kind: 'search', id: song.id, name: song.title, artist: song.artist, artwork: song.artwork, full: Boolean(song.full) });
  if (state.sound?.id === song.id) rememberSong(song);
  renderSongResults();
}

function clearSound() {
  stopAiCheck();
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

function soundSummary() {
  const { analysis, name, artist, kind } = state.sound;
  const looped = analysis.looped;
  const length = looped
    ? `${Math.round(looped.originalDuration)}s${kind === 'search' && !state.sound.full ? ' preview' : ''}, looped on the beat`
    : state.sound.full ? `full song, ${formatTime(state.sound.buffer?.duration ?? analysis.duration)}` : formatTime(state.sound.buffer?.duration ?? analysis.duration);
  return `<b>🎵 ${escapeHtml(name)}${artist ? ` <span class="muted">· ${escapeHtml(artist)}</span>` : ''}</b>
      <span class="muted">${Math.round(analysis.bpm)} BPM · ${analysis.beatTimes.length} beats · ${length}</span>
      <span class="muted ai-status"${aiStatusText() ? '' : ' hidden'}>${aiStatusText()}</span>`;
}

function renderSound(message = 'Reading the sound…') {
  const status = $('sound-status');
  const kind = state.sound?.kind;
  $('opt-song').classList.toggle('selected', kind === 'file');
  $('opt-video').classList.toggle('selected', kind === 'video' && !state.sound?.clipId);
  renderClipSounds();
  $('opt-none').classList.toggle('selected', !state.sound && !analyzing);
  $('sound-next').disabled = analyzing;
  $('sound-next').textContent = state.visitedEditor ? 'Back to the editor' : 'Next: choose your quote';
  renderSongResults();

  if (analyzing) {
    status.innerHTML = `<div><span class="spinner"></span><b>${message}</b></div>`;
  } else if (state.sound) {
    status.innerHTML = `${soundSummary()}
      <span class="muted">stylr starts at the most energetic part. You can change it in the editor.</span>`;
  } else {
    status.innerHTML = `<b>Beat grid</b>
      <span class="muted">Tap along to the sound you plan to use, or set the tempo. You'll hear a click in the preview (it's not in the export). When you post, line up the sound's first beat with the start of the video.</span>
      ${bpmControls('bpm-value')}`;
    wireBpm(status, 'bpm-value');
  }
}

/** Filmed yourself to music? Use the sound of a clip you already added. */
function renderClipSounds() {
  const videos = state.clips.filter((c) => !c.photo && c.duration >= 2);
  $('clip-sounds').hidden = !videos.length;
  const box = $('clip-sound-chips');
  box.innerHTML = '';
  for (const clip of videos) {
    const n = state.clips.indexOf(clip) + 1;
    const chip = document.createElement('button');
    chip.className = 'chip' + (state.sound?.clipId === clip.id ? ' on' : '');
    chip.textContent = `🎬 Clip ${n} · ${formatTime(clip.duration)}`;
    chip.disabled = analyzing;
    chip.addEventListener('click', () => importSound(clip.file, { kind: 'video', name: `Sound from clip ${n}`, clipId: clip.id }));
    box.appendChild(chip);
  }
}

/** Editor "Sound" tab: song start for songs, tempo for the beat grid. */
function renderSoundPanel() {
  const panel = $('sound-panel');
  if (state.sound) {
    const max = Math.max(0, state.sound.analysis.duration - state.length);
    const current = state.musicStart ?? state.plan?.musicStart ?? 0;
    panel.innerHTML = `<div class="sound-panel">
        <div class="row-label"><b>🎵 ${escapeHtml(state.sound.name)}</b><span>${Math.round(state.sound.analysis.bpm)} BPM${state.sound.analysis.looped ? ' · looped' : ''}</span></div>
        <div class="ai-status"${aiStatusText() ? '' : ' hidden'}>${aiStatusText()}</div>
        <div class="row-label"><span>Song starts at <b id="start-label">${formatTime(current)}</b>${state.musicStart == null ? ' (auto: best part)' : ''}</span></div>
        <canvas class="wave" id="wave" width="680" height="72"></canvas>
        <input type="range" id="music-start" min="0" max="${max.toFixed(2)}" step="0.01" value="${Math.min(current, max).toFixed(2)}" ${max <= 0 ? 'disabled' : ''}>
        <div class="row-buttons"><button class="small" id="music-auto">✨ Auto: best part</button><button class="small" id="music-change">🎵 Change song</button></div>
        <div class="row-label"><span>Cuts not on the beat?</span>${state.sound.beatFixes?.length ? '<button class="link" id="beat-reset">Reset</button>' : ''}</div>
        <div class="chips beat-fix">${Object.entries(BEAT_FIXES).map(([k, l]) => `<button class="chip" data-fix="${k}">${l}</button>`).join('')}</div>
      </div>`;
    panel.querySelectorAll('[data-fix]').forEach((b) => { b.onclick = () => fixBeat(b.dataset.fix); });
    if ($('beat-reset')) $('beat-reset').onclick = () => fixBeat(null);
    const slider = $('music-start');
    drawWave(current);
    slider.oninput = () => { $('start-label').textContent = formatTime(Number(slider.value)); drawWave(Number(slider.value)); };
    slider.onchange = () => {
      // Snap to the nearest downbeat so cuts stay on the bar.
      const value = Number(slider.value);
      const downs = downbeatTimes(state.sound.analysis).filter((t) => t <= max + 0.01);
      state.musicStart = downs.length ? downs.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a)) : value;
      saveMetaSoon();
      rebuild();
    };
    $('music-auto').onclick = () => { state.musicStart = null; saveMetaSoon(); rebuild(); };
    $('music-change').onclick = () => show('sound');
  } else {
    panel.innerHTML = `<div class="sound-panel">
        <div class="row-label"><b>No sound: beat grid</b><span>click plays in preview only</span></div>
        ${bpmControls('panel-bpm')}
        <button class="small" id="music-change">🎵 Add a song</button>
      </div>`;
    wireBpm(panel, 'panel-bpm', () => rebuild());
    $('music-change').onclick = () => show('sound');
  }
}

/** Corrects a misread tempo or beat position; null undoes every fix. */
function fixBeat(fix) {
  const sound = state.sound;
  if (!sound) return;
  sound.beatFixes = fix ? [...(sound.beatFixes ?? []), fix] : [];
  sound.analysis = sound.beatFixes.reduce(retime, sound.unfixed ?? sound.analysis);
  state.musicStart = null; // the old start may no longer be on a downbeat
  saveMetaSoon();
  rebuild();
  toast(fix ? `${BEAT_FIXES[fix]}: now ${Math.round(sound.analysis.bpm)} BPM.` : 'Back to the beat stylr found.');
}

/** Song energy per beat (taller = louder), with the part used by the edit highlighted. */
function drawWave(start) {
  const canvas = $('wave');
  if (!canvas || !state.sound) return;
  const { beatTimes, beatStrengths = [], duration, looped } = state.sound.analysis;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const max = Math.max(1e-6, ...beatStrengths);
  const from = start, to = start + state.length;
  const barW = Math.max(1.5, (W / Math.max(1, beatTimes.length)) * 0.6);
  beatTimes.forEach((t, i) => {
    const x = (t / duration) * W;
    const h = Math.max(3, ((beatStrengths[i] ?? max) / max) * (H - 6));
    ctx.fillStyle = t >= from && t < to ? '#ff3d87' : 'rgba(255,255,255,0.22)';
    ctx.fillRect(x, (H - h) / 2, barW, h);
  });
  if (looped) {
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    for (let t = looped.loopEnd; t < duration; t += looped.loopEnd - looped.loopStart) ctx.fillRect((t / duration) * W, 0, 1, H);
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
    toast(/slow down/i.test(error.message) && error.name !== 'AbortError' ? error.message : 'AI ideas aren’t available right now, so here are some picks from the library.');
  }
  button.disabled = false;
  button.textContent = 'More ideas';
  renderQuotes();
}

// ---------- editor ----------

const vibeMatches = (v) => state.pace === v.pace && state.transitions === v.transitions && state.fx === v.fx && state.look === v.look
  && Object.entries(v.style).every(([k, val]) => state.style[k] === val);

function renderVibes() {
  const box = $('vibes');
  if (!box.childElementCount) {
    for (const [key, vibe] of Object.entries(VIBES)) {
      const chip = document.createElement('button');
      chip.className = 'chip';
      chip.dataset.vibe = key;
      chip.textContent = vibe.label;
      chip.addEventListener('click', () => applyVibe(key));
      box.appendChild(chip);
    }
  }
  box.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', vibeMatches(VIBES[c.dataset.vibe])));
}

function applyVibe(key) {
  const vibe = VIBES[key];
  Object.assign(state, { pace: vibe.pace, transitions: vibe.transitions, fx: vibe.fx, look: vibe.look });
  state.style = { ...state.style, ...vibe.style };
  syncControls();
  saveMetaSoon();
  rebuild();
}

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
  if (state.clips.length === 1 && state.clips[0].els.length === 1 && !state.clips[0].photo) {
    state.clips[0].els.push(cloneVideo(pool, state.clips[0].source));
  }
  if (state.sound && state.musicStart != null) {
    // A longer edit may no longer fit after the chosen start: move back to the last downbeat that fits.
    const max = state.sound.analysis.duration - state.length;
    if (max <= 0) state.musicStart = null;
    else if (state.musicStart > max + 0.01) {
      const fits = downbeatTimes(state.sound.analysis).filter((t) => t <= max + 0.01);
      state.musicStart = fits.length ? fits[fits.length - 1] : null;
    }
  }
  try {
    state.plan = makePlan({
      clips: state.clips.map((c) => ({ id: c.id, duration: c.duration, photo: Boolean(c.photo), start: c.start, end: c.end, moments: c.moments ?? undefined })),
      analysis: effectiveAnalysis(),
      targetLength: state.length,
      beatsPerCut: PACES[state.pace].beatsPerCut,
      seed: state.seed,
      musicStart: state.sound ? state.musicStart ?? undefined : undefined,
      ordered: state.order === 'ordered',
      transitions: state.transitions,
      overrides: state.shots,
    });
  } catch (error) {
    toast(error.message);
    return;
  }
  state.overlay = buildOverlay(state.quote, state.style, overlayTiming());
  engine.setResolution(PREVIEW_WIDTH);
  engine.configure({
    plan: state.plan,
    clips: state.clips,
    audioBuffer: state.sound?.buffer ?? null,
    clickBuffer: state.sound ? null : makeClickBuffer(state.plan),
    overlay: state.overlay,
    animation: state.style.animation,
    pulseTimes: pulseTimesFor(state.overlay, state.style.animation, state.plan.downbeatTimes),
    fx: state.fx,
    look: state.look,
    exportAudio: state.exportAudio,
  });
  $('edit-info').textContent = `${state.plan.segments.length} cuts · ${state.plan.duration.toFixed(1)}s`;
  $('export-audio-row').hidden = !state.sound; // only songs can be left out
  renderTimeline();
  renderShots();
  if (state.sound) renderSoundPanel();
  saveMetaSoon();
  if (token !== buildToken) return;
  if (wasPlaying) await startPlayback();
  else await engine.showStill(0);
}

// ---------- shots: pick any shot's clip and part yourself ----------

function renderShots() {
  const box = $('shots');
  box.innerHTML = '';
  if (!state.plan) return;
  const byId = new Map(state.clips.map((c) => [c.id, c]));
  state.plan.segments.forEach((seg, i) => {
    const clip = byId.get(seg.clipId);
    const picked = Boolean(pickFor(state.shots, seg.timelineStart));
    const b = document.createElement('button');
    b.className = `shot${picked ? ' picked' : ''}`;
    b.dataset.index = String(i);
    b.setAttribute('role', 'listitem');
    if (clip?.thumb) b.style.backgroundImage = `url("${clip.thumb}")`;
    b.innerHTML = `<span>${i + 1}</span><small>${seg.timelineDuration.toFixed(1)}s</small>`;
    b.setAttribute('aria-label', `Shot ${i + 1}: ${clip?.name ?? 'clip'}, ${seg.timelineDuration.toFixed(1)} seconds${picked ? ', picked by you' : ''}`);
    box.appendChild(b);
  });
  markShot(engine.stillTime ?? 0);
}

let markedShot = -1;
function markShot(t) {
  if (!state.plan) return;
  const i = segmentIndexAt(state.plan, t);
  if (i === markedShot && $('shots').children[i]?.classList.contains('now')) return;
  markedShot = i;
  [...$('shots').children].forEach((b, k) => b.classList.toggle('now', k === i));
}

$('shots').addEventListener('click', (e) => {
  const b = e.target.closest('.shot');
  if (b) openShot(Number(b.dataset.index));
});

let shotEdit = null; // { index, key, length, timelineStart, clipId, start, el, raf }

/** The part of a clip a shot may use: what you kept when trimming (all of it otherwise). */
function shotRange(clip, length) {
  const from = Math.max(0, clip.start ?? 0);
  const to = Math.min(clip.duration, clip.end ?? clip.duration);
  return { from, last: Math.max(from, to - length), fits: clip.photo || to - from >= length - 1e-6 };
}

function openShot(index) {
  const seg = state.plan?.segments[index];
  if (!seg || exporting) return;
  closeShot();
  engine.stop();
  engine.showStill(seg.timelineStart + Math.min(0.05, seg.timelineDuration / 2));
  markShot(seg.timelineStart);
  const current = pickFor(state.shots, seg.timelineStart);
  const key = current?.key ?? shotKey(seg.timelineStart);
  shotEdit = { index, key, length: seg.timelineDuration, timelineStart: seg.timelineStart, clipId: null, start: 0, el: null, raf: 0 };
  $('shot-title').textContent = `Shot ${index + 1} · ${seg.timelineDuration.toFixed(1)}s`;
  $('shot-auto').hidden = !current;
  const box = $('shot-clips');
  box.innerHTML = '';
  for (const clip of state.clips) {
    const { fits } = shotRange(clip, seg.timelineDuration);
    const b = document.createElement('button');
    b.className = 'shot-clip';
    b.dataset.id = clip.id;
    b.disabled = !fits;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-label', fits ? clip.name : `${clip.name} (too short for this shot)`);
    if (clip.thumb) b.style.backgroundImage = `url("${clip.thumb}")`;
    box.appendChild(b);
  }
  $('shot-sheet').hidden = false;
  chooseShotClip(seg.clipId, seg.sourceStart);
}

function chooseShotClip(id, start) {
  const clip = state.clips.find((c) => c.id === id);
  if (!shotEdit || !clip) return;
  stopShotPreview();
  const { from, last } = shotRange(clip, shotEdit.length);
  Object.assign(shotEdit, { clipId: id, start: Math.min(last, Math.max(from, start ?? from)) });
  [...$('shot-clips').children].forEach((b) => { b.classList.toggle('on', b.dataset.id === id); b.setAttribute('aria-checked', String(b.dataset.id === id)); });
  const stage = $('shot-stage');
  stage.innerHTML = '';
  $('shot-part-row').hidden = Boolean(clip.photo) || last - from < 0.05;
  if (clip.photo) {
    const img = document.createElement('img');
    img.src = clip.thumb ?? '';
    img.alt = clip.name;
    stage.appendChild(img);
    $('shot-info').textContent = 'Photos slowly zoom in while they’re on screen.';
    return;
  }
  const part = $('shot-part');
  part.min = from.toFixed(2);
  part.max = last.toFixed(2);
  part.value = shotEdit.start.toFixed(2);
  drawShotHeat(clip, from, last);
  updateShotLabel();
  const el = cloneVideo(stage, clip.source);
  el.muted = true;
  el.playsInline = true;
  shotEdit.el = el;
  try { el.currentTime = shotEdit.start; } catch {}
  el.play().catch(() => {});
  // Loop just this part, at real speed, the way the shot will play.
  const loop = () => {
    if (!shotEdit || shotEdit.el !== el) return;
    if (el.currentTime >= shotEdit.start + shotEdit.length || el.currentTime < shotEdit.start - 0.3) {
      try { el.currentTime = shotEdit.start; } catch {}
      if (el.paused) el.play().catch(() => {});
    }
    shotEdit.raf = requestAnimationFrame(loop);
  };
  shotEdit.raf = requestAnimationFrame(loop);
}

/** The clip's best moments along the slider (brighter = better), from its measured moments. */
function drawShotHeat(clip, from, last) {
  const canvas = $('shot-heat');
  const curve = momentCurves(state.clips).get(clip.id);
  canvas.hidden = !curve;
  if (!curve) { $('shot-info').textContent = clip.measuring ? 'Finding the best moments of this clip…' : ''; return; }
  const ctx = canvas.getContext('2d');
  const { width: W, height: H } = canvas;
  ctx.clearRect(0, 0, W, H);
  for (let x = 0; x < W; x++) {
    const s = from + ((last - from) * x) / Math.max(1, W - 1);
    const q = curveMean(curve.quality, curve.step, s, s + shotEdit.length);
    ctx.fillStyle = `rgba(255, 61, 135, ${(0.12 + 0.88 * Math.max(0, Math.min(1, (q - 0.25) / 0.65))).toFixed(3)})`;
    ctx.fillRect(x, 0, 1, H);
  }
  $('shot-info').textContent = 'The brighter the bar, the better that moment looks.';
}

function updateShotLabel() {
  const s = shotEdit.start;
  $('shot-part-label').textContent = `${trimTime(s)} – ${trimTime(s + shotEdit.length)}`;
}

function stopShotPreview() {
  if (!shotEdit) return;
  cancelAnimationFrame(shotEdit.raf);
  if (shotEdit.el) disposeVideo(shotEdit.el);
  shotEdit.el = null;
}

function closeShot() {
  if (!shotEdit) return;
  stopShotPreview();
  shotEdit = null;
  $('shot-stage').innerHTML = '';
  $('shot-sheet').hidden = true;
}

async function applyShot(pick) {
  if (!shotEdit) return;
  const { key, timelineStart } = shotEdit;
  const { [key]: _old, ...rest } = state.shots;
  state.shots = pick ? { ...rest, [shotKey(timelineStart)]: pick } : rest;
  closeShot();
  saveMetaSoon();
  await rebuild();
  await engine.showStill(timelineStart + 0.01);
  markShot(timelineStart);
  toast(pick ? 'Shot updated.' : 'stylr picks this shot again.');
}

$('shot-clips').addEventListener('click', (e) => {
  const b = e.target.closest('.shot-clip');
  if (b && !b.disabled && shotEdit) chooseShotClip(b.dataset.id, b.dataset.id === shotEdit.clipId ? shotEdit.start : null);
});
$('shot-part').addEventListener('input', () => {
  if (!shotEdit) return;
  shotEdit.start = Number($('shot-part').value);
  updateShotLabel();
  const { el } = shotEdit;
  if (el) { try { el.currentTime = shotEdit.start; } catch {} if (el.paused) el.play().catch(() => {}); }
});
$('shot-done').addEventListener('click', () => {
  if (!shotEdit?.clipId) return;
  const clip = state.clips.find((c) => c.id === shotEdit.clipId);
  applyShot({ clipId: shotEdit.clipId, sourceStart: clip?.photo ? 0 : Math.round(shotEdit.start * 1000) / 1000 });
});
$('shot-auto').addEventListener('click', () => applyShot(null));
$('shot-cancel').addEventListener('click', closeShot);
$('shot-sheet').addEventListener('click', (e) => { if (e.target === $('shot-sheet')) closeShot(); });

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

/** @param {number} [from] edit time to play from (default: the start) */
async function startPlayback(from = 0) {
  unlockVideos();
  await unlockAudio();
  engine.play({ loop: true, from });
}

engine.onStateChange = (playing) => { $('play-overlay').hidden = playing; };
let stallTimer;
engine.onStall = (stalled) => {
  clearTimeout(stallTimer);
  if (!stalled) { $('stage-loading').hidden = true; return; }
  stallTimer = setTimeout(() => { $('stage-loading').hidden = false; }, 500);
};
engine.onTime = (t) => {
  if (!state.plan) return;
  $('timeline-fill').style.width = `${Math.min(100, (t / state.plan.duration) * 100)}%`;
  if (!document.querySelector('[data-panel="shots"]').hidden) markShot(t);
};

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
    if (!drag.moved) { if (engine.playing) engine.stop(); else startPlayback(engine.stillTime ?? 0); } // pause / carry on
    else if (drag.onText) { syncControls(); saveMetaSoon(); }
    drag = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', () => { drag = null; });
})();

// Tap or drag along the timeline to jump to any moment.
(() => {
  const bar = $('scrub');
  let scrub = null; // { resume, busy, pending }
  const timeAt = (e) => {
    const r = $('timeline').getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (state.plan?.duration ?? 0);
  };
  const seek = async (t) => {
    scrub.last = t;
    $('timeline-fill').style.width = `${(t / state.plan.duration) * 100}%`;
    if (scrub.busy) { scrub.pending = t; return; } // one seek at a time; the latest wins
    scrub.busy = true;
    await engine.showStill(t);
    scrub.busy = false;
    if (scrub.pending != null) { const next = scrub.pending; scrub.pending = null; seek(next); }
  };
  bar.addEventListener('pointerdown', (e) => {
    if (!state.plan || exporting) return;
    scrub = { resume: engine.playing, busy: false, pending: null, last: 0 };
    engine.stop();
    bar.setPointerCapture(e.pointerId);
    seek(timeAt(e));
  });
  bar.addEventListener('pointermove', (e) => { if (scrub) seek(timeAt(e)); });
  const end = async (e) => {
    if (!scrub) return;
    const { resume } = scrub;
    // A cancelled touch (e.g. the page scrolled) has no useful position: stay where it was.
    const t = e.type === 'pointercancel' ? scrub.last : timeAt(e);
    while (scrub.busy) await nextFrame();
    scrub = null;
    if (resume) startPlayback(t);
    else engine.showStill(t);
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', end);
})();

// ---------- export ----------

let wakeLock = null;

// The frame-exact exporter (and its muxer) loads on first use; the editor warms it up early.
let exporterModule = null;
const loadExporter = () => (exporterModule ??= import('./exporter.js').catch((error) => { exporterModule = null; throw error; }));
// Earlier versions turned the exact export off for good after one failure (it then ran in real
// time and could fall behind on slower phones). It no longer can fall behind: forget that.
try { localStorage.removeItem('stylr.exactExport'); localStorage.removeItem('stylr.exact60'); } catch {}
// Generous bitrates: TikTok and Instagram compress again, so they get a clean master.
const bitrateFor = (width, fps) => (width === 720 ? 8_000_000 : fps === 60 ? 24_000_000 : 16_000_000);
const exportSpec = () => {
  const width = state.quality === '720' ? 720 : 1080;
  const fps = state.quality === '1080-60' ? 60 : 30;
  return { width, fps, bitrate: bitrateFor(width, fps) };
};

let exporting = false;
let exportCancelled = false;
async function exportVideo() {
  if (exporting) return;
  exporting = true;
  exportCancelled = false;
  // The phone's full power goes to the video: the AI beat check stops (after the window it's on).
  const beatsPaused = neuralModule?.then((m) => m.pauseBeats(true)).catch(() => {});
  momentsModule?.then((m) => m.pauseMoments(true)).catch(() => {});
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
    const spec = exportSpec();
    engine.setResolution(spec.width);
    $('export-title').textContent = 'Getting your clips ready…';
    const notReady = await engine.prepare();
    if (notReady) console.warn(`${notReady} clip(s) not ready before export`);
    await beatsPaused;
    if (exportCancelled) throw new Error('Export cancelled.');
    const song = engine.audioBuffer && state.exportAudio !== 'none' ? engine.audioBuffer : null;
    const onProgress = (p) => {
      const pct = Math.min(100, Math.round(p * 100));
      $('export-bar').style.width = `${pct}%`;
      $('export-pct').textContent = `${pct}%`;
    };
    let blob = null;
    // 1. Frame-exact export where the phone supports it: every frame from its exact frame of
    // footage (smooth motion whatever the phone's speed), cuts exactly on the beat.
    let exact = null;
    try {
      const mod = await loadExporter();
      const codecs = await mod.exactSupport({ width: spec.width, height: Math.round((spec.width * 16) / 9), bitrate: spec.bitrate, audio: Boolean(song) });
      if (codecs) exact = { mod, codecs };
    } catch (error) { console.warn('exact export unavailable', error); }
    if (exact) {
      if (exportCancelled) throw new Error('Export cancelled.');
      $('export-title').textContent = 'Rendering your edit…';
      onProgress(0);
      try {
        blob = await exact.mod.exportExact(engine, { fps: spec.fps, bitrate: spec.bitrate, codecs: exact.codecs, song, clips: state.clips, onProgress });
      } catch (error) {
        if (exportCancelled) throw new Error('Export cancelled.');
        // Something on this phone didn't work: use the screen recorder for this video.
        console.warn('exact export failed, using the recorder', error);
        engine.setResolution(spec.width);
      }
    }
    // 2. Otherwise record the screen in real time (measuring this phone's recording delay once).
    if (!blob) {
      if (exportCancelled) throw new Error('Export cancelled.');
      if (measuredLead == null && song) {
        $('export-title').textContent = 'Tuning beat sync for your phone (only once)…';
        const lead = await engine.calibrate(pool);
        if (lead != null) {
          measuredLead = Math.min(0.3, Math.max(0, lead));
          engine.exportLead = measuredLead;
          try { localStorage.setItem(SYNC_KEY, JSON.stringify({ ua: navigator.userAgent, lead: measuredLead, at: Date.now() })); } catch {}
        }
        if (exportCancelled) throw new Error('Export cancelled.');
        if (document.hidden) throw new Error('Export was interrupted. Keep stylr open on screen while it renders.');
      }
      $('export-title').textContent = 'Rendering your edit…';
      await engine.showStill(0);
      blob = await engine.record({ fps: spec.fps, bitrate: spec.bitrate, onProgress });
    }
    const ext = blob.type.includes('webm') ? 'webm' : 'mp4';
    state.exportFile = new File([blob], `stylr-${Date.now()}.${ext}`, { type: blob.type || 'video/mp4' });
    const link = $('download');
    if (link.href) URL.revokeObjectURL(link.href);
    link.href = URL.createObjectURL(state.exportFile);
    link.download = state.exportFile.name;
    $('export-progress').hidden = true;
    $('export-done').hidden = false;
    const silent = state.exportAudio === 'none' && state.sound;
    $('silent-tip').hidden = !silent;
    if (silent) $('silent-tip').innerHTML = `This video has no sound. In TikTok or Reels, tap <b>Add sound</b>, pick <b>${escapeHtml(state.sound.name)}</b>${state.sound.artist ? ` by ${escapeHtml(state.sound.artist)}` : ''}, and slide it so a beat hits right at the start.`;
    loadCaptions();
  } catch (error) {
    $('export-progress').hidden = true;
    $('export-error').hidden = false;
    $('export-error-text').textContent = error.message || 'Something went wrong while rendering.';
    $('export-retry-720').hidden = state.quality === '720' || exportCancelled;
  } finally {
    try { await wakeLock?.release(); } catch {}
    wakeLock = null;
    exporting = false;
    engine.setResolution(PREVIEW_WIDTH); // resizing clears the canvas: paint the still again
    engine.showStill(0);
    neuralModule?.then((m) => m.pauseBeats(false)).catch(() => {});
    momentsModule?.then((m) => m.pauseMoments(false)).catch(() => {});
    if (momentsAfterExport) { momentsAfterExport = false; momentsDone(); }
    const later = aiAfterExport;
    aiAfterExport = null;
    later?.();
  }
}

function closeExportSheet() {
  if (exporting) { exportCancelled = true; engine.cancelRecording(); } // stop it, don't leave it running
  $('export-sheet').hidden = true;
  engine.showStill(0);
}

let captionToken = 0;
async function loadCaptions() {
  const list = $('caption-list');
  const token = ++captionToken;
  list.innerHTML = '<p class="muted"><span class="spinner"></span>Writing captions…</p>';
  const captions = await generateCaption(state.quote);
  if (token !== captionToken) return; // a newer request (More, or another export) wins
  state.captions = captions;
  const tags = state.captions.hashtags.join(' ');
  const credit = state.sound?.kind === 'search' ? `🎵 ${state.sound.name}${state.sound.artist ? ` – ${state.sound.artist}` : ''}` : '';
  list.innerHTML = '';
  for (const caption of state.captions.captions) {
    const b = document.createElement('button');
    b.className = 'caption';
    b.innerHTML = `${escapeHtml(caption)}<small>${escapeHtml([credit, tags].filter(Boolean).join('\n'))}</small>`;
    b.addEventListener('click', async () => {
      const text = [caption, credit, tags].filter(Boolean).join('\n\n');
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
  stopAiCheck();
  forgetRemoved();
  for (const clip of state.clips) disposeClip(clip);
  Object.assign(state, {
    clips: [], sound: null, quote: null, plan: null, overlay: null, musicStart: null, visitedEditor: false,
    seed: newSeed(), seedHistory: [], aiQuotes: [], exportFile: null, captions: null, shots: {},
  });
  selectedClip = null;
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
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', String(tab.classList.contains('on')));
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => { t.classList.toggle('on', t === tab); t.setAttribute('aria-selected', String(t === tab)); });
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
    else if (key === 'look') engine.setLook(state.look);
    else if (key === 'exportAudio') engine.setOptions({ exportAudio: state.exportAudio });
    else if (key === 'order' || key === 'transitions') rebuild();
    // quality only changes the export; the preview always renders at PREVIEW_WIDTH
  });
});

let sizeFrame = 0;
$('text-size').addEventListener('input', (e) => {
  state.style.size = Number(e.target.value);
  cancelAnimationFrame(sizeFrame);
  sizeFrame = requestAnimationFrame(() => { refreshOverlay(); saveMetaSoon(); });
});
$('guides').addEventListener('change', (e) => engine.setOptions({ showGuides: e.target.checked }));
$('retune-sync').addEventListener('click', () => {
  measuredLead = null;
  engine.exportLead = 1 / 60;
  try { localStorage.removeItem(SYNC_KEY); } catch {}
  toast('Beat sync will be measured again on your next export.');
});

$('start').addEventListener('click', () => {
  if (!$('resume').hidden && !confirm('Start a new edit? Your last edit will be replaced.')) return;
  resetEdit();
  drafts.clearDraft().catch(() => {});
  show('clips');
});
$('resume').addEventListener('click', () => resumeDraft());

$('clip-input').addEventListener('change', async (e) => {
  const files = e.target.files;
  if (files?.length) await addClips(files);
  e.target.value = '';
});
$('clips-next').addEventListener('click', () => show(state.visitedEditor ? 'editor' : 'sound'));

$('song-input').accept = SOUND_ACCEPT;
$('song-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) importSound(file, { kind: 'file', name: file.name.replace(/\.[^.]+$/, '') || 'Your song' });
  e.target.value = '';
});
$('sound-video-input').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) importSound(file, { kind: 'video', name: 'Sound from video' });
  e.target.value = '';
});
let searchTimer;
let lastQuery = '';
function searchSoon(query, delay) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (query.trim() === lastQuery) return;
    lastQuery = query.trim();
    runSongSearch(query);
  }, delay);
}
$('song-search').addEventListener('submit', (e) => {
  e.preventDefault();
  document.activeElement?.blur();
  lastQuery = '';
  searchSoon($('song-query').value, 0);
});
$('song-query').addEventListener('input', (e) => {
  const q = e.target.value;
  if (q.trim().length >= 3) searchSoon(q, 500); // search as you type
  else if (!q.trim()) { lastQuery = ''; searchToken++; state.songResults = []; state.fullResults = []; renderSongResults(); }
});
$('opt-none').addEventListener('click', () => {
  if (analyzing) return; // a song is still loading: let it finish (or pick none afterwards)
  clearSound();
  renderSound();
});
$('sound-next').addEventListener('click', () => { stopPreview(); show(state.visitedEditor ? 'editor' : 'quote'); });

// Viral text formats: tap one to start from it.
const TEMPLATES = [
  ['POV:', 'pov: '],
  ['me when…', 'me when '],
  ['nobody: / me:', 'nobody:\nme: '],
  ['things that just make sense:', 'things that just make sense:\n'],
  ['tell me without telling me', 'tell me you’re  without telling me you’re '],
  ['my toxic trait is…', 'my toxic trait is thinking '],
  ['rate my…', 'rate my  1-10'],
  ['the duality of…', 'the duality of '],
];
for (const [label, text] of TEMPLATES) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.addEventListener('click', () => {
    const area = $('own-text');
    area.value = text;
    area.rows = Math.max(2, text.split('\n').length + 1);
    area.focus();
    const gap = text.indexOf('  ');
    const caret = gap >= 0 ? gap + 1 : text.length;
    area.setSelectionRange(caret, caret);
    $('own-use').disabled = !area.value.trim();
  });
  $('templates').appendChild(b);
}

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
  const choices = state.category === 'saved' && state.saved.length
    ? state.saved
    : library.filter((q) => !state.category || state.category === 'saved' || q.category === state.category);
  if (!choices.length) return;
  selectQuote(choices[Math.floor(Math.random() * choices.length)]);
});
$('quote-next').addEventListener('click', () => show('editor'));
$('quote-skip').addEventListener('click', () => { state.quote = null; saveMetaSoon(); show('editor'); });

function renderUndo() { $('undo-remix').hidden = !state.seedHistory.length; }
$('remix').addEventListener('click', () => {
  state.seedHistory = [...state.seedHistory.slice(-19), state.seed];
  state.seed = newSeed();
  renderUndo();
  rebuild();
});
$('undo-remix').addEventListener('click', () => {
  if (!state.seedHistory.length) return;
  state.seed = state.seedHistory.at(-1);
  state.seedHistory = state.seedHistory.slice(0, -1);
  renderUndo();
  rebuild();
});
$('export').addEventListener('click', exportVideo);

$('share').addEventListener('click', shareExport);
$('caption-more').addEventListener('click', loadCaptions);
let remixing = false;
$('remix-export').addEventListener('click', async () => {
  // Same clips, sound and text, new cuts: a quick second post.
  if (exporting || remixing) return;
  remixing = true;
  // Swap the finished state for progress straight away so a stale "done" never shows.
  $('export-done').hidden = true;
  $('export-progress').hidden = false;
  $('export-title').textContent = 'Shuffling the cuts…';
  $('export-bar').style.width = '0%';
  $('export-pct').textContent = '0%';
  try {
    state.seedHistory = [...state.seedHistory.slice(-19), state.seed];
    state.seed = newSeed();
    renderUndo();
    await rebuild();
  } finally { remixing = false; }
  exportVideo();
});
$('keep-editing').addEventListener('click', closeExportSheet);
$('export-close').addEventListener('click', closeExportSheet);
$('export-retry').addEventListener('click', () => exportVideo());
$('export-retry-720').addEventListener('click', () => {
  // Older iPhones can run out of memory recording 1080p: 720p is lighter and still sharp.
  state.quality = '720';
  syncControls();
  saveMetaSoon();
  exportVideo();
});
$('export-cancel').addEventListener('click', closeExportSheet);
$('new-edit').addEventListener('click', () => { $('export-sheet').hidden = true; show('home'); });

// Install hint for Safari users who haven't added stylr to their home screen yet.
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!standalone && /iPhone|iPad|iPod/.test(navigator.userAgent)) $('install-hint').hidden = false;

syncControls();
refreshResume();

// ---------- updates ----------
// The app checks for a newer version when it opens, when it comes back on screen and every 15
// minutes. "Update now" saves the edit, loads the new version and reopens the same screen, so
// nobody has to close the app from the app switcher.

let updateShown = false;
async function checkForUpdate({ manual = false } = {}) {
  try {
    const response = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    const { version } = await response.json();
    if (Number(version) > APP_VERSION) {
      updateShown = true;
      $('update-banner').hidden = false;
      navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
    } else if (manual) {
      toast(`You’re on the latest version of stylr (v${APP_VERSION}).`);
    }
  } catch {
    if (manual) toast('Couldn’t check for updates. Are you online?');
  }
}

async function applyUpdate() {
  if (exporting) { toast('Finish or cancel the export first, then update.'); return; }
  const screen = document.querySelector('.screen.active')?.dataset.screen ?? 'home';
  const hasEdit = state.clips.length > 0 && screen !== 'home';
  if (hasEdit && !draftsEnabled && !confirm('Your phone is too low on storage to keep this edit through the update. Update anyway?')) return;
  const button = $('update-now');
  button.disabled = true;
  button.textContent = 'Updating…';
  engine.stop();
  stopPreview();
  if (hasEdit && draftsEnabled) {
    await Promise.allSettled([...pendingMedia]);
    await saveMetaNow();
  }
  try { sessionStorage.setItem('stylr.afterUpdate', JSON.stringify({ screen: hasEdit ? screen : 'home', at: Date.now() })); } catch {}
  // Let the new service worker take over first, so the reload gets the new version's files.
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    await registration?.update();
    const incoming = registration?.installing || registration?.waiting;
    if (incoming) {
      incoming.postMessage({ type: 'skip-waiting' });
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 4000);
        navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  } catch {}
  location.reload();
}

async function afterUpdate() {
  let info = null;
  try {
    info = JSON.parse(sessionStorage.getItem('stylr.afterUpdate'));
    sessionStorage.removeItem('stylr.afterUpdate');
  } catch {}
  if (!info || Date.now() - info.at > 5 * 60_000) return;
  if (info.screen && info.screen !== 'home') await resumeDraft({ screen: info.screen });
  toast(`Updated ✨ You’re on the latest stylr (v${APP_VERSION}).`);
}

$('update-now').addEventListener('click', applyUpdate);
$('update-later').addEventListener('click', () => { $('update-banner').hidden = true; });
$('check-updates').addEventListener('click', () => checkForUpdate({ manual: true }));
$('app-version').textContent = `v${APP_VERSION}`;
document.addEventListener('visibilitychange', () => { if (!document.hidden && !updateShown) checkForUpdate(); });
setInterval(() => { if (!document.hidden && !updateShown) checkForUpdate(); }, 15 * 60_000);
setTimeout(checkForUpdate, 3000);
afterUpdate();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// Exposed for debugging and automated smoke tests.
window.stylr = { state, engine };
