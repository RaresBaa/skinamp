# Skinamp

A cross-platform (Windows / macOS / Linux) media player built on Electron, made for
**skins**: non-rectangular windows, startup animations, and the ability to load
**Windows Media Player `.wmz` skins**. Planned: video in every skin, importers for Winamp 2/3,
VLC and K-Jöfol skins, and a built-in, skinnable YouTube Music client.

Skins use the player's own **`.skinamp` format** ([SKIN_FORMAT.md](SKIN_FORMAT.md)). There are two kinds:

- **Native skins**, written in HTML/CSS/JS against a small SDK and run sandboxed.
  [`skins/aurora`](skins/aurora) is a working example.
- **Imported WMP skins.** A `.wmz` is converted into a `.skinamp` package automatically.

## Running

```sh
npm install
npx install-electron     # downloads the Electron binary (once)
npm start                # build + launch
```

- Drop audio/video files on the window, or right-click → **Open files…**
- **Loading a skin:** drop a `.skinamp` or `.wmz` on the window, or right-click → **Load skin…**. The skin is remembered, and a `.wmz` is also added to your skin library.
- **Bulk import:** right-click → **Skins → Import WMP skins into library…** converts many `.wmz` files at once.
- **Switching:** pick any library skin from right-click → **Skins**.
- **The library** is `<user data>/Skinamp/skins`; **Skins → Open library folder** opens it.
- Right-click → **Default skin** goes back to the built-in skin.
- Space = play/pause. Mouse wheel over the default skin = volume.
- `electron . --skin=path/to/skin.skinamp song.mp3` loads a skin and files from the command line.

## Development

| Command | What it does |
|---|---|
| `npm run build` / `npm run watch` | Bundle main, preload and renderer into `dist/` (esbuild) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Parser / script-host / object-model tests against a generated skin |
| `npm run test-skin` | Generate `samples/OrbitTest.wmz`, a two-view skin that exercises the importer |
| `npm run corpus -- <folder>` | Static compatibility scan of a folder of `.wmz` files. It reports elements, attributes, `res://` references and script syntax errors, and never runs skin code. |
| `SKINAMP_LOG=1 electron .` | Print renderer logs in the terminal, including click-through decisions |
| `npm run pack-skin -- <folder> <out.skinamp>` | Validate a skin folder and pack it (`npm run pack-samples` builds Aurora) |
| `npm run harness` | Build a browser harness that runs the real renderer with a mocked `window.api` |
| `node tests/harness/shoot.mjs "skin=wmp&track=1" out.png 3000 "click:222:100"` | Screenshot the harness in headless Chrome, with real mouse input |
| `node tests/harness/batch.mjs <skins> <out> 4 . [convert]` | Render every `.wmz` in a folder (optionally after converting it to `.skinamp`) and summarise errors |

## Architecture

```
src/main/        Electron main: frameless transparent windows, IPC, media:// and skin:// protocols, skin library
src/preload/     The only bridge to the renderer (window.api). It also handles file drops.
src/shared/      .skinamp manifest + package read/write, the player↔skin message types
src/skin-sdk/    window.skinamp, injected into native skins
src/renderer/
  core/player.ts        Playback core: playlist, <video> engine, 10-band EQ, analyser. Skins only talk to this.
  shell/windowShell.ts  Window dragging, plus click-through on transparent pixels.
  skins/html/           Host for native skins (sandboxed iframe + SDK protocol)
  skins/import/wmz.ts   .wmz → .skinamp importer (never runs skin code)
  skins/defaultSkin.ts  The built-in round skin.
  skins/wmp/            Windows Media Player skin importer and runtime:
    wmsParser.ts    Tolerant .wms parser (UTF-16, case-insensitive, sloppy XML)
    resources.ts    .wmz unzip, exact-colour image decoding, colour keys, hit pixels
    script.ts       JScript host: shared scope per view, case-insensitive COM objects
    objectModel.ts  player / settings / controls / currentMedia / mediacenter shim
    elements.ts     VIEW, SUBVIEW, BUTTON, BUTTONGROUP, SLIDER, CUSTOMSLIDER, TEXT, VIDEO, EFFECTS, PLAYLIST…
    runtime.ts      Builds views, applies attributes, wmpprop bindings, events, views
```

