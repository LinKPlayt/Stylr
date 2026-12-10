// Frame-exact export with WebCodecs (Safari 26+ on iPhone; Chrome and Edge elsewhere).
//
// The screen-recording export (MediaRecorder) captures whatever is on the canvas while the song
// plays, so cuts land wherever the phone's recorder happens to sample them (a delay we measure
// once per phone, give or take a frame). Here every frame is drawn for the exact moment it shows
// in the file and stamped with that time, and the song is mixed separately, sample-exact. Cuts
// therefore land on the beat by construction, on every phone, with no measuring step.
//
// Loaded only when exporting (the muxer is the biggest part of stylr).
import { AudioBufferSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output, canEncodeAudio, canEncodeVideo } from '../vendor/mediabunny.js';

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

/**
 * Renders the engine's current edit into an MP4.
 * @param {import('./engine.js').Engine} engine  configured, at the export resolution
 * @param {{fps: number, bitrate: number, codecs: {video: string, audio: string|null}, song: AudioBuffer|null,
 *          onProgress?: (fraction: number) => void}} options
 * @returns {Promise<Blob>}
 */
export async function exportExact(engine, { fps, bitrate, codecs, song, onProgress }) {
  const { duration, musicStart } = engine.plan;
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const video = new CanvasSource(engine.canvas, { codec: codecs.video, bitrate, keyFrameInterval: 1 });
  output.addVideoTrack(video, { frameRate: fps });
  let audio = null;
  if (song && codecs.audio) {
    audio = new AudioBufferSource({ codec: codecs.audio, bitrate: 192_000 });
    output.addAudioTrack(audio);
  }
  let failed = null;
  const pending = new Set();
  // Stop at the first problem (the app then falls back to the screen recorder).
  const fail = (error) => {
    if (failed) return;
    failed = error;
    engine.cancelRecording(error);
  };
  try {
    await output.start();
    if (audio) {
      await audio.add(await renderSong(song, { musicStart, duration }));
      audio.close();
    }
    await engine.recordExact({
      fps,
      onProgress,
      addFrame: (timestamp, length) => {
        if (failed) return;
        // Captured right away; encoding happens in the background (hardware on iPhone).
        const done = video.add(timestamp, length).catch((error) => fail(error));
        pending.add(done);
        done.finally(() => pending.delete(done));
        // Frames waiting for the encoder hold memory (~8 MB each at 1080p): if it falls behind
        // (a second at 30 fps, half a second at 60), stop rather than run out of memory. The app
        // then tries 30 fps, or the screen recorder.
        if (pending.size > Math.min(fps, 30)) fail(Object.assign(new Error('The video encoder couldn’t keep up.'), { slow: true }));
      },
    });
    await Promise.all([...pending]);
    if (failed) throw failed;
    video.close();
    await output.finalize();
  } catch (error) {
    try { await output.cancel(); } catch {}
    throw error;
  }
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}
