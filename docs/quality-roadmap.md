# Making stylr's videos 10× better: research, what shipped, what's next

This note covers what "10× better" means for a beat-synced edit, what we measured, what
version 12 changed, and what further gains would need (including models we could add).
Sources are at the end.

## What makes an edit feel good

An edit that feels professional gets four things right, roughly in this order of impact:

1. **The cuts hit the beat in the saved file**, not just in the preview. People notice sound
   arriving *after* the picture much sooner than sound arriving before it. ITU-R BT.1359
   puts the detection thresholds at about 45 ms (sound early) and 125 ms (sound late). Long
   before that point, a cut that's a frame or two late already feels "off". A cut a little
   early is safer than a cut a little late.
2. **The cuts follow the music's structure**, not only its pulse: change shots on the bar
   (beats 1 and 3), always change on the drop, and cut faster when the song is loud.
3. **The transitions move with the music**: mostly crisp cuts, with a few musical accents
   (a whip or push-in on a phrase, a flash on the drop, a soft dissolve in quiet parts).
   Transitions on every cut feel cheap.
4. **It starts in the right place**: a short build-up, then the drop a few seconds in, so
   the edit has a payoff inside the first ~5 seconds.

On top of that, the app has to feel instant: opening, previewing and exporting shouldn't
make anyone wait.

## Where stylr stood (v10) and what v12 changed

| Area | v10 | v12 | How it was checked |
|---|---|---|---|
| Beat timing in the saved video | Screen recording (MediaRecorder) while the song plays. A one-time calibration corrects the phone's recording delay, but each cut still lands wherever the recorder samples the canvas (±1 frame of jitter, plus any calibration error) | **Frame-exact export** with WebCodecs. Every frame is drawn for the exact moment it shows in the file, and the song is mixed separately, sample-exact. Cuts land within **half a frame** of the beat on every device, with no calibration | Automated test (same container, same edit): click-track song + red/blue clips, export, find every colour change in the file. **Screen recorder: cuts 4–98 ms after the beat (median 30 ms), 26.9 fps with dropped frames. Frame-exact: all 13 cuts at +5 ms, zero spread, a full 30 fps.** Audio length matches the edit to the millisecond |
| Transitions | Hard cuts only (plus zoom/flash/shake beat effects) | **Six real transitions** (whip pan, push-in zoom, spin, flash, dissolve, glitch) with motion blur, chosen from the music: Smart, Smooth, Soft or Cuts only | Unit tests (fit between shots, never overlap, never repeat a move twice in a row, glitches stay rare); frame strip of each transition reviewed; playback test with no errors |
| Cut placement | On beats, with the pace following the song's energy | **On the bar**: steady cuts on beats 1 and 3, slow cuts on the 1. **Always a cut on the drop** | Unit tests |
| Start point | The most energetic stretch of the song | **Build-up → drop**: picks a start a few seconds before the biggest energy jump, so the payoff comes early (falls back to the most energetic stretch when the song has no clear drop) | Unit tests |
| Export quality | 1080p or 720p, the recorder's default bitrate | 1080p at 12 Mbps, **1080p 60 fps** at 16 Mbps, or 720p at 6 Mbps; a keyframe every second; MP4 (H.264 + AAC on iPhone) | Test: 1080×1920 MP4 with sound; 60 fps falls back to 30 fps (with a message) where the encoder can't keep up |
| Opening the app | Network-first: every launch waited on the network for each file (250–500 ms per file on the live site) | **Cache-first offline app**: the whole app is saved on the phone on first visit. Reopening takes ~56 ms with **zero** network requests, and it works offline. Updates still arrive through the in-app **Update now** banner | Service-worker upgrade tests (live v10 → new version, and new → newer): warm open timing, offline open, update replaces the cache |
| First load | 15 modules discovered one import at a time | All modules **preloaded in parallel**; code **minified** at deploy (−76 KB); the export muxer (64 KB gzipped) loads only when the editor opens | Shell test (every module is preloaded and precached) |

### How the frame-exact export works

- The videos still play in real time, because seeking video frame by frame is slow on
  iPhone. On each display frame, the engine draws every output frame that's due. Frame *k*
  shows the edit at the middle of its time on screen, (k + ½)/fps, and is stamped *k*/fps.
