// Frame-exact export with WebCodecs (Safari 26+ on iPhone; Chrome and Edge elsewhere).
//
// Every frame of the file is rendered from the exact frame of footage it should show: the clips
// are decoded frame by frame (not played), drawn for the moment the frame shows in the file, and
// encoded, and the song is mixed separately, sample-exact. So motion is perfectly smooth (no
// repeated or skipped frames, whatever the phone's speed), and cuts land on the beat by
// construction. It isn't tied to real time: a fast phone renders faster than the edit plays, a
// slow one takes longer, and the result is the same.
//
// Loaded only when exporting (the muxer and demuxers are the biggest part of stylr).
import {
  AudioBufferSource, BlobSource, BufferTarget, CanvasSource, Input, MATROSKA, MP4, Mp4OutputFormat, Output, QTFF,
  VideoSampleSink, WEBM, canEncodeAudio, canEncodeVideo,
} from '../vendor/mediabunny.js';
import { exportFrames } from './planner.js';

const SAMPLE_RATE = 48000;

/**
 * What this browser can encode for an exact export, or null (then the screen recorder is used).
 * @param {{width: number, height: number, fps: number, bitrate: number, audio: boolean}} options
 * @returns {Promise<null|{video: string, audio: string|null}>}
 */
export async function exactSupport({ width, height, bitrate, audio }) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined' || typeof OfflineAudioContext === 'undefined') return null;
  try {
    if (!(await canEncodeVideo('avc', { width, height, bitrate }))) return null;
    if (!audio) return { video: 'avc', audio: null };
    // AAC everywhere it exists (iPhone, Mac, Windows); Opus where AAC can't be encoded.
    for (const codec of ['aac', 'opus']) {
      if (await canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: SAMPLE_RATE, bitrate: 192_000 })) return { video: 'avc', audio: codec };
    }
  } catch {}
  return null;
}

/** The song as it plays in the edit (from the chosen start, with the same short fades). */
export async function renderSong(buffer, { musicStart, duration }) {
  const length = Math.ceil(duration * SAMPLE_RATE);
  const ctx = new OfflineAudioContext(2, length, SAMPLE_RATE);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  const gain = ctx.createGain();
  const fade = Math.min(0.35, duration);
  gain.gain.setValueAtTime(0, 0);
  gain.gain.linearRampToValueAtTime(1, 0.015);
  gain.gain.setValueAtTime(1, duration - fade);
  gain.gain.linearRampToValueAtTime(0, duration);
  source.connect(gain);
  gain.connect(ctx.destination);
  source.start(0, musicStart, duration);
  return ctx.startRendering();
}

const FORMATS = [MP4, QTFF, WEBM, MATROSKA];

/**
 * Opens a clip for frame-by-frame decoding, or returns null when this browser can't decode it
 * (then its frames come from its <video>, seeked to each one: slower, just as exact).
 */
export async function openClip(file) {
  if (typeof VideoDecoder === 'undefined' || !file) return null;
  let input = null;
  try {
    input = new Input({ source: new BlobSource(file), formats: FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw new Error('no decodable video');
    // Timestamps in the file can start after 0; a <video>'s currentTime 0 is its first frame.
    const offset = Math.max(0, await track.getFirstTimestamp());
    return { input, sink: new VideoSampleSink(track), offset };
  } catch {
    try { input?.dispose(); } catch {}
    return null;
  }
}

/** Frames of one shot, in order: decoded (`sink`) or seeked on its <video> (`el`). */
function shotFrames(source, times) {
  if (source.sink) {
    const it = source.sink.samplesAtTimestamps(times.map((t) => t + source.offset));
    return { next: async () => { const r = await it.next(); return r.done || !r.value ? null : { sample: r.value }; }, close: () => it.return?.() };
  }
  if (source.photo) {
    let i = 0;
    return { next: async () => ({ photo: source.photo, time: times[i++] }), close: () => {} };
  }
  const el = source.el;
  let i = 0;
  return {
    async next() {
      const time = times[i++];
      if (Math.abs(el.currentTime - time) > 1e-4 || el.readyState < 2) await seek(el, time);
      return el.readyState >= 2 && el.videoWidth ? { image: el, width: el.videoWidth, height: el.videoHeight } : null;
    },
    close: () => {},
  };
}

function seek(el, time) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); el.removeEventListener('seeked', done); resolve(); };
    const timer = setTimeout(done, 4000);
    el.addEventListener('seeked', done);
    el.pause();
    el.currentTime = time;
  });
}

