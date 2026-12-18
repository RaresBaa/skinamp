# Development

## Commands

| Command | What it does |
|---|---|
| `npm run build` / `npm run watch` | Bundle main, preload and renderer into `dist/` (esbuild) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run dist` | Build and package a release for the current OS into `release/` (electron-builder: NSIS installer + zip on Windows, AppImage + tar.gz on Linux) |
| `npm test` | Parser / script-host / object-model tests against a generated skin |
| `npm run test-skin` | Generate `samples/OrbitTest.wmz`, a two-view skin that exercises the importer |
| `npm run test-wsz` | Generate `samples/ClassicTest.wsz`, a synthetic Winamp classic skin with every sprite in a distinct colour |
| `npm run test-vlt` | Generate `samples/VltTest.vlt`, a synthetic VLC theme (tar.gz): anchored resizable panels, an included playlist window, popup menu, radial slider, animated bitmap, two layouts |
| `npm run test-kjofol` | Generate `samples/KjofolTest.kjofol`, a synthetic K-Jöfol skin (shaped panel, value maps, knob, bitmap fonts) |
| `npm run test-video` | Record `samples/test-video.webm` (6 s, 640×360, with a tone) using Electron's MediaRecorder. Like other MediaRecorder files it stores no duration, which the player works out itself. |
| `npm run test-media` | Generate ffmpeg samples: `test-multi.mkv` (two audio tracks, embedded subtitles), `test-old.avi`, `test-audio.wma`, plus `test-subs.srt` and the `test-video.en.srt` sidecar |
| `npm run corpus -- <folder>` | Static compatibility scan of a folder of `.wmz` files. It reports elements, attributes, `res://` references and script syntax errors, and never runs skin code. |
| `SKINAMP_LOG=1 electron .` | Print renderer logs in the terminal, including click-through decisions |
| `npm run pack-skin -- <folder> <out.skinamp>` | Validate a skin folder and pack it (`npm run pack-samples` builds Aurora and Turntable) |
| `npm run harness` | Build a browser harness that runs the real renderer with a mocked `window.api` |
| `npm run ytm-smoke` | Live check of the YouTube Music client against the real API, signed out (needs the network): search and filters, continuations, playlists, albums, radio, suggestions, home |
| `node tests/harness/ytm-e2e.mjs` | End-to-end YouTube Music playback in the built app (needs the network and `npm run build`): plays a radio and checks state, duration, cover art, visualizer frames, pause, seek, volume, next, and moving on at the end of a track. Signed out, ads make it slow. `SKINAMP_YTM_SHOW=1` shows the hidden player page. |
| `node tests/harness/shoot.mjs "skin=wmp&track=1" out.png 3000 "click:222:100"` | Screenshot the harness in headless Chrome, with real mouse input |
| `node tests/harness/batch.mjs <skins> <out> 4 . [convert]` | Render every `.wmz` in a folder (optionally after converting it to `.skinamp`) and summarise errors |
| `node tests/harness/skinpage.mjs <skin> out.png "click:24:321,drag:…" "state=playing"` | Import a VLC / K-Jöfol / Winamp classic skin with the real importer and run the result in headless Chrome against a stub SDK (`tests/harness/sdk-stub.js`), with real mouse input. Prints the import warnings and the commands the skin sent. Needs `npm run harness`. |

Skin sweep (every test skin in the real app): [tests/sweep/FINDINGS.md](../tests/sweep/FINDINGS.md).

## Architecture

