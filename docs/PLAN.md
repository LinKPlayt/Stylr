# stylr: Product & Development Plan

> **stylr** turns your own clips into beat-synced, 15–45 second vertical edits with a
> relatable quote or funny thought on screen, ready to post to TikTok, Reels and Shorts.

## Ground rules
- **Completely free** to run and to use. Only free services, with allowances far above our needs.
- **iPhone only, no computer.** It's a web app opened in Safari and added to the Home Screen.
- **Hosted on Cloudflare Pages** (free: unlimited bandwidth and requests for static sites).
- **Private by design.** Videos and music are processed on the phone and never uploaded.

## 1. The product
Pick a few videos of yourself → pick a sound → pick (or write, or generate) a quote →
stylr cuts the footage on the beat, overlays the text in a native-looking style, and exports
a 1080×1920 video you can save to Photos or share straight to TikTok/Instagram.

| Viral ingredient | How stylr handles it |
|---|---|
| Hook in the first second | Quote on screen from frame 1; opening shot held longer so it can be read |
| Rhythm / satisfying cuts | On-device beat detection; every cut lands on a beat |
| Relatability | Curated library + write-your-own + free AI ideas |
| Setup → payoff | Two-part quotes: the punchline appears on a downbeat |
| Rewatches / loops | Length snaps to a beat so the loop is seamless |
| Native look | TikTok-style text, kept clear of the app's UI zones |
| Trending audio | "No sound" mode: cut to a BPM grid, add the trending sound in TikTok |

## 2. The free stack

| Need | Free solution | Free allowance vs. our use |
|---|---|---|
| Hosting | Cloudflare Pages | Unlimited static requests & bandwidth, 500 deploys/month |
| AI quote ideas + captions | Cloudflare Workers AI (Gemma 4 26B, then GLM-4.7 Flash, then Llama 3.3 70B) via Pages Functions | 10,000 neurons/day ≈ ~2,000 requests/day at ~5 neurons each; Pages Functions: 100,000 requests/day. Free plan never bills; it just stops for the day |
| Video editing | The phone's own browser: Canvas + `MediaRecorder` | Unlimited, on-device |
| Beat detection | Our own JavaScript DSP | Unlimited, on-device |
| Installing | "Add to Home Screen" (PWA) | No App Store, no $99/yr developer account |

## 3. Architecture

```
 Photos clips ─► <video> elements ─┐
                                   ├─► planner.js ─► EditPlan ─► engine.js ──► <canvas> preview
 Song / video sound ─► decodeAudio ─► beat.js ─┘                    │  (video frame + quote, 30fps)
                                                                     ▼
 Quote + style ─► text.js (rendered once) ─────────────► MediaRecorder(canvas + music) ─► MP4
                                                                     ▼
                                                     Share sheet → Save Video / TikTok / Instagram
 AI ideas: app ─► /api/quotes (Pages Function) ─► Workers AI (free) ─► falls back to built-in quotes
```

- **beat.js**: spectral-flux onsets → autocorrelation tempo (biased to ~120 BPM) →
  dynamic-programming beat tracker → downbeats from kick-drum energy → loudest section picker.
- **planner.js**: pure and deterministic (same seed = same edit; Remix = new seed). Cuts on
  beats, held hook shot, no clip twice in a row, the best part of each clip at real speed (a
  shot longer than its clip is split on a beat), punchline reveal
  on a downbeat.
- **engine.js**: real-time playback. Each shot's video is pre-seeked during the previous
  shot and starts just before its cut, so cuts are instant and never open on a frozen frame;
  the music's audio clock drives timing so video and sound stay in sync.
- **exporter.js** (version 14): the export decodes each clip itself (WebCodecs, through
  Mediabunny) and draws every output frame from the exact frame of footage, so the video is
  smooth whatever the phone's speed. Phones without WebCodecs encoding record the playback
  instead.
- **moments.js** (version 14): measures each clip's sharpness, light, contrast and movement
  in the background; the planner cuts from the best parts.
- **Tests**: 18 automated tests (beat detection, planner, AI endpoint), plus a full
  browser run-through (import → analyze → quote → preview → export, with every exported
  shot checked against the plan).

## 4. Roadmap

