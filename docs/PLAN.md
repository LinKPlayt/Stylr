# stylr: Product & Development Plan

> **stylr** turns your own clips into beat-synced, 15–45 second vertical edits with a
> relatable quote or funny thought on screen, ready to post to TikTok, Reels and Shorts.

---

## 1. The product in one sentence

Pick a few videos of yourself → pick a sound → pick (or write) a quote → stylr cuts the
footage on the beat, overlays the text in a native-looking style, and exports a
1080×1920 video you can post in seconds.

### Who it's for
Creators who want a steady stream of "aesthetic B-roll + text" posts: the "me walking
in slow-mo with a relatable caption" format. They have plenty of footage of
themselves, but editing in CapCut takes 20+ minutes per post.

### What makes the format go viral (and how stylr supports it)
| Viral ingredient | How stylr handles it |
|---|---|
| Hook in the first second | Quote is on screen from frame 1; opening shot is held longer so it can be read |
| Rhythm / satisfying cuts | On-device beat detection; every cut lands on a beat |
| Relatability | Curated quote library + "write your own" + (later) AI-generated lines |
| Setup → payoff | Two-part quotes: the punchline appears on a downbeat partway through |
| Rewatches / loops | Edit length snaps to a beat so the loop is seamless |
| Native look | TikTok-style text (outline / shadow / boxed), kept clear of the app's UI zones |
| Trending audio | "No sound" mode: cut to a BPM grid, then add the trending sound inside TikTok |

---

## 2. Tech decisions

| Area | Choice | Why |
|---|---|---|
| Platform | Native iOS, **SwiftUI**, iOS 17+ | Best video performance, Photos access, `@Observable` |
| Video engine | **AVFoundation** (`AVMutableComposition`, `AVVideoComposition`, `AVAssetExportSession`) | Hardware accelerated, on-device, free |
| Text burn-in | `AVVideoCompositionCoreAnimationTool` + pre-rendered text images | Same image in preview and export, so what you see is what you get |
| Beat detection | Custom on-device DSP (spectral flux → autocorrelation tempo → dynamic-programming beat tracker) | Private, offline, no per-use cost |
| Project file | **XcodeGen** (`project.yml`) | Readable diffs, no merge conflicts in `.pbxproj` |
| Backend (later) | Lightweight serverless API | Only needed for AI quotes, accounts, templates |

Everything in the MVP runs **on the phone**. No server, no upload, no cost per edit.

---

## 3. Architecture (what's in the repo today)

```
Stylr/
├── App/
│   ├── StylrApp.swift        App entry, navigation (Home → Clips → Sound → Quote → Editor)
│   ├── EditorModel.swift     All edit state + actions (import, analyze, rebuild, export)
│   └── Theme.swift           Colors, gradient, primary button
├── Models/
│   ├── EditOptions.swift     EditLength (15/30/45), CutPace, TextStyle & options
│   ├── Quote.swift           Quote + categories (supports setup/punchline)
│   └── Media.swift           VideoClip, SoundTrack, errors
├── Services/
│   ├── AudioDecoder.swift    Any audio/video file → mono 11 kHz samples
│   ├── FFT.swift             Small radix-2 FFT
│   ├── BeatDetector.swift    Tempo, beat times, downbeats, per-beat energy
│   ├── BeatAnalysis.swift    Beat map + "best 15/30/45s section of the song" picker
│   ├── EditPlanner.swift     Beats + clips → edit decision list (deterministic per seed)
│   ├── QuoteLibrary.swift    Bundled quotes
│   └── MediaImport.swift     Photos picker import, save to Photos, tap tempo
├── Rendering/
│   ├── VideoComposer.swift   EditPlan → AVComposition (9:16 aspect-fill) → MP4 export
│   ├── QuoteRenderer.swift   Text → image, layout, TextMotion (pulse/pop) shared by preview+export
│   └── PreviewPlayer.swift   Looping AVPlayer + playhead clock for the overlay
├── Views/                    SwiftUI screens
└── Resources/Quotes.json     42 original starter quotes
StylrTests/                   Beat detector + planner unit tests
```

### The pipeline
```
 Photos clips ─┐
               ├─► EditPlanner ──► EditPlan ──► VideoComposer.build ──► AVPlayer preview
 Song ─► AudioDecoder ─► BeatDetector ─► BeatAnalysis ┘                  │   + SwiftUI text overlay
                                                                          ▼
 Quote + TextStyle ─► QuoteRenderer ─► QuoteOverlay ───────────► VideoComposer.export ─► MP4 ─► Photos / Share
```

Key design rules:
- **Planning is pure and deterministic.** `EditPlanner` has no AVFoundation dependency,
  is fully unit tested, and the same seed always gives the same edit. "Remix" = new seed.
- **Preview and export share their math.** Text animation is a pure function of time
  (`TextMotion`), sampled at 30fps for export, so the post matches the preview.
- **Never block the main thread.** Audio analysis runs in a detached task; building a
  composition is metadata-only and fast.

---

## 4. Roadmap

