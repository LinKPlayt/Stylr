# stylr

Turn videos of yourself into **beat-synced 15–45 second edits with a relatable quote on
screen**, ready for TikTok, Reels and Shorts.

**Open it on your iPhone: https://stylr-app.pages.dev** → Share → **Add to Home Screen**.

stylr is a free web app. It runs in Safari on your iPhone (add it to your Home Screen and it
works like a normal app) and is hosted for free on Cloudflare Pages. No Mac, no App Store,
no accounts, no cost. Your videos never leave your phone: all editing happens on the device.

**Clips → Sound → Quote → Preview → Export**

- 🔎 **Any song:** search millions of songs by name or artist as you type: full-length songs from Audius, plus 30-second previews of everything else, with your recently used songs one tap away (free 30-second previews, looped on the beat to fill 45s edits), import any audio file, or take the sound from any video (saved TikToks/Reels, screen recordings)
- 🎵 Finds the beat of your song (to within a couple of milliseconds) and cuts your clips right on it, on the bar (beats 1 and 3), with a cut exactly on the drop. On iOS 26 and newer every frame is rendered for its exact moment, so cuts land within half a frame of the beat in the saved video; on older iPhones the first export measures your phone's recording delay once instead. It starts the song a few seconds before the drop so the payoff comes early (or drag along the song's energy wave to choose your own start, snapped to a downbeat)
- 🎞️ **Smooth, full-quality exports:** every frame of the saved video is made from your original footage at its exact moment, at the clip's real speed: no frozen frames, no stutter, no slowed-down shots, even on a slower phone (it just takes a little longer)
- ✨ **Best moments:** stylr looks through each clip on your phone (sharpness, light, contrast, movement) and cuts from the best parts: the strongest moment opens the edit, lively moments land where the song gets loud, calm ones in quiet parts, and no moment is used twice
- 🎯 **Shots:** tap any shot to choose its clip and the exact part yourself, with a live loop of that part and a bar showing where the best moments are, or let stylr pick again. Your picks stay when you remix
- 🌀 Real transitions that move with the music: whip pans, push-ins, spins, flashes on the drop, soft dissolves in quiet parts and the odd glitch accent, with motion blur. **Smart** (mostly crisp cuts, accents on phrases), **Smooth** (a move on every cut), **Soft** (dissolves) or **Cuts only**
- ✂️ **Auto** cut speed (faster cuts when the song gets loud, slower in quiet parts) or Chill / Steady / Hype, 15 / 30 / 45 second edits that loop cleanly, shuffled or in the order you added them
- 📷 Mix in photos for a photo dump: each one slowly zooms while it's on screen
- 💥 Beat effects: zoom punch on every cut, flash or shake on the drop
- 🎨 Filters: Vivid, Golden hour, Cool, Film, Moody, B&W
- 🪄 One-tap vibes (Clean, Hype, Aesthetic, Golden hour, Moody, Vintage) set the cut speed, transitions, effect, filter and text style together
- 💬 78 built-in quotes (now with Confidence and POV), viral templates (POV:, me when…, nobody: / me:…), write your own, ★ save favourites, or get free **AI ideas** (Cloudflare Workers AI)
- 🥁 Two-part quotes: the punchline pops up on the song's real drop (the biggest jump in energy); or reveal the text word by word or line by line on the beat
- 🔤 TikTok-style text: outline / shadow / boxed, 4 fonts, colours, size, and drag it anywhere (safe-zone guides keep it clear of TikTok's buttons); long text shrinks to fit and long words wrap, so nothing gets cut off
- 🔇 "No sound" mode: cut to a tempo (tap along), then add a trending sound inside TikTok
- 🔕 Export without the song, then add the full official sound in TikTok or Reels (the cuts follow its beat)
- ✨ Updates itself: when a new version is out, tap **Update now** and stylr reopens where you were, with your edit
- 📲 Exports a 1080×1920 video (high bitrate, or 1080p at 60 fps for the smoothest motion, or a lighter 720p) → **Save Video** to Photos or share straight to TikTok/Instagram
- ⚡ Opens instantly and works offline: the whole app is saved on your phone on the first visit, so reopening it doesn't wait for the network
- #️⃣ Ready-to-paste caption + hashtags after export (AI-written, with a varied offline fallback, and a 🎵 song credit when you used a searched song); tap to copy
- 💾 Your edit autosaves on the phone: close the app and pick up where you left off
- 🎯 **AI beat check:** after a song is read, an AI beat-tracking model (Beat This!, running on your phone) checks the beats and the “1” of each bar in the background, then fine-tunes the cuts (one tap to undo). Nothing is uploaded; the model (about 11 MB) downloads once, on first use
- 🥁 Beat feels off? Fix it in one tap: ½ speed, 2× speed, shift half a beat, or move the “1” of the bar
- 🔀 One tap for another version: same clips and text, new cuts, exported again
- ↩︎ Remix the cuts as often as you like, and undo back to a version you liked
- 🎬 Shots skip the first and last moments of each video (pressing record, reaching for the phone), or ✂️ trim any clip yourself to just the part you want
- ✋ Cancel an export at any time and keep editing; if an export fails, retry it (or retry at 720p, lighter for older iPhones)
- 🛟 Starting a new edit asks first, so your last edit is never wiped by accident, and a removed clip can be put back with Undo
- ⏯️ Pause and carry on where you stopped, or scrub the preview to any moment

---

## It's already online

stylr is live at **https://stylr-app.pages.dev** (Cloudflare Pages project `stylr-app`, with
the AI binding from `wrangler.toml`). Open it in Safari → **Share** → **Add to Home Screen**.

