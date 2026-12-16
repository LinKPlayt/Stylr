// Plays an edit plan in real time onto a canvas (video + quote) with the music: the preview.
// Each shot's video starts a moment before its cut, so it is already moving when it appears.
// Exports draw the same picture frame by frame from decoded footage (renderFrame, driven by
// exporter.js); where the phone can't encode video itself, record() captures the live playback
// with MediaRecorder instead.
import { fxAt } from './fx.js';
import { applyLook } from './looks.js';
import { kenBurns, settle } from './media.js';
import { segmentIndexAt } from './planner.js';
import { CANVAS_W, drawOverlay, drawSafeZones } from './text.js';
import { NEEDS_OTHER, drawShots, transitionAt } from './transitions.js';

let audioCtx = null;
const PREROLL = 0.3; // seconds a shot's video starts before its cut

export function audioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    audioCtx = new Ctx();
  }
  return audioCtx;
}

/** Call from a tap handler: lets audio play (even with the silent switch on, where supported). */
export async function unlockAudio() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  const ctx = audioContext();
  if (ctx.state !== 'running') {
    try { await ctx.resume(); } catch {}
  }
}

export function decodeAudio(arrayBuffer) {
  const ctx = audioContext();
  return new Promise((resolve, reject) => {
    const result = ctx.decodeAudioData(arrayBuffer, resolve, reject);
    if (result && typeof result.then === 'function') result.then(resolve, reject);
  });
}

/** A click track (accented downbeats) so "no sound" edits can be previewed with a beat. */
export function makeClickBuffer(plan) {
  const ctx = audioContext();
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil((plan.duration + 0.5) * rate), rate);
  const data = buffer.getChannelData(0);
  const downbeats = new Set(plan.downbeatTimes.map((t) => t.toFixed(3)));
  for (const t of plan.beatTimes) {
    const accent = downbeats.has(t.toFixed(3));
    const freq = accent ? 1600 : 1000;
    const start = Math.floor(t * rate);
    const length = Math.floor(0.03 * rate);
    for (let i = 0; i < length && start + i < data.length; i++) {
      data[start + i] += Math.sin((2 * Math.PI * freq * i) / rate) * Math.exp(-i / (0.006 * rate)) * (accent ? 0.6 : 0.35);
    }
  }
  return buffer;
}