### Phase 0: Foundation ✅
- [x] Web app (PWA) with Home Screen install and offline support
- [x] Clip import from Photos, song/video-sound import, "No sound" with tap tempo
- [x] Beat & downbeat detection, auto "best part of the song"
- [x] Beat-synced planner: Chill/Steady/Hype, 15/30/45s, seamless loops, Remix
- [x] Quotes: library, write-your-own, two-part punchlines, free AI ideas
- [x] Text looks, fonts, safe positions, beat-pulse/pop-in
- [x] Live preview + 1080×1920 export → Save to Photos / share to TikTok/IG
- [x] Cloudflare Pages config, automated tests
- [x] Live at https://stylr-app.pages.dev
- [x] Song search (any song, 30s previews looped on the beat), any audio file, sound from video
- [x] Robust iPhone video import, clip reordering

### Phase 1: Real-phone polish (next)
- [ ] Test on a few iPhones (iOS 16/17/18) with real clips and songs; tune beat detection
- [x] Safe-zone overlay toggle (shows where TikTok's buttons/caption will sit)
- [x] Drag to reposition the quote; text size slider; color presets
- [x] Manually pick the song start (slider snapped to downbeats)
- [x] Save drafts on the phone (IndexedDB) so an edit survives closing the app
- [ ] Onboarding with sample clips so new users can try it in 10 seconds
- [x] Export quality option (720p for older phones)

### Phase 2: Smart editing (research and detail: [quality-roadmap.md](quality-roadmap.md))
- [x] Beat effects: zoom punch, flash, shake (speed ramps still to do)
- [x] Faster cuts in the chorus, slower in verses (energy-matched pacing)
- [x] Music-aware transitions (whip, push-in, spin, flash, dissolve, glitch)
- [x] Cuts on the bar, always a cut on the drop, start a few seconds before the drop
- [x] Frame-exact export (WebCodecs, iOS 26+): cuts within half a frame of the beat; 1080p 60 fps
- [x] Instant, offline app shell (cache-first service worker, preloaded and minified modules)
- [x] AI beat/downbeat check (Beat This! small, on-device, in the background; undo with one tap)
- [x] Best-moment picker: skip blurry/dark/static parts of clips (on-device frame analysis)
- [x] Shots tab: choose any shot's clip and part by hand (kept through Remix)
- [x] Smooth export: every frame from decoded footage at real speed (no freezes, no slow motion)
- [ ] Keep the face centered when cropping landscape clips (on-device face detection)
- [ ] Optional: mix the clips' original audio (voice) under the music

### Phase 3: Content engine
- [x] Viral text templates: "POV:", "me when…", "nobody: / me:", list reveals
- [x] Word-by-word and line-by-line reveals timed to beats
- [x] AI caption + hashtag suggestions for the post (same free Workers AI)
- [x] "Make another version" (remix + export) after each export
- [ ] Batch mode: "make 5 edits" from the same clips with different quotes

### Phase 4: Growth (still free)
- [ ] Shareable template links ("use this format")
- [ ] Privacy-friendly usage stats via Cloudflare Web Analytics (free)
- [ ] Custom domain (optional, about $10/yr; the only possible cost, and not needed)

## 5. Known limits & risks

| Limit | Mitigation |
|---|---|
| Export renders every frame from the original footage (can take longer than the edit on slow phones) and the screen must stay on | Progress bar, screen wake lock, clear "keep stylr open" message |
| HEVC iPhone clips: decoding them with WebCodecs in Safari isn't verified on a real phone | Clips that can't be decoded are read by seeking a video element frame by frame (slower, still exact) |
| Safari stops rendering if you switch apps mid-export | Export is cancelled cleanly with a message; just tap Export again |
| Apple Music/Spotify app songs are DRM-locked | Song search with free 30s previews (looped on the beat), any audio file, or sound from any video |
| iOS Safari blob-URL video bugs (events not firing, no frames after load()) | Three loading strategies (blob URL, service-worker range server, srcObject) + MP4/MOV header parsing; clips kept even before the first frame decodes |
| Older iPhones may drop frames at 1080p | 720p export option (More tab) |
| HDR iPhone clips can look slightly flatter after export | Browser tone-maps; acceptable for social, revisit if users notice |
| Free AI allowance runs out | Automatic fallback to built-in quotes and offline captions; resets daily |
| Workers AI retires models (Llama 3.1 8B was retired in 2026) | Three-model fallback chain; replies' `skipped` field says why a model was passed over |

## 6. Definition of done for v1.0
1. A first-time user goes from opening the link to a saved video in **under 60 seconds**.
2. Cuts are audibly on beat for ≥ 90% of a 30-song test set.
3. Works on iPhones running iOS 16+ in Safari and as a Home Screen app.
4. $0 running cost.
