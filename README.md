# stylr

Turn videos of yourself into **beat-synced 15–45 second edits with a relatable quote on
screen**, ready for TikTok, Reels and Shorts.

**Open it on your iPhone: https://stylr-app.pages.dev** → Share → **Add to Home Screen**.

stylr is a free web app. It runs in Safari on your iPhone (add it to your Home Screen and it
works like a normal app) and is hosted for free on Cloudflare Pages. No Mac, no App Store,
no accounts, no cost. Your videos never leave your phone: all editing happens on the device.

**Clips → Sound → Quote → Preview → Export**

- 🎵 Finds the beat of your song and cuts your clips right on it (it also picks the most energetic part of the song, or drag to choose your own start, snapped to a downbeat)
- ✂️ Chill / Steady / Hype cut speed, 15 / 30 / 45 second edits that loop cleanly, shuffled or in the order you added them
- 💥 Beat effects: zoom punch on every cut, flash or shake on the drop
- 💬 42 built-in quotes, write your own (multi-line works), ★ save favourites, or get free **AI ideas** (Cloudflare Workers AI)
- 🥁 Two-part quotes: the punchline pops up on the beat drop; or reveal the text line by line on the beat
- 🔤 TikTok-style text: outline / shadow / boxed, 4 fonts, colours, size, and drag it anywhere (safe-zone guides keep it clear of TikTok's buttons)
- 🔇 "No sound" mode: cut to a tempo (tap along), then add a trending sound inside TikTok
- 📲 Exports a 1080×1920 (or 720p) video → **Save Video** to Photos or share straight to TikTok/Instagram
- #️⃣ Ready-to-paste caption + hashtags after export (AI-written, with an offline fallback); tap to copy
- 💾 Your edit autosaves on the phone: close the app and pick up where you left off

---

## It's already online

stylr is live at **https://stylr-app.pages.dev** (Cloudflare Pages project `stylr-app`, with
the AI binding from `wrangler.toml`). Open it in Safari → **Share** → **Add to Home Screen**.

### Updating it

Changes go live by redeploying the project from any machine with Node (Claude Code can do
this for you):

```
npx wrangler pages deploy web --project-name stylr-app --branch claude/epic-hypatia-czghxv
```

If the asset upload step fails with *Authorization failed [8000013]* (it happens behind
proxies that inject API credentials, such as a Claude Code cloud session), build the
self-contained variant instead, which serves the files from a Pages Function:

```
node scripts/build-embedded.mjs
cd .deploy && npx wrangler pages deploy public --project-name stylr-app --branch claude/epic-hypatia-czghxv
```

### Or host your own copy from your iPhone (about 5 minutes, free)

1. In Safari, go to **dash.cloudflare.com** and create a free account.
2. Open **Workers & Pages** → **Create** → choose **Pages** → **Connect to Git**.
3. Connect GitHub and pick the **LinKPlayt/Stylr** repository.
4. Fill in the setup screen:
   | Setting | Value |
   |---|---|
   | Project name | anything free, e.g. `my-stylr` (`stylr` and `stylr-app` are taken) |
   | Production branch | `claude/epic-hypatia-czghxv` (or `main` if you merge into it later) |
   | Framework preset | **None** |
   | Build command | *leave empty* |
   | Build output directory | `web` |
5. Tap **Save and Deploy**. A minute later you get a link like **https://my-stylr.pages.dev**,
   and every push to that branch goes live automatically.

**AI ideas:** the free AI connection is set up automatically by `wrangler.toml`. Workers
AI's free allowance (10,000 "neurons" a day; one idea request costs about 5, so roughly 2,000 a day) is far more
than you'll need. On the free plan nothing is ever charged: if the daily allowance runs out,
stylr shows quotes from its built-in library instead.

## Using it

1. **New edit** → pick 15, 30 or 45 seconds.
2. **Add your clips:** pick videos from Photos (3–10 works best, up to 12).
3. **Pick a sound:** a song from Files, the sound from any video, or *No sound* (tap the
   tempo, then add a trending sound when you post).
4. **Pick a quote:** from the library, write your own, or tap **Generate ideas**.
5. **Preview:** tap to play, drag the text to move it. The tabs change cuts & effects, text
   style, the song's start point, and export quality. **Remix** re-cuts the same clips a new way.
6. **Export:** keep stylr open on screen while it renders (it records in real time, so a
   15s edit takes about 15s). Then tap **Save to Photos / Share**, and copy a caption.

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
  js/fx.js           Beat effects (zoom / flash / shake)
  js/drafts.js       Autosave (IndexedDB) and saved quotes
  js/quotes.js       Quote library, AI ideas and captions
  quotes.json        Built-in quotes
  sw.js, manifest    Home Screen app + offline support
functions/api/quotes.js   Free AI quote ideas (Cloudflare Workers AI)
functions/api/caption.js  Free AI captions + hashtags
lib/ai.js            Shared AI helpers: model fallback, origin check, rate limit
scripts/build-embedded.mjs  Self-contained deploy build (see "Updating it")
wrangler.toml        Cloudflare Pages settings
tests/               Automated tests (node --test tests/*.test.mjs)
docs/PLAN.md         Product plan & roadmap
```