```
src/main/        Electron main: frameless transparent windows, IPC, media:// and skin:// protocols, skin library
  ffmpeg.ts      Probing, streaming remux/transcode for unplayable formats, embedded subtitle extraction
  subtitles.ts   Sidecar subtitle discovery and decoding
  libraryBrowser.ts  The skin library browser window (previews read straight from the packages)
  quickSearch.ts The Ctrl+K quick search window (page: src/quicksearch/; matching: src/shared/quickSearch.ts)
  playerQuery.ts Asks the player's renderer for its playlist
src/library/     The library browser page (its own preload: src/preload/libraryPreload.ts)
src/ytmusic/     The YouTube Music window (preload: src/preload/ytmusicPreload.ts)
src/navidrome/   The Navidrome window (preload: src/preload/navidromePreload.ts)
src/main/navidrome/  subsonic.ts (Subsonic API client), index.ts (login, window, IPC, and the
                 media://nd/ and media://nd-art/ hosts that proxy streams and covers);
                 src/renderer/core/ndScrobble.ts reports plays
src/main/ytmusic/  YouTube Music: innertube.ts (API client), parse.ts (responses → shared/ytmusic.ts model),
                 session.ts (the persist:ytmusic session), player.ts (the hidden music.youtube.com pages:
                 the one playing and the gapless standby), index.ts (windows + IPC). The page's preload, src/preload/ytPlayerPreload.ts, drives its
                 <video> and runs the EQ / analyser; src/renderer/core/ytRemote.ts is the player's side.
src/preload/     The only bridge to the renderer (window.api). It also handles file drops.
src/shared/      .skinamp manifest + package read/write, the player↔skin message types
src/skin-sdk/    window.skinamp, injected into native skins; libraryPanel.ts (YouTube Music inside
                 skins, also used by WMP skins: src/renderer/skins/wmp/libraryWindow.ts) and palette.ts
                 (colours taken from a skin's images)
src/skin-runtimes/winampClassic.ts  Runtime embedded in imported .wsz skins (main window, EQ, playlist)
src/skin-runtimes/kjofol.ts         Runtime embedded in imported K-Jöfol skins
src/skin-runtimes/vlc.ts            Runtime embedded in imported VLC skins (vlcCore.ts: placement, expressions, Bézier, text)
src/skin-runtimes/winampModern.ts   Runtime embedded in imported .wal skins: builds the XML's windows and objects (wal/gui.ts,
                                    wal/components.ts), runs the MAKI scripts (wal/makiParser.ts, wal/makiVm.ts; the
                                    System object and the other classes in wal/system.ts); windows in wal/windows.ts,
                                    colour themes in wal/gamma.ts
src/renderer/
  core/player.ts        Playback core: playlist, <video> engine, 10-band EQ, analyser. Skins only talk to this.
  core/videoFullscreen.ts  Fullscreen video overlay, shared by every skin engine
  core/subtitles.ts     SRT / VTT / ASS parsing into cues
  shell/windowShell.ts  Window dragging, plus click-through on transparent pixels.
  skins/html/           Host for native skins (sandboxed iframe + SDK protocol)
  skins/import/wmz.ts   .wmz → .skinamp importer (never runs skin code)
  skins/import/wsz.ts   .wsz → .skinamp importer (html engine + the classic runtime)
  skins/import/kjofol.ts  K-Jöfol → .skinamp importer (kjofolRc.ts parses the .rc file)
  skins/import/vlt.ts   VLC .vlt → .skinamp importer (tar.gz / tar / zip; src/shared/tar.ts)
  skins/import/wal.ts   Winamp modern .wal → .skinamp importer (includes expanded, images, fonts, .maki files)
  skins/defaultSkin.ts  The built-in round skin.
  skins/wmp/            Windows Media Player skin importer and runtime:
    wmsParser.ts    Tolerant .wms parser (UTF-16, case-insensitive, sloppy XML)
    resources.ts    .wmz unzip, exact-colour image decoding, colour keys, hit pixels
    script.ts       JScript host: shared scope per view, case-insensitive COM objects
    wmpStrings.ts   WMP's string table (res://wmploc.dll/RT_STRING/#n)
    objectModel.ts  player / settings / controls / currentMedia / mediacenter shim
    elements.ts     VIEW, SUBVIEW, BUTTON, BUTTONGROUP, SLIDER, CUSTOMSLIDER, TEXT, VIDEO, EFFECTS, PLAYLIST…
    runtime.ts      Builds views, applies attributes, wmpprop bindings, events, views
```

## Security model

Skins are untrusted code. The renderer runs sandboxed, with context isolation and a
CSP that blocks all network access. `window.api` exposes only harmless operations:
dialogs, window moves, the context menu. Local media is served through `media://`
only for files the user picked or dropped. ffmpeg only ever opens those same files, and only
subtitle files next to them are read. Skin JScript runs in a scope that hides
browser globals, but **that scope is not a security boundary**. The limits come from
the sandbox and the small API.

## Releases

Pushing a tag like `v0.2.0` runs [`.github/workflows/release.yml`](../.github/workflows/release.yml):
it builds the Windows (installer, zip) and Linux (AppImage, tar.gz) packages on GitHub's runners,
with the version taken from the tag, and publishes them as a GitHub release. Tags with a `-`
(`v0.2.0-beta.1`) become pre-releases.

```sh
git tag v0.2.0 && git push origin v0.2.0
```