### Security model

Skins are untrusted code. The renderer runs sandboxed, with context isolation and a
CSP that blocks all network access. `window.api` exposes only harmless operations:
dialogs, window moves, the context menu. Local media is served through `media://`
only for files the user picked or dropped. Skin JScript runs in a scope that hides
browser globals, but **that scope is not a security boundary**. The limits come from
the sandbox and the small API.

## WMP skin compatibility

These rules were checked against 22 classic skins from the
[Windows Media Player Skins Collection](https://archive.org/details/windowsmediaplayerskinscollection)
with `npm run corpus`: all 22 parse, and all their scripts compile.

**Supported:**

- **Multiple views.** `theme.openView` opens each view in its own transparent window (playlist, EQ and video panels), and `theme.closeView` / `view.close` close them. `theme.currentViewID = "x"` swaps the view inside a window. An invisible first "controller" view (as in Halo 2) becomes a hidden 1×1 host. Panel positions are remembered.
- Views with `clippingColor` / `clippingImage` (non-rectangular windows) and `transparencyColor`
- Resizable views: a bottom-right grip, plus `horizontalAlignment` / `verticalAlignment` (`left/right/center/stretch`) reflow
- Button groups with mapping images, hover/down/disabled images, and per-element images
- Predefined buttons (`PLAY`, `PAUSE`, `STOP`, `PREV`, `NEXT`, `MUTE`, `REW`, `FFWD`, `REPEAT`, `SHUFFLE`, `RETURN`…), as `…BUTTON` or `…ELEMENT`, plus `AUTOMENU`
- Sliders: `SLIDER`, `SEEKSLIDER`, `VOLUMESLIDER`, `BALANCESLIDER`, and `CUSTOMSLIDER` (frame strips plus position maps)
- `TEXT`, `CURRENTPOSITIONTEXT`, `DURATIONTEXT`: fonts, colours, hover styles, justification, scrolling
- `wmpprop:` / `wmpenabled:` / `wmpdisabled:` live bindings
- **Property-change handlers** (`value_onchange`, `currentPosition_onchange`, `playState_onchange`, `openState_onchange`, `videoZoom_onchange`…) on elements, `PLAYER`, `CONTROLS`, `MEDIACENTER` and `VIEW`
- Handlers run in their element's scope (`value_onchange="player.settings.volume = value"`), with or without a `JScript:` / `wmpprop:` prefix
- The shared library `res://wmploc.dll/RT_TEXT/#132` and its `ps*` / `os*` constants, provided natively
- `jscript:` attribute expressions, `scriptFile` sources, `function player::Event()` handlers
- `moveTo`, `alphaBlendTo`, `onendmove` / `onendalphablend`, view `timerInterval` / `ontimer`, and `onload`, which drives startup animations
- View `onkeydown` / `onkeypress` with `event.keyCode`
- `savePreference` / `loadPreference`, `playSound`, and `mediacenter.*` properties
- `EFFECTS` / `WMPEFFECTS` / `VISUALIZATION` / `BARS` (our own visualizers, since WMP's are native DLLs)
- `EQUALIZERSETTINGS`: a real 10-band equalizer with presets, `gainLevel1…10` and `presetTitle()`
- `POPUP` menus, `LISTBOX`, `EDITBOX`, `STATUSTEXT`, `TRACKNAMETEXT`, and `NETWORK` / `CURRENTPLAYLIST` / `CURRENTMEDIA` change events
- `WMPImage_AlbumArtSmall` / `Large`: the current track's cover art
- WMP's colour-keyed rendering: a pixel in a view's clipping colour is transparent whichever image drew it
- `VIDEO` / `WMPVIDEO`, including `onvideostart`
- `PLAYLIST` / `ITEMSPLAYLIST`

**Not yet:**

- Other built-in `res://wmploc…` resources (string tables, stock images)
- Other built-in WMP scripts (`res://-/RT_TEXT/#169`) and string tables
- Keyboard events on individual elements (only the view receives them)
- Drag-and-drop onto extra view windows (drop on the main window instead)

When a skin uses something unsupported, the app shows a toast and logs the details in devtools.

## Roadmap

1. ✅ Core player, a transparent shaped window, the default skin
2. ✅ `.wmz` loader and renderer (views, clipping, button groups, sliders, text)
3. ✅ Bindings, JScript, events, animations
4. ✅ Multi-window views, property-change handlers, resizable views, a static scan of real skins
5. ✅ Tested against 174 real skins. Added a real 10-band equalizer, `POPUP`/`LISTBOX`/`EDITBOX`, and album art (`WMPImage_AlbumArt*`).
6. ✅ The `.skinamp` format: native HTML skins with an SDK, a `.wmz` importer, and a skin library
7. **Video, in the player and in skins**
   - The default skin shows a video window when a video track starts, with fullscreen and auto-hiding controls.
   - Native `.skinamp` skins mark a `data-video` region. The host places the real `<video>` at that rectangle, so frames are never copied. The SDK adds `videostart` and `videosize` events and `fullscreen` and `aspect` commands.
   - WMP `VIDEO` already works. Wire up `fullScreen`, zoom and aspect.
   - Subtitles: `.vtt` and `.srt`, later `.ass` via libass-wasm. Audio and subtitle track selection.
   - Formats Chromium can't play (AVI, WMV, MPEG-2, AC3/DTS) fall back to a bundled ffmpeg that remuxes or transcodes to fragmented MP4 through `media://`.
8. **More skin importers.** Each converts to `.skinamp`, like `.wmz` does today.
   - **Winamp 2 classic `.wsz`**: sprite BMPs, `region.txt`, `pledit.txt`, `viscolor.txt`, using the fixed 275×116 layout plus the EQ and playlist windows. Webamp (MIT) is the reference.
   - **VLC skins2 `.vlt`**: XML theme, layouts, animated bitmaps, multiple windows and variables such as `vlc.isPlaying`. Close to the WMP engine's model.
   - **K-Jöfol `.kjofol` / zip**: bitmaps, an `.rc` config with control coordinates, and region masks.
   - **Winamp 3/5 modern `.wal`**: XML groups and layouts plus a **MAKI bytecode interpreter** and its object API. This is the largest piece; do it after the others.
   - A library browser with previews, and multi-window native skins.
9. **YouTube Music inside the player**
   - **Sign-in**: a music.youtube.com login window in its own persistent session partition. No passwords are stored by us.
   - **Our own UI**, rendered by the player and skinnable: search (songs, albums, artists, playlists), result lists, album, artist and playlist pages, your library and liked songs, Home and mixes, queue, and "start radio".
   - **Data** comes from YouTube Music's internal web API (InnerTube, the approach ytmusicapi uses), called with the signed-in session.
   - **Playback** comes from a hidden music.youtube.com player driven by injected script. It reports position, duration, state and cover art, and receives play, pause, seek, next and volume commands.
   - **A source abstraction in `PlayerCore`.** Local files and YT Music tracks share one playlist and one `currentMedia`, so every skin works unchanged: WMP (`player.currentMedia`, `controls.*`, playlist elements), native (SDK snapshot plus new `search` and `browse` commands) and the imported formats above. The visualizer and EQ use the hidden player's audio routed into the same analyser where possible.
   - Caveats: unofficial API, so it can break when YouTube changes it. Respect its terms: no downloading and no ad stripping.
