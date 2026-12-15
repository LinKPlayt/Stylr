// Runs the Beat This! network off the main thread (onnxruntime-web, WebAssembly, one thread).
// Messages in:  {type: 'analyze', id, samples}  mono 22050 Hz Float32Array (transferred)
//               {type: 'cancel', id}                 (the song was replaced)
//               {type: 'pause'} / {type: 'resume'}   (paused while a video exports)
// Messages out: {id, progress} · {id, result: {beats, downbeats, ms}} · {id, error} · {paused}
import * as ort from '../vendor/ort-1.31.1/ort.wasm.min.mjs';
import { NEURAL, aggregate, beatsFromLogits, chunkAt, chunkStarts, logMel } from './neural-core.js';

const MODEL_URL = new URL('../models/beat-this-small0.onnx', import.meta.url).href;

ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which the app doesn't use
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = new URL('../vendor/ort-1.31.1/', import.meta.url).href;

let session = null;
let paused = false;
let wake = null;
// Lets 'pause' and 'cancel' messages in (a window's run doesn't give way to them by itself),
// then waits while paused.
const gate = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (paused) await new Promise((resolve) => { wake = resolve; });
};
const cancelled = new Set();
function check(id) {
  if (cancelled.has(id)) throw new Error('cancelled');
}

async function getSession() {
  session ??= ort.InferenceSession.create(MODEL_URL, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
    .catch((error) => { session = null; throw error; });
  return session;
}

async function analyze(id, samples) {
  check(id);
  const started = performance.now();
  const mel = logMel(samples);
  const model = await getSession();
  const starts = chunkStarts(mel.frames);
  const windows = [];
  for (let i = 0; i < starts.length; i++) {
    await gate();
    check(id);
    const input = new ort.Tensor('float32', chunkAt(mel, starts[i]), [1, NEURAL.chunk, NEURAL.mels]);
    const out = await model.run({ spect: input });
    windows.push({ start: starts[i], beat: out.beat.data, downbeat: out.downbeat.data });
    postMessage({ id, progress: (i + 1) / starts.length });
  }
  const { beats, downbeats } = beatsFromLogits(aggregate(windows, mel.frames));
  return { beats, downbeats, ms: Math.round(performance.now() - started) };
}

// One analysis at a time, in order.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  // This runs between windows, never during one: answering means the CPU is free now.
  if (data.type === 'pause') { paused = true; postMessage({ paused: true }); return; }
  if (data.type === 'resume') { paused = false; wake?.(); wake = null; return; }
  if (data.type === 'cancel') { cancelled.add(data.id); return; }
  if (data.type !== 'analyze') return;
  queue = queue.then(() => analyze(data.id, data.samples)
    .then((result) => postMessage({ id: data.id, result }))
    .catch((error) => postMessage({ id: data.id, error: String(error?.message ?? error) }))
    .finally(() => cancelled.delete(data.id)));
};
