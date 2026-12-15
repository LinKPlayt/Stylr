// The app's side of AI beat tracking: prepares the song (mono, 22050 Hz) and hands it to the
// worker. The worker, onnxruntime and the model (~25 MB together, ~11 MB to download) load on
// first use and are kept on the phone by the service worker after that.
import { NEURAL } from './neural-core.js';

export { neuralAnalysis } from './neural-core.js';

export const NEURAL_MAX_SECONDS = 300; // the same part of the song the regular tracker reads (prepareSamples)

let worker = null;
let paused = false;
let pauseWaiters = [];
let nextId = 1;
const pending = new Map(); // id -> {resolve, reject, onProgress}

/** Whether this browser can run the model at all. */
export function neuralSupported() {
  return typeof Worker !== 'undefined' && typeof WebAssembly === 'object' && typeof OfflineAudioContext !== 'undefined'
    && typeof WebAssembly.validate === 'function'
    // WebAssembly SIMD (iOS 16.4+): the runtime's only build needs it.
    && WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./neural-worker.js', import.meta.url), { type: 'module' });
  if (paused) worker.postMessage({ type: 'pause' });
  worker.onmessage = ({ data }) => {
    if (data.paused) { pauseWaiters.forEach((resolve) => resolve()); pauseWaiters = []; return; }
    const job = pending.get(data.id);
    if (!job) return;
    if (data.progress != null) { job.onProgress?.(data.progress); return; }
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve(data.result);
  };
  worker.onerror = (event) => {
    // A module worker that can't start (old browser) or crashed: fail everything waiting.
    event.preventDefault?.();
    for (const job of pending.values()) job.reject(new Error(event.message || 'The beat model stopped.'));
    pending.clear();
    pauseWaiters.forEach((resolve) => resolve());
    pauseWaiters = [];
    worker?.terminate();
    worker = null;
  };
  return worker;
}

/** Mono (average of the channels, like the reference) at 22050 Hz, first `maxSeconds` only. */
export async function resampleForModel(buffer, maxSeconds = NEURAL_MAX_SECONDS) {
  const seconds = Math.min(buffer.duration, maxSeconds);
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * NEURAL.sampleRate)), NEURAL.sampleRate);
  const source = ctx.createBufferSource();
  if (buffer.numberOfChannels > 2) {
    // Speaker down-mixing isn't a plain average beyond stereo: average by hand.
    const mono = ctx.createBuffer(1, buffer.length, buffer.sampleRate);
    const out = mono.getChannelData(0);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < out.length; i++) out[i] += data[i] / buffer.numberOfChannels;
    }
    source.buffer = mono;
  } else {
    source.buffer = buffer; // stereo → mono is (L + R) / 2
  }
  source.connect(ctx.destination);
  source.start();
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0).slice();
}

const aborted = () => Object.assign(new Error('cancelled'), { name: 'AbortError' });

/**
 * Beat and downbeat times for a decoded song, from the AI model.
 * @param {AudioBuffer} buffer
 * @param {{onProgress?: (p: number) => void, signal?: AbortSignal}} [options]
 * @returns {Promise<{beats: number[], downbeats: number[], ms: number, seconds: number}>}
 *   `seconds`: how much of the song was analysed (the first NEURAL_MAX_SECONDS at most)
 */
export async function findBeats(buffer, { onProgress, signal } = {}) {
  if (signal?.aborted) throw aborted();
  const samples = await resampleForModel(buffer);
  if (signal?.aborted) throw aborted();
  const seconds = samples.length / NEURAL.sampleRate;
  const id = nextId++;
  const w = getWorker();
  return new Promise((resolve, reject) => {
    const stop = () => {
      // The worker drops the job at its next window; whoever asked moves on now.
      if (!pending.delete(id)) return;
      w.postMessage({ type: 'cancel', id });
      reject(aborted());
    };
    signal?.addEventListener('abort', stop, { once: true });
    const done = () => signal?.removeEventListener('abort', stop);
    pending.set(id, {
      resolve: (result) => { done(); resolve({ ...result, seconds }); },
      reject: (error) => { done(); reject(error); },
      onProgress,
    });
    w.postMessage({ type: 'analyze', id, samples }, [samples.buffer]);
  });
}

/** Stops the worker (it seems stuck); the next check starts a fresh one. */
export function resetBeats() {
  worker?.terminate();
  worker = null;
  for (const job of pending.values()) job.reject(new Error('The beat model was restarted.'));
  pending.clear();
  pauseWaiters.forEach((resolve) => resolve());
  pauseWaiters = [];
}

/**
 * Holds the model back while something needs the whole phone (exporting), and lets it go on.
 * Pausing resolves once the worker has stopped computing (it finishes the window it's on).
 */
export function pauseBeats(pause) {
  paused = pause;
  if (!worker) return Promise.resolve();
  worker.postMessage({ type: pause ? 'pause' : 'resume' });
  if (!pause) return Promise.resolve();
  return new Promise((resolve) => {
    pauseWaiters.push(resolve);
    setTimeout(resolve, 10000); // never hold an export back for long
  });
}