- Frames go to the hardware H.264 encoder through Mediabunny's `CanvasSource`. The song
  is rendered with an `OfflineAudioContext` (same start point, same fades), then encoded
  to AAC (Opus where AAC isn't available) and muxed into a fast-start MP4.
- **Where it runs:** with the song, it needs WebCodecs audio encoding, which arrived in
  Safari 26 (iOS 26). Video-only exports ("export without the song") work from iOS 16.4.
  Anywhere else, stylr uses the screen recorder as before, including its one-time sync
  calibration.
- **Safety:** if the encoder falls behind (more than a second at 30 fps, half a second at
  60 fps), stylr stops rather than risk running out of memory. At 60 fps it retries at 30 fps and remembers this for the
  phone. For any other error it falls back to the screen recorder and uses it from then
  on. **More → Re-tune beat sync** resets all of this.

## What would make it better still

These are ranked by expected impact per unit of work. Everything here keeps stylr free and
on-device. None of it needs a server GPU.

### 1. Neural beat and downbeat tracking (the biggest remaining timing win)

stylr's beat tracker is hand-built signal processing: onset envelope, tempo by
autocorrelation, a beat grid, then per-beat refinement. On music with a clear kick drum
it's within a couple of milliseconds. On the hard cases, it can pick the wrong "1" of the
bar or half/double the tempo: syncopated trap, songs with tempo drift, live recordings,
and intros without drums. The in-app ½×/2×/shift/"move the 1" fixes exist for these cases.

**Beat This!** (CPJKU, ISMIR 2024, MIT licence) is the current state of the art for beat
*and* downbeat tracking, and it needs no hand-tuned post-processing (no DBN).

- The small model has ~2.1M parameters and an ONNX export of about 10 MB. That fits
  Cloudflare Pages' 25 MiB per-file limit, so it can be hosted for free.
- It would run in a Web Worker with onnxruntime-web (WASM SIMD; WebGPU on newer iPhones).
  The input is a log-mel spectrogram, which we'd compute in JS.
- It would load lazily, only when a song is analysed, and be cached by the service worker
  after first use.
- Its beats would be snapped to drum attacks with our existing per-beat refinement (the
  model works at 50 frames per second, 20 ms steps). The current tracker stays as the
  instant fallback while the model loads, and for when it can't run.
- Expected gain: correct downbeats (the "1") on far more songs. That is exactly what the
  new bar-aligned cuts and drop detection depend on.

**Status: blocked pending your OK.** The weights are published on Hugging Face. This build
environment's safety check refused the download (it was treated as fetching third-party
code and weights without your explicit approval), so this release doesn't include them.
The environment's network allowlist now includes `huggingface.co`. To go ahead, approve
downloading the Beat This! small ONNX weights (MIT licence) and serving them from stylr's
own site.

### 2. Better shots, not just better timing

- **Pick each clip's best moment.** Score candidate windows on-device: motion energy from
  frame differences, sharpness (Laplacian variance), exposure, and face presence. Put
  high-motion shots on loud beats and calm shots in quiet parts. A light version needs
  only canvas reads; face presence could use a small detector (MediaPipe BlazeFace,
  ~200 KB, WASM).
- **Smart vertical crop.** Follow the person in landscape clips instead of centre-cropping
  (the same face or pose detector, smoothed over time).
- **Motion-matched transitions.** Whip in the direction the camera is already moving,
  using coarse optical flow at the cut.

### 3. Speed ramps and faster-than-real-time export

The video *decoder* side of WebCodecs (Safari 16.4+) would let stylr decode frames itself
instead of playing `<video>` elements in real time. That enables:

- slow-motion ramps into the drop and freeze frames on the beat
- exports faster than real time (no "keep stylr open while it renders")
- exact frames even at 60 fps on slower phones

The cost is a demuxer for iPhone MOV/MP4 files (Mediabunny includes one) and careful memory
management on older phones.

### 4. Training our own model

"Training stylr" to edit like a top creator would need a dataset of thousands of edits
with labels: where the cuts are, which shots were chosen, and how well each post performed.
It would also need GPU time and a way to collect data without uploading anyone's videos,
which conflicts with stylr's privacy promise. Pre-trained open models (1 and 2 above) plus
music-aware rules capture most of the gain without any of that. We don't recommend custom
training at this stage.

## Sources

- Safari 26 release notes (WebCodecs `AudioEncoder`/`AudioDecoder`):
  https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes
- WebCodecs browser support: https://caniuse.com/webcodecs
- WebCodecs codec selection (MDN): https://developer.mozilla.org/en-US/docs/Web/API/WebCodecs_API/Codec_selection
- Mediabunny (MPL-2.0; successor to mp4-muxer): https://github.com/Vanilagy/mediabunny,
  https://github.com/Vanilagy/mp4-muxer
- ITU-R BT.1359-1, relative timing of sound and vision:
  https://www.itu.int/dms_pubrec/itu-r/rec/bt/R-REC-BT.1359-1-199811-I!!PDF-E.pdf
- Audio-visual synchrony perception study: https://arxiv.org/pdf/2212.01686
- Beat This! paper: https://arxiv.org/html/2407.21658v1; package: https://pypi.org/project/beat-this/;
  ONNX export: https://huggingface.co/musetric/beat-this-onnx