export function pickRecordingType() {
  if (typeof MediaRecorder === 'undefined') return null;
  const types = [
    'video/mp4;codecs="avc1.42E01E, mp4a.40.2"',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return types.find((t) => MediaRecorder.isTypeSupported?.(t)) ?? '';
}

export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.frameCanvas = document.createElement('canvas'); // last good video frame
    this.frameCtx = this.frameCanvas.getContext('2d');
    // The shot on the other side of a cut (its first or last frame), for blend transitions.
    this.otherCanvas = document.createElement('canvas');
    this.otherCtx = this.otherCanvas.getContext('2d');
    this.otherValid = null; // { index, side: 'pre' | 'post' }
    this.plan = null;
    this.overlay = null;
    this.fx = 'none';
    this.look = 'natural';
    this.showGuides = false;
    this.recording = false;
    this.playing = false;
    this.onTime = null;
    this.onStateChange = null;
    this.frameInterval = 1 / 60; // measured from the display's refresh (120Hz on newer iPhones)
    // How far ahead of the audio a recorded frame is drawn, so cuts land on the beat in the
    // file: the canvas is sampled at 30fps, so a cut drawn on time would show up to a frame late.
    this.exportLead = 1 / 60;
    this._tick = this._tick.bind(this);
    this.setResolution(CANVAS_W);
  }

  setResolution(width) {
    if (this.canvas.width === width) return;
    const height = Math.round((width * 16) / 9);
    for (const c of [this.canvas, this.frameCanvas, this.otherCanvas]) { c.width = width; c.height = height; }
    for (const g of [this.frameCtx, this.otherCtx]) { g.fillStyle = '#000'; g.fillRect(0, 0, width, height); }
    this.otherValid = null;
  }

  /** @param {{plan, clips, audioBuffer, clickBuffer, overlay, animation, pulseTimes, fx}} edit */
  configure(edit) {
    this.stop();
    Object.assign(this, edit);
    this.stillTime = 0; // a new edit starts from the top
    this.lastT = null;
    // Beat effects (zoom punch, shake) only on plain cuts: a transition is its own effect.
    this.cutTimes = edit.plan.segments.filter((s) => s.timelineStart > 0 && !s.transition).map((s) => s.timelineStart);
    this.otherValid = null;
    const byId = new Map(edit.clips.map((c) => [c.id, c]));
    const uses = new Map();
    // Each segment gets a <video> element. A clip used back-to-back alternates between two
    // elements so the next shot can be pre-seeked while the current one plays.
    this.segmentVideos = edit.plan.segments.map((seg) => {
      const clip = byId.get(seg.clipId);
      const n = uses.get(clip.id) ?? 0;
      uses.set(clip.id, n + 1);
      return clip.els[n % clip.els.length];
    });
  }

  /**
   * Makes sure every clip in the edit has a decoded frame (iOS may hold off until asked),
   * so exports don't start on frozen or black shots. Resolves to the number still not ready.
   */
  async prepare(timeout = 8000) {
    const els = [...new Set(this.segmentVideos ?? [])];
    const waiting = els.filter((el) => el.readyState < 2);
    await Promise.all(waiting.map((el) => settle(el, timeout, { acceptMetadata: false })));
    return els.filter((el) => el.readyState < 2).length;
  }

  setOverlay(overlay, animation, pulseTimes) {
    Object.assign(this, { overlay, animation, pulseTimes });
    this.redraw();
  }

  /** Live options that don't need a rebuild. */
  setOptions(options) {
    Object.assign(this, options);
    this.redraw();
  }

  /** Changes the colour look; a paused frame is graded again from its video. */
  setLook(look) {
    this.look = look;
    if (!this.playing && this.plan) this.showStill(this.stillTime ?? 0);
  }

  /** Repaints the paused frame (e.g. while dragging the text). */
  redraw() {
    if (!this.playing && this.plan) this._composite(this.stillTime ?? 0);
  }

  /** Shows a still frame (used before the first play and after settings change). */
  async showStill(t = 0) {
    if (!this.plan) return;
    t = Math.min(Math.max(0, t), this.plan.duration - 0.001);
    this.stillTime = t;
    this.lastT = null;
    const i = segmentIndexAt(this.plan, t);
    const seg = this.plan.segments[i];
    const el = this.segmentVideos[i];
    const target = seg.sourceStart + (t - seg.timelineStart) * (seg.sourceDuration / seg.timelineDuration);
    if (Math.abs(el.currentTime - target) > 0.05) {
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); el.removeEventListener('seeked', done); resolve(); };
        const timer = setTimeout(done, 1500);
        el.addEventListener('seeked', done);
        el.currentTime = target;
      });
    }
    this._captureVideo(el);
    this._composite(t);
  }

  /** Plays the edit from `from` seconds (resuming after a pause or a scrub). */
  play({ loop = true, from = 0 } = {}) {
    this._stopPlayback();
    if (!this.plan) return;
    const { duration, musicStart } = this.plan;
    if (this.recording || !(from > 0) || from >= duration - 0.1) from = 0;
    this.loop = loop;
    this.segIndex = -1;
    this.prerolled = null;
    this.current = null;
    const lead = 0.12;
    this._enterSegment(segmentIndexAt(this.plan, from), from, false);

    const ctx = audioContext();
    // Exports only ever contain the song; the metronome is a preview aid.
    const buffer = this.audioBuffer ?? (this.recording ? null : this.clickBuffer);
    this.useAudioClock = Boolean(buffer) && ctx.state === 'running';
    if (buffer) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      const gain = ctx.createGain();
      source.connect(gain);
      gain.connect(ctx.destination);
      if (this.recordDestination) gain.connect(this.recordDestination);
      const start = ctx.currentTime + lead;
      const left = duration - from;
      const fade = Math.min(0.35, left);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(1, start + 0.015); // no click at the first sample
      gain.gain.setValueAtTime(1, start + left - fade);
      gain.gain.linearRampToValueAtTime(0, start + left);
      source.start(start, (this.audioBuffer ? musicStart : 0) + from, left);
      this.source = source;
      this.audioOrigin = start - from; // edit time 0 is `from` seconds before the start
    }
    this.perfOrigin = performance.now() / 1000 + lead - from;
    this.playing = true;
    this.onStateChange?.(true);
    this.raf = requestAnimationFrame(this._tick);
  }

  stop() {
    this._stopPlayback();
    if (this.playing) {
      this.playing = false;
      // Remember where it paused: the next play continues from here, and redraws match the frame.
      if (!this.recording && this.lastT != null) this.stillTime = this.lastT;
      this.onStateChange?.(false);
    }
  }

  /** Edit time of the audio being heard right now (not just processed). */
  get time() {
    if (!this.useAudioClock) return performance.now() / 1000 - this.perfOrigin;
    const ctx = audioContext();
    if (this.recording) return ctx.currentTime - this.audioOrigin; // the file gets samples as processed
    // Speakers (and above all Bluetooth headphones) play audio a little after it's processed.
    const processed = ctx.currentTime;
    const stamp = ctx.getOutputTimestamp?.();
    if (stamp && stamp.contextTime > 0 && stamp.performanceTime > 0) {
      const heard = stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000;
      // Trust it only if it's plausible: a little behind what's been processed, never ahead.
      if (heard <= processed + 0.03 && heard >= processed - 0.6) return heard - this.audioOrigin;
    }
    return processed - Math.min(0.5, (ctx.outputLatency || 0) + (ctx.baseLatency || 0)) - this.audioOrigin;
  }

  /** Frames are drawn for the moment they'll be seen: next screen refresh, or next captured frame. */
  get lead() {
    if (!this.recording) return this.frameInterval;
    return this.recordDestination ? this.exportLead : 1 / 60; // silent files: just centre cuts on frames
  }

  /** Renders the whole edit once in real time and returns the recorded video. */
  async record({ onProgress, fps = 30, bitrate = 10_000_000 } = {}) {
    if (!this.plan) throw new Error('Nothing to export yet.');
    const mimeType = pickRecordingType();
    if (mimeType === null || !this.canvas.captureStream) {
      throw new Error('This browser can’t record video. Update iOS to 14.5 or newer and use Safari.');
    }
    const stream = this.canvas.captureStream(fps);
    if (this.audioBuffer && this.exportAudio !== 'none') {
      this.recordDestination = audioContext().createMediaStreamDestination();
      for (const track of this.recordDestination.stream.getAudioTracks()) stream.addTrack(track);
    }
    const options = { videoBitsPerSecond: bitrate, audioBitsPerSecond: 192_000 };
    if (mimeType) options.mimeType = mimeType;
    const recorder = new MediaRecorder(stream, options);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });

    this.recorder = recorder;
    this.onProgress = onProgress;
    this.cancelled = false;
    this.recording = true;
    this.play({ loop: false });
    await stopped;

    this.recording = false;
    stream.getTracks().forEach((t) => t.stop());
    this.recordDestination = null;
    this.recorder = null;
    this.onProgress = null;
    if (this.cancelled) throw new Error('Export was interrupted. Keep stylr open on screen while it renders.');
    const type = recorder.mimeType || mimeType || 'video/mp4';
    return new Blob(chunks, { type: type.split(';')[0] });
  }

  /**
   * Draws edit time t of an export from given footage (decoded frames, not the playing videos):
   * `cur` is the shot on screen, `other` the shot on the other side of a cut during a blend.
   * Footage: {sample} (a decoded frame), {image, width, height} (e.g. a paused video), or
   * {photo, time}. Missing footage keeps the previous frame.
   */
  renderFrame(t, cur, other = null) {
    this.lastT = t;
    if (cur) this._paint(cur, this.frameCanvas, this.frameCtx);
    const live = Boolean(other) && this._paint(other, this.otherCanvas, this.otherCtx);
    this._composite(t, live);
  }

  /**
   * Measures this phone's recording delay between picture and sound (it differs by browser and
   * device; ~0.1s in Chrome). Records 2.4 silent seconds of a canvas that flips colour exactly on
   * three clicks, then finds the clicks and the flips in the file. Returns the delay in seconds,
   * or null if it couldn't be measured. Nothing is played out loud.
   */
  async calibrate(pool) {
    const ctx = audioContext();
    const mimeType = pickRecordingType();
    if (ctx.state !== 'running' || mimeType === null || !HTMLCanvasElement.prototype.captureStream) return null;
    // Same size and kind of picture as the export (encoder load changes the delay), with a big
    // black/white square in the middle that flips on each click.
    const canvas = document.createElement('canvas');
    canvas.width = this.canvas.width;
    canvas.height = this.canvas.height;
    const W = canvas.width, H = canvas.height;
    const g = canvas.getContext('2d');
    const stream = canvas.captureStream(30);
    const dest = ctx.createMediaStreamDestination();
    for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
    const rate = ctx.sampleRate;
    const clickAt = [0.6, 1.2, 1.8];
    const buffer = ctx.createBuffer(1, Math.ceil(rate * 2.6), rate);
    const data = buffer.getChannelData(0);
    for (const t of clickAt) {
      const start = Math.floor(t * rate);
      for (let i = 0; i < rate * 0.03; i++) data[start + i] = 0.8 * Math.sin((2 * Math.PI * 900 * i) / rate) * Math.exp(-i / (rate * 0.006));
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(dest);
    const origin = ctx.currentTime + 0.12;
    source.start(origin);
    // Frames stop while the app is in the background, which would spoil the measurement.
    let interrupted = document.hidden;
    const onHide = () => { if (document.hidden) interrupted = true; };
    document.addEventListener('visibilitychange', onHide);
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
    await new Promise((resolve) => {
      const frame = () => {
        const t = ctx.currentTime - origin; // the same clock an export uses
        if (recorder.state === 'inactive' && t >= 0) recorder.start();
        const flips = clickAt.filter((c) => c <= t).length;
        g.drawImage(this.frameCanvas, 0, 0, W, H);
        g.fillStyle = flips % 2 ? '#fff' : '#000';
        g.fillRect(W * 0.2, H * 0.3, W * 0.6, H * 0.4);
        if (t >= 2.4) { recorder.stop(); resolve(); } else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    await stopped;
    document.removeEventListener('visibilitychange', onHide);
    stream.getTracks().forEach((track) => track.stop());
    source.disconnect();
    if (interrupted) return null;
    const blob = new Blob(chunks, { type: (recorder.mimeType || mimeType || 'video/mp4').split(';')[0] });
    try {
      // Sound: where the clicks start in the file.
      const audio = await decodeAudio(await blob.arrayBuffer());
      const pcm = audio.getChannelData(0);
      const clicks = [];
      for (let i = 0, last = -Infinity; i < pcm.length; i++) {
        if (Math.abs(pcm[i]) > 0.2 && i - last > audio.sampleRate * 0.3) { clicks.push(i / audio.sampleRate); last = i; }
      }
      // Picture: when the colour flips, frame by frame.
      const flips = await colourFlips(blob, pool);
      const offsets = flips.map((t) => {
        let best = Infinity;
        for (const c of clicks) if (Math.abs(t - c) < Math.abs(best)) best = t - c;
        return best;
      }).filter((o) => Math.abs(o) < 0.4).sort((a, b) => a - b);
      if (offsets.length < 2 || offsets.at(-1) - offsets[0] > 0.08) return null;
      return offsets[offsets.length >> 1];
    } catch {
      return null;
    }
  }

  /** Stops an export in progress. */
  cancelRecording() {
    this.cancelled = true; // an offline export checks this between frames
    if (!this.recorder) return;
    this.cancelled = true;
    this._finishRecording();
    this.stop();
  }

  // ---- internals ----

  _tick(stamp) {
    if (!this.playing) return;
    if (this.lastStamp && stamp > this.lastStamp) {
      const dt = (stamp - this.lastStamp) / 1000;
      if (dt > 0.005 && dt < 0.05) this.frameInterval += (dt - this.frameInterval) * 0.1;
    }
    this.lastStamp = stamp;
    const t = this.time;
    const { duration } = this.plan;

    if (this.recorder && this.recorder.state === 'inactive' && t >= 0) this.recorder.start();

    if (t >= duration) {
      if (this.loop) { this.play({ loop: true }); return; }
      this._renderAt(duration - 0.001);
      this._finishRecording();
      this.stop();
      return;
    }
    this._renderAt(Math.min(duration - 0.001, Math.max(0, t + this.lead)));
    if (t >= 0) {
      this.onTime?.(t);
      this.onProgress?.(t / duration);
    }
    this.raf = requestAnimationFrame(this._tick);
  }

  _finishRecording() {
    if (this.recorder && this.recorder.state !== 'inactive') this.recorder.stop();
    else if (this.recorder) this.recorder.onstop?.();
    this._stopPlayback();
  }

  _renderAt(t) {
    this.lastT = t;
    const i = segmentIndexAt(this.plan, t);
    if (i !== this.segIndex) this._enterSegment(i, t, true);
    const el = this.current;
    const seg = this.plan.segments[i];
    if (el && !el.photo) {
      // Never play past the shot's footage (e.g. a tiny trimmed clip slowed down less than asked,
      // since browsers can't play slower than 0.5×): hold its last frame instead.
      const endAt = seg.sourceStart + seg.sourceDuration;
      if (el.currentTime >= endAt - 0.02) {
        if (!el.paused) el.pause();
        if (el.currentTime > endAt + 0.05) { try { el.currentTime = Math.max(seg.sourceStart, endAt - 0.03); } catch {} }
      } else if (el.paused && this.playing && this.time >= 0) {
        el.play().catch(() => {});
      } else if (this.playing && !el.paused && !el.seeking) {
        this._keepInSync(el, seg, t);
      }
    } else if (el && el.paused && this.playing && this.time >= 0) {
      el.play().catch(() => {});
    }
    if (this.playing) this._preroll(i, t);
    this._captureVideo(this.current);
    this._composite(t);
    // Tell the app when a shot is waiting for its video (shows "Loading…").
    const stalled = Boolean(this.current && this.current.readyState < 2);
    if (stalled !== this.stalled) { this.stalled = stalled; this.onStall?.(stalled); }
  }

  _enterSegment(i, t, play) {
    const seg = this.plan.segments[i];
    const el = this.segmentVideos[i];
    const tr = seg.transition;
    if (tr && NEEDS_OTHER.has(tr.type) && i === this.segIndex + 1 && t - seg.timelineStart < tr.duration * (1 - tr.pre)) {
      // Blend across the cut: keep the old shot's last frame, start from the new shot's first
      // frame (already captured before the cut) until its video catches up.
      const pre = this.otherValid?.index === i && this.otherValid.side === 'pre';
      [this.frameCanvas, this.otherCanvas] = [this.otherCanvas, this.frameCanvas];
      [this.frameCtx, this.otherCtx] = [this.otherCtx, this.frameCtx];
      this.otherValid = { index: i, side: 'post' };
      if (!pre) this.frameCtx.drawImage(this.otherCanvas, 0, 0); // no first frame yet: start from the old one
    }
    if (this.current && this.current !== el) this.current.pause();
    const rate = seg.sourceDuration / seg.timelineDuration;
    const expected = seg.sourceStart + (t - seg.timelineStart) * rate;
    // A pre-rolled shot that started a little late catches up by playing faster (a seek would
    // freeze it); anything else that's off is seeked.
    const behind = expected - el.currentTime;
    if (!(this.prerolled === i && !el.paused && behind > -0.05 && behind < PREROLL + 0.1) && Math.abs(behind) > 0.12) el.currentTime = expected;
    el.playbackRate = Math.min(2, Math.max(0.5, rate));
    if (play) el.play().catch(() => {});
    this.current = el;
    this.segIndex = i;
    // Pre-seek the next shot so the cut is instant.
    const next = this.plan.segments[i + 1];
    const nextEl = this.segmentVideos[i + 1];
    if (next && nextEl && nextEl !== el) {
      nextEl.pause();
      // A little before its first frame, for the pre-roll (see _preroll).
      nextEl.currentTime = Math.max(0, next.sourceStart - PREROLL * (next.sourceDuration / next.timelineDuration));
      if (this.prerolled === i + 1) this.prerolled = null;
    }
  }

  /**
   * Re-syncs a shot only if it's far off the song's clock: small offsets (a pre-rolled shot that
   * started a moment late) stay, since fixing them means a seek (a visible stutter) or a speed-up.
   */
  _keepInSync(el, seg, t) {
    const drift = el.currentTime - (seg.sourceStart + (t - seg.timelineStart) * (seg.sourceDuration / seg.timelineDuration));
    if (Math.abs(drift) > 0.6) el.currentTime -= drift;
  }

  /**
   * Starts the next shot's video a moment before its cut (it was pre-seeked to just before its
   * first frame when this shot began), so it's already moving at the cut: a video started on the
   * cut shows its first frame late, then runs behind the music.
   */
  _preroll(i, t) {
    const next = this.plan.segments[i + 1];
    const el = this.segmentVideos[i + 1];
    if (!next || !el || el === this.current || el.photo || this.prerolled === i + 1 || el.seeking || el.readyState < 2) return;
    const seg = this.plan.segments[i];
    const left = seg.timelineStart + seg.timelineDuration - t;
    const rate = next.sourceDuration / next.timelineDuration;
    if (left > (next.sourceStart - el.currentTime) / rate) return;
    this.prerolled = i + 1;
    el.playbackRate = Math.min(2, Math.max(0.5, rate));
    el.play().catch(() => {});
  }

  /** Copies the current video frame (cropped to fill 9:16) into the frame buffer. */
  _captureVideo(el, canvas = this.frameCanvas, ctx = this.frameCtx) {
    if (!el || el.readyState < 2 || !el.videoWidth) return false; // keep the last good frame
    return this._paint(el.photo ? { photo: el, time: el.currentTime } : { image: el, width: el.videoWidth, height: el.videoHeight }, canvas, ctx);
  }

  /** Draws footage cropped to fill the 9:16 frame, then grades it. */
  _paint(src, canvas, ctx) {
    const { width: W, height: H } = canvas;
    let draw;
    if (src.photo) {
      // Photos are already 9:16; zoom in slowly while they're on screen.
      const kb = kenBurns(src.photo, src.time);
      const w = W * kb.scale, h = H * kb.scale;
      const x = (W - w) / 2 + kb.dx * W, y = (H - h) / 2 + kb.dy * H;
      draw = () => ctx.drawImage(src.photo.img, x, y, w, h);
    } else if (src.sample) {
      draw = () => src.sample.drawWithFit(ctx, { fit: 'cover' }); // applies the phone's rotation too
    } else {
      const vw = src.width, vh = src.height;
      const scale = Math.max(W / vw, H / vh);
      const sw = W / scale, sh = H / scale;
      draw = () => ctx.drawImage(src.image, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
    }
    try {
      // Exports scale with the best filter (sharper detail from 4K footage); previews stay light.
      ctx.imageSmoothingQuality = this.recording ? 'high' : 'low';
      draw();
      applyLook(ctx, W, H, this.look, draw);
      return true;
    } catch {
      return false;
    }
  }

  /** The transition at t, if it can be drawn (blends need the other shot's frame). */
  _transitionAt(t) {
    if (!this.plan) return null;
    const tr = transitionAt(this.plan.segments, t, segmentIndexAt(this.plan, t));
    if (!tr || !NEEDS_OTHER.has(tr.type)) return tr;
    const side = tr.u < 0 ? 'pre' : 'post';
    if (side === 'pre' && this.otherValid?.index !== tr.index) {
      // Before the cut: the incoming shot's first frame (its video waits, pre-seeked).
      const el = this.segmentVideos[tr.index];
      if (el && !el.seeking && this._captureVideo(el, this.otherCanvas, this.otherCtx)) this.otherValid = { index: tr.index, side };
    }
    return this.otherValid?.index === tr.index && this.otherValid.side === side ? tr : null;
  }

  _composite(t, liveOther = false) {
    const { ctx, canvas } = this;
    const W = canvas.width, H = canvas.height;
    const fx = fxAt(t, this.fx, this.cutTimes ?? [], this.plan?.downbeatTimes ?? []);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (fx.scale !== 1 || fx.dx || fx.dy) {
      const k = W / CANVAS_W;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
      ctx.setTransform(fx.scale, 0, 0, fx.scale, W / 2 - (W / 2) * fx.scale + fx.dx * k, H / 2 - (H / 2) * fx.scale + fx.dy * k);
    }
    const tr = liveOther ? transitionAt(this.plan.segments, t, segmentIndexAt(this.plan, t)) : this._transitionAt(t);
    ctx.imageSmoothingQuality = this.recording ? 'high' : 'low';
    drawShots(ctx, W, H, this.frameCanvas, this.otherCanvas, tr, t);
    if (fx.scale !== 1 || fx.dx || fx.dy) ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (fx.flash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${fx.flash})`;
      ctx.fillRect(0, 0, W, H);
    }
    const k = W / CANVAS_W;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    drawOverlay(ctx, this.overlay, t, this.animation, this.pulseTimes ?? []);
    if (this.showGuides && !this.recording) drawSafeZones(ctx);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  _stopPlayback() {
    cancelAnimationFrame(this.raf);
    if (this.prerolled != null) this.segmentVideos?.[this.prerolled]?.pause();
    this.prerolled = null;
    if (this.stalled) { this.stalled = false; this.onStall?.(false); }
    if (this.source) {
      try { this.source.stop(); } catch {}
      this.source.disconnect();
      this.source = null;
    }
    this.current?.pause();
  }
}

/** Times (in the file) at which a recorded calibration video flips between black and white. */
function colourFlips(blob, pool) {
  return new Promise((resolve, reject) => {
    const el = document.createElement('video');
    if (!el.requestVideoFrameCallback) { reject(new Error('no frame callbacks')); return; }
    el.muted = true;
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    const url = URL.createObjectURL(blob);
    el.src = url;
    (pool ?? document.body).appendChild(el);
    const probe = document.createElement('canvas');
    probe.width = probe.height = 10;
    const g = probe.getContext('2d', { willReadFrequently: true });
    const flips = [];
    let last = null;
    const finish = () => {
      clearTimeout(timer);
      el.pause();
      el.remove();
      URL.revokeObjectURL(url);
      resolve(flips);
    };
    const timer = setTimeout(finish, 6000);
    const onFrame = (now, meta) => {
      g.drawImage(el, 0, 0, 10, 10);
      const white = g.getImageData(5, 5, 1, 1).data[0] > 127; // inside the flipping square
      if (last !== null && white !== last) flips.push(meta.mediaTime);
      last = white;
      if (!el.ended) el.requestVideoFrameCallback(onFrame);
    };
    el.requestVideoFrameCallback(onFrame);
    el.onended = finish;
    el.onerror = () => { clearTimeout(timer); el.remove(); URL.revokeObjectURL(url); reject(new Error('unplayable')); };
    el.play().catch(() => {});
  });
}