/**
 * Renders the engine's current edit into an MP4, frame by frame from decoded footage.
 * @param {import('./engine.js').Engine} engine  configured, at the export resolution
 * @param {{fps: number, bitrate: number, codecs: {video: string, audio: string|null}, song: AudioBuffer|null,
 *          clips: {id: string, file?: Blob, photo?: boolean, duration: number, els: any[]}[],
 *          onProgress?: (fraction: number) => void}} options
 * @returns {Promise<Blob>}
 */
export async function exportExact(engine, { fps, bitrate, codecs, song, clips, onProgress }) {
  const { duration, musicStart, segments } = engine.plan;
  const byId = new Map(clips.map((c) => [c.id, c]));
  const frames = exportFrames(engine.plan, fps, new Map(clips.map((c) => [c.id, c.duration])));

  // Each shot's frames, in order (a shot also shows during a blend on the other side of its cut).
  const times = segments.map(() => []);
  const last = segments.map(() => -1);
  frames.forEach((f, k) => {
    for (const use of [f.cur, f.other]) {
      if (!use) continue;
      times[use.seg].push(use.time);
      last[use.seg] = k;
    }
  });

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const video = new CanvasSource(engine.canvas, { codec: codecs.video, bitrate, keyFrameInterval: 1, latencyMode: 'quality' });
  output.addVideoTrack(video, { frameRate: fps });
  let audio = null;
  if (song && codecs.audio) {
    audio = new AudioBufferSource({ codec: codecs.audio, bitrate: 256_000 });
    output.addAudioTrack(audio);
  }
  const sources = new Map(); // clip id -> decoder (or its <video>)
  const open = new Map(); // shot index -> its frames
  const sourceFor = async (clip) => {
    if (!sources.has(clip.id)) {
      if (clip.photo) sources.set(clip.id, { photo: clip.els[0] });
      else sources.set(clip.id, (await openClip(clip.file)) ?? { el: clip.els[0] });
    }
    return sources.get(clip.id);
  };
  const frameOf = async (use) => {
    if (!use) return null;
    let reader = open.get(use.seg);
    if (!reader) {
      reader = shotFrames(await sourceFor(byId.get(segments[use.seg].clipId)), times[use.seg]);
      open.set(use.seg, reader);
    }
    return reader.next();
  };

  engine.stop();
  engine.cancelled = false;
  engine.recording = true;
  try {
    await output.start();
    if (audio) {
      await audio.add(await renderSong(song, { musicStart, duration }));
      audio.close();
    }
    for (let k = 0; k < frames.length; k++) {
      if (engine.cancelled) throw new Error('Export cancelled.');
      const f = frames[k];
      const cur = await frameOf(f.cur);
      const other = await frameOf(f.other);
      engine.renderFrame(f.t, cur, other);
      cur?.sample?.close();
      other?.sample?.close();
      // Captures the canvas now; waits only if the encoder has a backlog (memory stays flat).
      await video.add(k / fps, 1 / fps);
      for (const [seg, reader] of open) if (last[seg] <= k) { reader.close(); open.delete(seg); }
      onProgress?.((k + 1) / frames.length);
    }
    video.close();
    await output.finalize();
  } catch (error) {
    try { await output.cancel(); } catch {}
    throw error;
  } finally {
    engine.recording = false;
    for (const reader of open.values()) { try { reader.close(); } catch {} }
    for (const s of sources.values()) { try { s.input?.dispose(); } catch {} }
  }
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}