### Phase 0: Foundation ✅ (this commit)
- [x] Project scaffold (SwiftUI, XcodeGen, iOS 17)
- [x] Import up to 20 clips from Photos (no permission prompt needed)
- [x] Sound: import a song from Files, pull audio from a video, or "no sound" + BPM / tap tempo
- [x] On-device beat + downbeat detection; auto-picks the most energetic section of the song
- [x] Beat-synced planner: Chill / Steady / Hype cut pace, longer hook shot, slow-mo for short clips
- [x] 15 / 30 / 45s lengths that end on a beat (clean loops)
- [x] Quote library (6 categories, setup + punchline format) + write-your-own
- [x] Text looks (outline / shadow / boxed), 4 fonts, 3 safe positions, beat-pulse & pop-in motion
- [x] Live looping preview with in-sync text overlay
- [x] 1080×1920 30fps MP4 export → save to Photos / share sheet
- [x] Unit tests for the beat detector and planner

### Phase 1: MVP polish → TestFlight (≈2–3 weeks)
- [ ] Run on device; tune beat detection against 20–30 real songs (hip-hop, pop, EDM, R&B)
- [ ] Onboarding (3 screens) + sample clips so first-time users can try it instantly
- [ ] Safe-zone overlay toggle in the editor (shows where TikTok/IG UI will cover)
- [ ] Trim the song start manually (drag waveform) in addition to auto "best part"
- [ ] Drag to reposition text; text size slider; text color presets
- [ ] Drafts: save/restore projects (SwiftData) and copy clips into app storage
- [ ] Haptics on beat during preview; polish animations and empty states
- [ ] Error handling for iCloud-only videos, HDR/Dolby Vision clips, very long clips
- [ ] App icon, launch screen, App Store screenshots
- [ ] TestFlight build to 10–20 creators; collect feedback

### Phase 2: Smart editing (the "wow" features)
- [ ] **Subject-aware crop:** Vision person/face detection keeps you centered when
      cropping landscape clips to 9:16
- [ ] **Best-moment picker:** score each second of footage (motion, faces, sharpness,
      exposure) and use the best parts instead of random ranges
- [ ] **Energy-matched pacing:** slower cuts in verses, faster cuts in the chorus/drop
- [ ] **Beat effects:** zoom punch, flash, shake, RGB split, speed ramps, landing on beats
- [ ] Transitions on downbeats (whip, zoom, fade-through-white)
- [ ] Performance: move FFT to Accelerate/vDSP; render effects with a custom Metal compositor
- [ ] Optional: keep original clip audio (voice) mixed under the music

### Phase 3: Content engine
- [ ] **AI quote generator:** pick a vibe (funny / deep / savage / wholesome) + topic,
      get 10 fresh lines. Use a backend proxy to an LLM API; never ship API keys in the app
- [ ] Viral text formats as templates: "POV:", "me when…", "nobody: / me:",
      "things that just make sense", "red flags / green flags", list reveals
- [ ] Word-by-word / line-by-line text reveals timed to beats
- [ ] Auto caption + hashtag suggestions for the post itself
- [ ] Weekly refreshed quote packs (pulled from backend, no app update needed)

### Phase 4: Growth & monetization
- [ ] Direct share to TikTok (TikTok OpenSDK Share Kit) and Instagram Reels
- [ ] Batch mode: "make me 5 edits" from the same clips with different quotes
- [ ] Templates gallery / trending formats feed
- [ ] Freemium with StoreKit 2: free = 3 exports/day + small "made with stylr" watermark;
      **stylr Pro** = unlimited, no watermark, AI quotes, premium effects/fonts
- [ ] Analytics (privacy-friendly) on funnel: import → export → share
- [ ] Referral: "remove watermark for a week when a friend joins"

---

## 5. Music & licensing (important)

- Apple Music / Spotify tracks are DRM-protected and **cannot** be put into exported
  videos. Commercial songs can't be bundled in the app either.
- MVP approach (already built):
  1. **User-imported audio** (Files or audio pulled from their own video). The user is
     responsible for the rights, the same model CapCut and InShot use.
  2. **"No sound" mode:** export silent, cut on a BPM grid, then add the trending sound
     inside TikTok/IG, which handles licensing. This is often the *best* option for
     reach, because trending sounds get boosted.
- Later: license a royalty-free catalog (e.g. Epidemic Sound / Artlist partner APIs) for
  built-in "stylr sounds", each with pre-computed beat maps.

## 6. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Beat detection misses on some genres | Tap-tempo/BPM fallback exists; tune with a real-song test set; allow manual nudge |
| Export slow on older iPhones | 30fps H.264, preset export; Metal compositor in Phase 2 |
| Rotated / HDR / variable-frame-rate clips render oddly | Orientation handled via `preferredTransform`; add HDR→SDR tone mapping + device tests in Phase 1 |
| Quotes feel generic | Write-your-own + AI generator + fresh packs |
| App Store rejection (user content, music) | No bundled copyrighted music; clear permission strings; no account needed for MVP |

## 7. Definition of done for v1.0 (App Store)
1. A first-time user goes from opening the app to a saved video in **under 60 seconds**.
2. Cuts are audibly on beat for ≥ 90% of a 30-song test set.
3. Export of a 45s edit takes < 15s on an iPhone 12.
4. No crashes in TestFlight for a week with 20+ testers.
