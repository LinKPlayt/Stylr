# stylr

An iPhone app that turns videos of you into **beat-synced 15–45 second edits with a
relatable quote on screen**, ready for TikTok, Reels and Shorts.

**Clips → Sound → Quote → Preview → Export.** Everything runs on the phone.

- 🎵 On-device beat detection; every cut lands on the beat, and the edit starts at the most energetic part of the song
- ✂️ Chill / Steady / Hype cut pace, 15 / 30 / 45s lengths that loop cleanly
- 💬 Quote library + write your own; add a punchline and it drops on a downbeat
- 🔤 TikTok-style text (outline / shadow / boxed), beat-pulse & pop-in animation
- 📱 1080×1920 MP4 export → Save to Photos or share
- 🔇 "No sound" mode: cut to a BPM (tap tempo), then add a trending sound in TikTok

See **[docs/PLAN.md](docs/PLAN.md)** for the full product plan, architecture and roadmap.

## Getting started

Requirements: a Mac with **Xcode 16+**, and an iPhone on iOS 17+ (the simulator works too,
but drag a few videos into its Photos app first).

```bash
brew install xcodegen      # one-time
xcodegen generate          # creates Stylr.xcodeproj from project.yml
open Stylr.xcodeproj
```

Then in Xcode: select the **Stylr** target → *Signing & Capabilities* → choose your team,
pick your iPhone, and press **Run**. Run the tests with **⌘U**.

> Re-run `xcodegen generate` after adding or removing files. The `.xcodeproj` is
> generated, not committed.

## Project layout

```
Stylr/App         App entry, navigation, EditorModel (state), theme
Stylr/Models      Edit options, quotes, media types
Stylr/Services    Audio decoding, beat detection, edit planner, quote library, imports
Stylr/Rendering   AVFoundation composition/export, quote rendering, preview player
Stylr/Views       SwiftUI screens
StylrTests        Unit tests (beat detector, planner)
```
