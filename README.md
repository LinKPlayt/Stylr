# stylr

Turn videos of yourself into **beat-synced 15–45 second edits with a relatable quote on
screen**, ready for TikTok, Reels and Shorts.

stylr is a free web app. It runs in Safari on your iPhone (add it to your Home Screen and it
works like a normal app) and is hosted for free on Cloudflare Pages. No Mac, no App Store,
no accounts, no cost. Your videos never leave your phone: all editing happens on the device.

**Clips → Sound → Quote → Preview → Export**

- 🎵 Finds the beat of your song and cuts your clips right on it (it also picks the most energetic part of the song)
- ✂️ Chill / Steady / Hype cut speed, 15 / 30 / 45 second edits that loop cleanly
- 💬 42 built-in quotes, write your own, or get free **AI ideas** (Cloudflare Workers AI)
- 🥁 Two-part quotes: the punchline pops up on the beat drop
- 🔤 TikTok-style text (outline / shadow / boxed) with a beat pulse
- 🔇 "No sound" mode: cut to a tempo (tap along), then add a trending sound inside TikTok
- 📲 Exports a 1080×1920 video → **Save Video** to Photos or share straight to TikTok/Instagram

---

## Put it online, from your iPhone (about 5 minutes, free)

1. In Safari, go to **dash.cloudflare.com** and create a free account.
2. Open **Workers & Pages** → **Create** → choose **Pages** →
   **Connect to Git** (sometimes labelled *Import an existing Git repository*).
3. Connect your GitHub account and pick the **LinKPlayt/Stylr** repository.
4. Fill in the setup screen:
   | Setting | Value |
   |---|---|
   | Project name | `stylr` |
   | Production branch | `claude/epic-hypatia-czghxv` (or `main` if you merge into it later) |
   | Framework preset | **None** |
   | Build command | *leave empty* |
   | Build output directory | `web` |
5. Tap **Save and Deploy**. About a minute later you get a link like
   **https://stylr.pages.dev**.
6. Open that link in Safari → tap **Share** → **Add to Home Screen**. Done: stylr is now
   an app icon on your phone.

From then on, every change pushed to that branch goes live automatically.

**AI ideas:** the free AI connection is set up automatically by `wrangler.toml`. Workers
AI's free allowance (10,000 "neurons" a day, which covers roughly a thousand idea requests) is far more
than you'll need. On the free plan nothing is ever charged: if the daily allowance runs out,
stylr shows quotes from its built-in library instead.

## Using it

1. **New edit** → pick 15, 30 or 45 seconds.
2. **Add your clips:** pick videos from Photos (3–10 works best, up to 12).
3. **Pick a sound:** a song from Files, the sound from any video, or *No sound* (tap the
   tempo, then add a trending sound when you post).
4. **Pick a quote:** from the library, write your own, or tap **Generate ideas**.
5. **Preview:** tap to play. Change length, cut speed, text look, font, position and motion.
   **Remix** re-cuts the same clips a new way.
6. **Export:** keep stylr open on screen while it renders (it records in real time, so a
   15s edit takes about 15s). Then tap **Save to Photos / Share**.

## Good to know

- **Music rights:** songs from Apple Music/Spotify are protected and can't be imported. For
  the best reach, use *No sound* and add the trending sound inside TikTok/Instagram, which
  also handles the licensing.
- Works best in **Safari on iOS 16 or newer**.
- Very long or 4K/HDR clips work, but short 1080p clips import faster.

## What's inside

```
web/                 The app (plain HTML/CSS/JavaScript, no build step)
  index.html         Screens
  styles.css         Look & feel
  js/app.js          Screens, state, import/export
  js/beat.js         Beat & tempo detection
  js/planner.js      Beat-synced edit planner
  js/engine.js       Plays the edit on a canvas and records it (MediaRecorder)
  js/text.js         Quote text rendering and animation
  js/quotes.js       Quote library + AI ideas
  quotes.json        Built-in quotes
  sw.js, manifest    Home Screen app + offline support
functions/api/quotes.js   Free AI quote ideas (Cloudflare Workers AI)
wrangler.toml        Cloudflare Pages settings
tests/               Automated tests (node --test tests/*.test.mjs)
docs/PLAN.md         Product plan & roadmap
```
