// Getting a picked video into a <video> element reliably on iPhone.
//
// iOS Safari has had several bugs with blob: URLs for video (events that never fire, frames
// that never decode after load(), stalls on range requests). So a clip is tried in up to three
// ways, keeping the first that shows a frame:
//   1. a blob: URL (fast, works almost everywhere; never call load() on it)
//   2. the same file served by our service worker at /media/<id> with byte ranges
//   3. srcObject = the Blob (Safari accepts Blobs there)
// A clip whose duration is known (from the element or the file header) is kept even if no
// frame has decoded yet: iOS often waits for the first tap before decoding anything.
import { probeVideo } from './probe.js';

const TYPES = { mov: 'video/quicktime', qt: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v', webm: 'video/webm', '3gp': 'video/3gpp', mkv: 'video/x-matroska' };

/** Gives a file a MIME type if the picker left it empty (Safari needs one to play a Blob). */
export function typedBlob(file, name = file.name ?? '') {
  if (file.type) return file;
  const ext = (/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? '').toLowerCase();
  return new Blob([file], { type: TYPES[ext] ?? 'video/mp4' });
}

export function makeVideo(pool) {
  const el = document.createElement('video');
  el.muted = true;
  el.defaultMuted = true;
  el.playsInline = true;
  el.setAttribute('playsinline', '');
  el.setAttribute('webkit-playsinline', '');
  el.setAttribute('muted', '');
  el.preload = 'auto';
  el.disablePictureInPicture = true;
  pool.appendChild(el);
  return el;
}

/** Points an element at a source: { kind: 'src', value: url } or { kind: 'srcObject', value: blob }. */
export function attach(el, source) {
  if (source.kind === 'srcObject') {
    el.removeAttribute('src');
    el.srcObject = source.value; // throws where Blobs aren't accepted
  } else {
    if ('srcObject' in el && el.srcObject) el.srcObject = null;
    el.src = source.value;
  }
}

/**
 * Waits until the element has a frame (readyState >= 2), errors, or times out.
 * Resolves to the readyState reached, or -1 on a media error.
 */
export let playBlocked = false;

export function settle(el, timeout, { acceptMetadata = true } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const events = ['loadedmetadata', 'loadeddata', 'canplay', 'durationchange', 'progress', 'seeked'];
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      clearTimeout(nudge);
      events.forEach((e) => el.removeEventListener(e, check));
      el.removeEventListener('error', fail);
      resolve(value);
    };
    const check = () => {
      if (el.readyState >= 2 && el.videoWidth) finish(el.readyState);
      else if (acceptMetadata && playBlocked && el.readyState >= 1) finish(el.readyState);
    };
    const fail = () => finish(-1);
    const timer = setTimeout(() => finish(el.error ? -1 : el.readyState), timeout);
    const poll = setInterval(check, 200);
    // iOS may not decode anything for a paused video; a muted inline play() nudges it.
    const nudge = setTimeout(() => {
      const p = el.play();
      if (p) {
        p.then(() => { playBlocked = false; el.pause(); }).catch((error) => {
          // Autoplay refused (e.g. Low Power Mode): iOS won't decode a frame until a tap,
          // so waiting longer or trying other ways won't help. Settle for the metadata.
          if (error?.name === 'NotAllowedError') {
            playBlocked = true;
            if (acceptMetadata && el.readyState >= 1) finish(el.readyState);
          }
        });
      }
    }, 700);
    events.forEach((e) => el.addEventListener(e, check));
    el.addEventListener('error', fail);
    check();
  });
}

/** Hands the file to the service worker and returns its /media/ URL, or null. */
export async function workerUrl(id, blob) {
  const worker = navigator.serviceWorker?.controller;
  if (!worker) return null;
  try {
    await new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => reject(new Error('worker timeout')), 3000);
      channel.port1.onmessage = () => { clearTimeout(timer); resolve(); };
      worker.postMessage({ type: 'media', id, blob }, [channel.port2]);
    });
    return `/media/${encodeURIComponent(id)}`;
  } catch {
    return null;
  }
}

export function dropWorkerMedia(id) {
  navigator.serviceWorker?.controller?.postMessage({ type: 'media-drop', id });
}

// The way that worked last is tried first for the next clip, so a phone that needs the
// service worker doesn't wait on the blob URL for every clip.
let preferred = null;

/** Which ways to try, in order. `?media=worker` (or srcObject/blob) forces one, for testing. */
function strategies() {
  const forced = new URLSearchParams(location.search).get('media');
  const all = ['blob', 'worker', 'srcObject'];
  if (all.includes(forced)) return [forced];
  return preferred ? [preferred, ...all.filter((k) => k !== preferred)] : all;
}