### Updating it

Bump the version before each deploy (`node scripts/bump-version.mjs`), so open copies of the app offer **Update now**.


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
node scripts/upload-large.mjs
cd .deploy && npx wrangler pages deploy public --project-name stylr-app --branch claude/epic-hypatia-czghxv
```

Files over 1 MB (the AI beat model and its WebAssembly runtime) are too big to embed, so
`upload-large.mjs` puts them in a free Workers KV namespace (`stylr-files`, created on first
run) and binds it to the deploy. Their names carry their version (`models/beat-this-small0.onnx`,
`vendor/ort-1.31.1/`), and browsers keep them for a year: a new model or runtime version must
get a new file name.

The build minifies JavaScript and CSS when esbuild can be found (`npm i esbuild`, or point
the `ESBUILD` environment variable at a copy, such as the one inside wrangler's
`node_modules`). Without it the files ship as written.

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
2. **Add your clips:** pick videos from Photos (3–10 works best, up to 12). Removed one by
   mistake? Tap **Undo**. Tap a clip to move it earlier or later, or tap ✂️ to trim it: drag the start and end handles, tap ▶
   to watch just that part, then **Done**. stylr only cuts from the part you kept.
3. **Pick a sound:** search for any song and tap **Use**, import a song file, take the sound
   from any video (or straight from one of the clips you added, if you filmed to music), or
   *No sound* (tap the tempo, add the sound when you post).
4. **Pick a quote:** from the library, start from a template, write your own, or tap
   **Generate ideas**.
5. **Preview:** tap to play or pause (it carries on where it stopped), drag along the bar
   under the video to jump to any moment, drag the text to move it. The tabs change cuts & effects,
   the shots (tap one to choose its clip and part), text style, the song's start point, and export
   quality. **Remix** re-cuts the same clips a new way.
6. **Export:** keep stylr open on screen while it renders: every frame is made from your
   original clips, so it can take a little longer than the edit itself. Then tap
   **Save to Photos / Share**, and copy a caption.

## Good to know

- **Music:** any song works. Search shows full-length songs that artists share freely on
  Audius, plus each mainstream song's free 30-second preview (from Deezer, with Apple's
  iTunes previews as a backup), looped on the beat to fill longer edits. Songs bought or saved as files can be imported in full; songs inside the
  Apple Music/Spotify apps are locked by those apps, so search for them instead. Platforms
  may mute or limit posts with copyrighted music; adding the same song as the sound inside
  TikTok/Instagram avoids that.
- **Videos won't import?** stylr tries three ways to load each clip (some iOS versions are
  picky about this), so most iPhone videos work. If one still fails, save it to Photos first
  or re-record it with the Camera app.
- **Cuts feel early or late in the saved video?** On iOS 26 and newer, exports are
  frame-exact, so this shouldn't happen. On older versions the first export measures your
  phone's recording delay. If you changed phones or iOS, tap **More → Re-tune beat sync**
  and the next export starts fresh.
- **Exports take a little while:** frames are made one by one from your original footage
  rather than recorded off the screen, so the video is smooth whatever your phone's speed;
  60 fps takes about twice as long as 30. On iPhones before iOS 26, a video with the song
  in it is still recorded as it plays (in real time).
- **Best moments:** after you add clips, stylr looks through them in the background (a few
  seconds per clip; the edit works the whole time) and then cuts from their best parts. It
  judges sharpness, light and movement, not faces or what's happening, so if it picks a part
  you don't like, open the **Shots** tab and choose it yourself.
- **AI beat check:** needs iOS 16.4 or newer (older versions keep the regular beat finder).
  The first song after installing downloads the model once (about 11 MB, kept on the phone
  through updates); a 3-minute song takes a short while to check in the background, and
  the edit works the whole time. It pauses while a video exports. If it changed the cuts,
  stylr says so, with **Undo**.
- Works best in **Safari on iOS 16 or newer**.
- Very long or 4K/HDR clips work, but short 1080p clips import faster.

## What's inside

```
web/                 The app (plain HTML/CSS/JavaScript, no build step)
  index.html         Screens
  styles.css         Look & feel
  js/app.js          Screens, state, import/export
  js/beat.js         Beat & tempo detection
  js/neural*.js      AI beat check: log-mel front end, worker running the model, post-processing
  js/planner.js      Beat-synced edit planner (picks the best part of a clip for each shot)
  js/moments.js      Finds each clip's best moments (sharpness, light, movement)
  js/engine.js       Plays the edit on a canvas; renders exports frame by frame (or records it)
  js/exporter.js     Frame-exact MP4 export with WebCodecs (loaded on demand)
  js/transitions.js  Music-aware transitions (whip, zoom, spin, flash, dissolve, glitch)
  js/media.js        Reliable video loading on iPhone (blob URL → service worker → srcObject)
  js/probe.js        Reads duration/size from MP4/MOV headers
  js/audio.js        Loops short songs on whole bars
  js/music.js        Song search + previews
  js/text.js         Quote text rendering and animation
  js/fx.js           Beat effects (zoom / flash / shake)
  js/looks.js        Colour filters
  js/drafts.js       Autosave (IndexedDB) and saved quotes
  js/quotes.js       Quote library, AI ideas and captions
  quotes.json        Built-in quotes
  vendor/mediabunny.js  MP4 export and clip decoding (Mediabunny, MPL-2.0; licence alongside)
  vendor/ort-1.31.1/    onnxruntime-web, WebAssembly build (Microsoft, MIT; licence alongside)
  models/            Beat This! small model, ONNX (CPJKU, MIT; licence and provenance alongside)
  sw.js, manifest    Home Screen app, offline support, /media/ range server for clips
functions/api/quotes.js   Free AI quote ideas (Cloudflare Workers AI)
functions/api/caption.js  Free AI captions + hashtags
functions/api/music/      Song search (Deezer → iTunes) and preview audio proxy
lib/ai.js            Shared AI helpers: model fallback, origin check, rate limit
scripts/build-embedded.mjs  Self-contained deploy build (see "Updating it")
scripts/upload-large.mjs    Uploads files over 1 MB to Workers KV for that build
wrangler.toml        Cloudflare Pages settings
tests/               Automated tests (node --test tests/*.test.mjs)
docs/PLAN.md         Product plan & roadmap
docs/quality-roadmap.md  Research: what makes edits better, what's shipped, what's next
```
