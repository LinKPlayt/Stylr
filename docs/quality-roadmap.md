# Making stylr's videos 10× better: research, what shipped, what's next

This note covers what "10× better" means for a beat-synced edit, what we measured, what
versions 12 and 13 changed, and what further gains would need (including models we could add).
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

### How the frame-exact export works (version 14)

- **Offline, from decoded footage.** Version 12 drew export frames while the clips played in
  `<video>` elements in real time. Whenever the phone fell behind, the same video frame was
  drawn again (a freeze) and the next one skipped, and a slow encoder ended the export
  ("couldn't keep up") and fell back to the screen recorder. Version 14 no longer plays
  anything during an export: each clip is demuxed and decoded with Mediabunny's
  `VideoSampleSink` (WebCodecs `VideoDecoder`), and frame *k* is built from the exact frame
  of footage that belongs at (k + ½)/fps. The encoder is awaited for every frame, so a slow
  phone takes longer but never drops, repeats or slows a frame.
- **Where a clip can't be decoded** (a codec the phone's WebCodecs doesn't offer), that
  clip's frames come from seeking a `<video>` element to each frame's time: slower, still exact.
- Frames go to the hardware H.264 encoder through `CanvasSource` with the encoder in
  quality mode and a keyframe every second. The song is rendered with an
  `OfflineAudioContext` (same start point, same fades), encoded to AAC (Opus where AAC
  isn't available) and muxed into a fast-start MP4.
- **Where it runs:** with the song, it needs WebCodecs audio encoding, which arrived in
  Safari 26 (iOS 26). Video-only exports ("export without the song") work from iOS 16.4.
  Anywhere else, stylr records the live playback as before, including its one-time sync
  calibration.
- **Safety:** if anything fails mid-export, that one video is recorded instead, and the next
  export tries the exact path again. Cancel works at any frame.

## What version 14 changed: smooth video and better shots

| Area | v13 | v14 | How it was checked |
|---|---|---|---|
| Frozen frames in the saved video | Frames drawn from live playback: **8.3% repeated frames, 29 skipped**, every shot opened on a frozen frame, 60 fps clips juddered. With the CPU slowed 4×, the export stopped and fell back to the screen recorder: **9.2 fps** | Offline render from decoded footage: **0 repeated, 0 skipped**, a true 30 fps (or 60) even with the CPU slowed 4× (it just took 28 s for a 15 s edit instead of 10 s) | Barcode clips (every frame carries its own number), exported and decoded frame by frame: each shot checked for repeats, skips and speed |
| Slow motion | Short clips were stretched up to 1.6× slower to fill a shot (visible as low frame rate) | **Every video plays at its real speed.** A shot longer than the clip is split on a beat (or half-beat) into two shots instead | Unit tests; every exported shot measured at 1.00× |
| Choosing the footage | A random window of each clip | **Best moments:** each clip is measured on the phone (sharpness, exposure, contrast, motion, every ¼ s at 54×96). The opening shot and the drop shot get the strongest moments, lively moments go where the song is loud and calm ones where it's quiet, and footage is not reused until a clip runs out | Unit tests; browser test with a clip whose sharp, lively part is in the middle: the opening shot comes from that part, and 95% of it is used before weaker parts |
| Manual control | Trim a clip | **Shots tab:** tap any shot to choose its clip and the exact part (live loop of the part, a bar showing the clip's best moments). Picks survive Remix and are saved with the draft; "Let stylr pick" undoes one | Browser test: the picked part appears frame-exact in the export, stays after Remix and reopening |
| Live preview | Shots started from a seek at the cut, so each began frozen for a few frames; slow phones froze 6.6–11% of frames | Each shot's video starts just before its cut and is only re-seeked when it drifts more than 0.6 s: **1.0–2.4%** frozen frames with the CPU slowed 4× (0% unslowed) | Barcode clips played in the preview and read back from the canvas |
| Export bitrate | 12 Mbps (16 at 60 fps, 6 at 720p) | **16 Mbps** (24 at 60 fps, 8 at 720p) | Measured ~15 Mbps on a 15 s export |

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

**Status: shipped in version 13.** How it works in stylr:

- The model is the small Beat This! checkpoint (`small0`, 2,099,736 parameters) as an ONNX
  file with a fixed 1500×128 input (10.6 MB; it loads in about a second, against 2.6 s for
  the variable-size export). Two independent conversions of the same checkpoint were
  compared: all 115 weight tensors and all outputs are identical.
- The log-mel front end is ported to JavaScript (`neural-core.js`) and matches the
  reference to within 6·10⁻¹¹. Splitting into 30-second windows, stitching ("keep first")
  and peak picking follow the `beat-this` 1.1.0 package. On a test song and a 5-minute pop
  song, the in-browser beats and downbeats were identical to the Python reference.
- It runs in a module worker with onnxruntime-web 1.31.1 (WebAssembly SIMD, one thread),
  about 3–4 s per 30-second window on the test machine (not yet measured on an iPhone), and
  pauses while a video exports. The regular tracker's beats are used immediately, so
  nothing waits for the model.
- Post-processing: beats closer than 0.55 of a beat are dropped, beats the network skipped
  (quiet bars, half-time sections) are filled in at the measured beat length, every beat is
  snapped to its drum attack with the existing refinement, and the bar's "1" is the beat
  position most of the network's downbeats agree on. If the network finds no steady beat,
  the regular tracker's result stays.
- The result is saved with the draft, so reopening an edit doesn't run the model again.
  Undo restores the regular tracker's beats and remembers that choice.
- Hosting: the model and runtime are served from stylr's own site (from Workers KV in the
  embedded deploy) with year-long caching, and the service worker keeps them in their own
  cache, so app updates don't download them again.

On the 5-minute test song the two trackers agreed on tempo (143.8 vs 142.7 BPM) and on 79%
of the downbeats; the network was steadier through the half-time sections, where the
regular tracker's beats ran 20–35 ms late.

### 2. Better shots, not just better timing

**Status: the best-moment picker shipped in version 14** (sharpness, exposure, contrast and
motion; no face detection yet), with the Shots tab for choosing parts by hand.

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

**Status: the decoder side shipped in version 14**: exports decode the clips themselves, so
they are exact at any frame rate on any phone and no longer tied to real time. Speed ramps
and freeze frames on the beat are still to do.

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
- Beat This! paper: https://arxiv.org/html/2407.21658v1; code: https://github.com/CPJKU/beat_this;
  package: https://pypi.org/project/beat-this/
- ONNX exports of the small0 checkpoint: https://huggingface.co/openmirlab/beat-this-onnx (the one
  stylr ships, input fixed to 1500 frames), cross-checked against an independent conversion
  on Hugging Face (identical weights and outputs)
- onnxruntime-web (MIT): https://onnxruntime.ai/docs/tutorials/web/