/**
 * Loads a picked video into a new element in `pool`.
 * @returns {Promise<{el, source, duration, width, height, ready}>}
 */
export async function loadVideo(pool, file, id, { stepTimeout = 4500 } = {}) {
  const blob = typedBlob(file);
  const probing = probeVideo(blob);
  const el = makeVideo(pool);
  let blobUrl = null;
  let best = null; // { source, state }
  let attached = null;

  for (const kind of strategies()) {
    let source = null;
    if (kind === 'blob') source = { kind: 'src', value: (blobUrl = URL.createObjectURL(blob)), revoke: true };
    if (kind === 'worker') {
      const url = await workerUrl(id, blob);
      if (url) source = { kind: 'src', value: url, worker: true };
    }
    if (kind === 'srcObject' && 'srcObject' in el) source = { kind: 'srcObject', value: blob };
    if (!source) continue;
    try {
      attach(el, source);
      attached = source;
    } catch {
      continue;
    }
    const state = await settle(el, stepTimeout);
    if (state >= 2) { best = { source, state }; preferred = kind; break; }
    if (state >= 1 && Number.isFinite(el.duration) && (!best || best.state < 1)) best = { source, state };
    if (best && playBlocked) break; // no frames until a tap, whichever way we load it
  }

  const probe = await probing;
  if (!best) {
    if (!probe || !blobUrl) {
      el.remove();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      dropWorkerMedia(id);
      throw new Error('unsupported');
    }
    best = { source: { kind: 'src', value: blobUrl, revoke: true }, state: 0 };
  }
  if (attached !== best.source) {
    try { attach(el, best.source); } catch {}
    await settle(el, 2500);
  }
  if (blobUrl && best.source.value !== blobUrl) URL.revokeObjectURL(blobUrl);
  if (!best.source.worker) dropWorkerMedia(id);

  let duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : probe?.duration ?? 0;
  if (!duration && el.duration === Infinity) duration = await measureStreamDuration(el);
  if (!(duration >= 0.3)) {
    el.remove();
    if (best.source.revoke) URL.revokeObjectURL(best.source.value);
    throw new Error('too short');
  }
  return {
    el,
    blob,
    source: best.source,
    duration,
    width: el.videoWidth || probe?.width || 0,
    height: el.videoHeight || probe?.height || 0,
    ready: best.state >= 2,
  };
}

/** Some files (e.g. recorded WebM) report an Infinity duration until you seek to the end. */
async function measureStreamDuration(el) {
  await new Promise((resolve) => {
    const done = () => { clearTimeout(timer); el.removeEventListener('durationchange', check); el.removeEventListener('seeked', check); resolve(); };
    const check = () => { if (Number.isFinite(el.duration)) done(); };
    const timer = setTimeout(done, 3000);
    el.addEventListener('durationchange', check);
    el.addEventListener('seeked', check);
    el.currentTime = 1e7;
  });
  const duration = Number.isFinite(el.duration) ? el.duration : 0;
  try { el.currentTime = 0; } catch {}
  return duration;
}

/** Another element playing the same source (a clip used back to back needs two). */
export function cloneVideo(pool, source) {
  const el = makeVideo(pool);
  try { attach(el, source); } catch { el.src = source.value; }
  return el;
}

export function disposeVideo(el) {
  try {
    el.pause();
    if ('srcObject' in el) el.srcObject = null;
    el.removeAttribute('src');
    el.load(); // releases the decoder (safe here: we're dropping it)
  } catch {}
  el.remove();
}

/** A small cover image for the clip grid, or null if no frame is available yet. */
export async function grabThumbnail(el, time) {
  if (el.readyState < 1) return null;
  try {
    if (Math.abs(el.currentTime - time) > 0.05) {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); el.removeEventListener('seeked', done); resolve(); };
        const timer = setTimeout(done, 2500);
        el.addEventListener('seeked', done);
        el.currentTime = time;
      });
    }
    // Safari can fire 'seeked' before the frame is ready to draw.
    await new Promise((r) => setTimeout(r, 120));
    if (el.readyState < 2 || !el.videoWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 180;
    canvas.height = 320;
    const scale = Math.max(180 / el.videoWidth, 320 / el.videoHeight);
    const w = 180 / scale, h = 320 / scale;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(el, (el.videoWidth - w) / 2, (el.videoHeight - h) / 2, w, h, 0, 0, 180, 320);
    const px = ctx.getImageData(0, 0, 180, 320).data;
    let lit = 0;
    for (let i = 0; i < px.length; i += 4 * 97) if (px[i] + px[i + 1] + px[i + 2] > 24) lit++;
    if (lit === 0) return null; // all black: frame not really there yet
    return canvas.toDataURL('image/jpeg', 0.7);
  } catch {
    return null;
  }
}
