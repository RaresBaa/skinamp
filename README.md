# Skinamp

A cross-platform (Windows / macOS / Linux) media player built on Electron, made for
**skins**: non-rectangular windows, startup animations, and the ability to load
**Windows Media Player `.wmz` skins**, **Winamp 2 classic `.wsz` skins**, **Winamp 3 / 5 modern `.wal` skins**,
**K-Jöfol skins** and **VLC `.vlt` skins**.
It also plays **YouTube Music** and your own **Navidrome** (Subsonic) server: browse and
search each in its own window, and their songs play in whatever skin is loaded.

Skins use the player's own **`.skinamp` format** ([SKIN_FORMAT.md](SKIN_FORMAT.md)). There are two kinds:

- **Native skins**, written in HTML/CSS/JS against a small SDK and run sandboxed.
  [`skins/aurora`](skins/aurora) is a working example.
- **Imported WMP skins.** A `.wmz` is converted into a `.skinamp` package automatically.
- **Imported Winamp classic skins.** A `.wsz` becomes a native skin: its sprites are converted
  to PNG and run by a built-in classic runtime with the main window, equalizer and playlist.
- **Imported Winamp modern skins** (`.wal`, Winamp 3 and 5). The skin's XML becomes a native
  skin run by a built-in runtime with a **MAKI interpreter**, so the skin's own compiled scripts
  run (drawers, animations, colour themes, custom menus).
- **Imported K-Jöfol skins** (`.kjofol` or `.zip`). The `.rc` file's controls become a native skin;
  magenta areas are see-through and click-through.
- **Imported VLC skins** (`.vlt`). The theme's windows, layouts and controls become a native skin
  run by a built-in skins2 runtime: resizable layouts, toggled playlist and equalizer windows,
  sliders, popup menus and `$`-variable text.

## Running

```sh
npm install
npx install-electron     # downloads the Electron binary (once)
npm start                # build + launch
```

With Nix (Linux): `nix run` builds and starts it, `nix build` leaves it in `./result`, and
`nix develop` gives a shell with Node, ffmpeg and nixpkgs' Electron for `npm install` / `npm start`.
Ready-made Windows and Linux builds are on the [releases page](https://github.com/RaresBaa/skinamp/releases).

- Drop audio/video files on the window, or right-click → **Open files…**
- **Loading a skin:** drop a `.skinamp`, `.wmz`, `.wsz`, `.wal`, `.kjofol` or `.vlt` on the window, or right-click → **Load skin…** (which also takes K-Jöfol `.zip` files). The skin is remembered, and an imported skin is also added to your skin library.
- **Bulk import:** right-click → **Skins → Import WMP / Winamp skins into library…** converts many `.wmz` / `.wsz` / `.wal` / `.vlt` / K-Jöfol files at once.
- **Winamp classic skins:** the main window, equalizer, playlist and video window are separate windows, as in Winamp. Drag each by its title bar; they snap to each other and to the screen edges, and windows docked to the main window move with it. The EQ and PL buttons show or hide the equalizer and playlist; double-click the title bar (or its shade button) for the window-shade bar, on the main window and on the playlist. Ctrl+D = double size. Click the time to switch to remaining time, click the visualizer for spectrum / oscilloscope / off. Z X C V B = previous / play / pause / stop / next, R / S = repeat / shuffle, Alt+G / Alt+E / Alt+V = equalizer / playlist / video window (Alt+V brings back a closed video window), Alt+L = Media Library (YouTube Music). The clutter bar's O (and the playlist's MISC → Options) opens the Options menu: time elapsed / remaining, double size, repeat, shuffle, the equalizer and playlist windows, the visualizer, EQ Auto, and the player menu. Balance and the EQ preamp work; PRESETS has Winamp's built-in presets, your own (Save / Delete) and loads `.eqf` files. **EQ Auto:** PRESETS → Save… → *Save for this track* keeps the current EQ for the playing track (by file name, or the YouTube Music song), and while AUTO is lit each track loads its own preset when it starts. The playlist resizes from its corner, supports Ctrl/Shift selection, Delete and Ctrl+A, and its ADD / REM / SEL / MISC / LIST menus open from their buttons (add URL / folder / files, remove, crop, select, sort, reverse, randomize, file info, new / save / load list). Which windows are open, shaded or doubled, where they are, the playlist size, the visualizer and AUTO are remembered.
- **Winamp modern skins:** each of the skin's windows (player, playlist, album art, video, Media Library…) is a window of its own, where the skin places it. Drag them by their frames; they snap to each other and to the screen edges, and windows docked to the player move with it. The skin's buttons switch layouts (window-shade, drawers) and show or hide its windows; its scripts run as in Winamp. The playlist window lists the player's playlist (double-click plays, Delete removes), the video window opens when a video starts, and the **Media Library** window (the skin's ML button, or Ctrl+B) shows YouTube Music in the skin's list colours. Colour themes (the skin's colour-theme list or buttons) recolour the skin and are remembered, like window places, layouts and the scripts' own settings. Winamp's own menus (File, Play, Options… in the skin's menu bar) open the player menu instead. Skins that use Winamp's built-in frames and buttons without shipping them get plain drawn ones.
- **VLC skins:** the theme's playlist and equalizer windows open docked to the main window, where the theme places them (or below it). Drag the theme's resize edges to resize; layouts switch as the theme defines (for example a minimal mode). Playback-speed sliders (`speed.slider`) go from 0.25× to 4×, normal speed in the middle. Playtrees (unless the theme makes them `flat`) show the playlist as a tree: two or more tracks in a row from the same album become an album node, drawn with the theme's open / closed images. Click a node to open or close it, double-click it to play the album from its first track. Not supported yet: always-on-top from the skin (use the player menu). VLC skins imported before this keep their old runtime: import them again for the tree.
- **Switching:** right-click → **Skins → Browse library…** opens the skin library: previews, search (Ctrl+F), a filter by type (native / WMP / Winamp / K-Jöfol / VLC), and one click to switch. Hover a skin for its ✕ (or press Delete) to move it to the Recycle Bin. The skins are also listed directly under right-click → **Skins**.
- **The library** is `<user data>/Skinamp/skins`; **Skins → Open library folder** opens it.
- Right-click → **Default skin** goes back to the built-in skin.
- **YouTube Music:** right-click → **YouTube Music…** opens a window with Home, search (all, songs, videos, albums, artists, playlists, with suggestions), album / artist / playlist pages and, once signed in, your library (liked songs, playlists, albums, artists, history). Click a song to play it: on an album or playlist page the list plays from there, elsewhere the song starts its radio, which keeps growing as it plays. Each row and card has Play / Play next / Add to playlist; right-click for Start radio and links to the artist and album. Signed in, song rows have a heart to like or unlike them (liked ones keep it shown), and Ctrl+H likes the song playing. **Play** replaces the player's playlist; the others add to it. The tracks then play in the current skin like local files: seek, volume, the equalizer, balance and visualizers all work. **Sign in** opens music.youtube.com in a window of its own: you sign in with Google there, and the player never sees your password. Music videos show in the skin's video area like a local video would (songs without a video keep showing the cover art and visualizers). Without signing in, YouTube plays ads before and after tracks; they play as on the site, and the player presses YouTube's own **Skip ad** button as soon as YouTube offers it (ads YouTube doesn't let you skip play to the end). YouTube's cookie notice is answered "Reject all" for you. `--ytmusic` opens the window at startup.
  - **Lyrics** (Ctrl+8 in the window, or right-click → YouTube Music → **Lyrics…**): the playing song's lyrics, following it line by line when YouTube Music has them timed, and moving on with the player.
  - **Your playlists** (signed in): right-click a song, album or playlist → **Add to a playlist…** (yours, or a new one). The Playlists page has **New playlist** and **New playlist from the player's playlist** (its YouTube Music songs). On your own playlist's page: **Rename**, **Delete playlist**, and right-click a song for **Remove from this playlist** / **Move up** / **Move down**.
  - **Browsing inside the skin** (Ctrl+B, or right-click → YouTube Music → **Browse in the skin**): the same search, home, library and album / artist / playlist pages in a panel that looks like the loaded skin. Winamp classic skins get a **Media Library** window (Alt+L, or the Options menu) framed with the skin's `gen.bmp`, in its playlist editor's colours and font. WMP skins get a window in the colours of the skin's playlist (or of its images), VLC and K-Jöfol skins one in their images' colours, and native skins show it in their `data-library` region (see SKIN_FORMAT.md). Double-click (or Enter) plays, Shift+Enter adds to the playlist, right-click for Play next, Start radio and the artist / album; Backspace goes back. The built-in skin opens the YouTube Music window instead.
  - **Gapless:** local files and Navidrome songs play back to back without a gap (the next one waits in a second, hidden audio element and takes over a few milliseconds before the current one ends). For YouTube Music, while a song plays, the next one is loaded in a second, muted hidden page, so it starts at once (about 20 ms instead of a fresh load). An ad that comes up there waits and plays when that song starts. Right-click → Settings → **YouTube Music: gapless** turns it off (one hidden page less).
- **Quick search** (Ctrl+K, or right-click → **Quick search…**): one box over the player that searches the playlist, YouTube Music and the Navidrome server as you type. Enter plays the pick (a YouTube Music song goes in after the current track); Shift+Enter queues it (an entry already in the playlist moves up to play next). Esc closes.
- **Navidrome:** right-click → **Navidrome → Open Navidrome…** (Ctrl+N), then enter the server address, user name and password. Any server with the Subsonic API works. The password is checked once and not stored. The player keeps the token Subsonic logins use, encrypted by the OS where it can. The window has recently added, recently played, most played, random and all albums, then artists, playlists, starred items and search. Album, artist and playlist pages have Play, Play next, Add to playlist and a star. A song clicked in a list plays the list from there. Ctrl+H or the star button stars and unstars songs, and the right-click menu shows whether the playing song is starred. Songs and albums can be rated 1-5 from their right-click menu (rated songs show their stars), and the playing song from right-click → Navidrome → **Rate this song**. **Radio** lists the internet radio stations saved on the server; they play like any track. **Lyrics** (Ctrl+8 in the window, or right-click → Navidrome → **Lyrics…**) shows the playing song's lyrics from the server, following the song line by line when they're synced (OpenSubsonic), and moves on with the player. Songs stream through the player itself, so the server's address and login never reach a skin. Seeking, the equalizer and visualizers work as with local files. Formats Chromium can't play are transcoded to MP3 by the server, including songs whose file type looked playable but whose codec isn't (ALAC in `.m4a`): those switch to the MP3 stream when they fail. The player reports what it plays: "now playing" when a song starts, and a scrobble after half the song or 4 minutes. Saved playlists keep Navidrome songs as `<server>/rest/stream?id=…` (no credentials) and load them back while connected to that server. **Playlists** you own can be edited: New playlist… on the Playlists page; Edit… / Delete on a playlist page; ↑ / ↓ / ✕ (or Alt+↑ / Alt+↓ / Delete) on its songs; and **Add to a Navidrome playlist…** in the right-click menu of songs, albums and artists. Songs on a playlist page can also be dragged into a new order, and right-click → Navidrome → **Save the playlist to the server…** turns the player's Navidrome songs into a server playlist. Ctrl+B's in-skin panel has a YT / ND switch for browsing the server in the skin's look. **Podcasts** (Ctrl+9) lists the newest episodes and your podcasts: add one by its feed address, check for new episodes, and have the server download an episode before playing it. `--navidrome` opens the window at startup.
- Space = play/pause. Mouse wheel over the default skin = volume.
- **Settings** (right-click → **Settings**):
  - **YouTube Music** and **Navidrome** can each be turned off. Off means no window, nothing sent to YouTube or the server (for YouTube Music, no hidden player page either), and their menus, shortcuts and F1 entries are hidden. Their tracks stay in the playlist and won't play until the service is turned back on; a playing one stops. Turning Navidrome off keeps the login. YouTube links in playlist files are skipped while YouTube Music is off.
  - **YouTube Music: gapless** (on by default): see Gapless above.
  - **Hardware video encoding** (on by default): video the bundled ffmpeg has to re-encode uses the GPU's H.264 encoder when one works (NVENC, Quick Sync, AMF, VAAPI or VideoToolbox), else libx264.
  - **A different skin at every start** loads a random skin from the library each time the player starts, never the same one twice in a row. The built-in skin counts as one of the choices. `--skin=…` still wins.
- **Keyboard shortcuts** (F1 lists them all; the right-click menu shows them too). They work whatever skin is loaded; skins' own keys (Winamp's Z X C V B…) keep working. Keys marked * also work in the YouTube Music and skin library windows; the others only in the player, so text boxes keep Ctrl+arrows and the like.

  | Keys | Action | Keys | Action |
  | --- | --- | --- | --- |
  | Ctrl+P * | Play / pause | Ctrl+O | Open files |
  | Ctrl+. * | Stop | Ctrl+Shift+O | Add folder |
  | Ctrl+→ / Ctrl+← | Next / previous track | Ctrl+L / Ctrl+S | Load / save playlist |
  | Ctrl+Shift+→ / ← | Forward / back 10 s | Ctrl+Shift+L | Load skin file |
  | Ctrl+↑ / Ctrl+↓ * | Volume up / down | Ctrl+Shift+S | Skin library |
  | Ctrl+M * | Mute | Ctrl+T | Always on top |
  | Media keys | Play/pause, stop, next, previous (system-wide) | F1 * | This list |
  | Ctrl+Y | Open YouTube Music | Ctrl+Q * | Quit |
  | Ctrl+Shift+Y * | Search YouTube Music | Ctrl+R * | Start a YouTube Music radio from the current song |
  | Ctrl+Shift+A * | Skip the YouTube ad | Ctrl+H * | Like / unlike the playing YouTube Music song, star / unstar a Navidrome one |
  | Ctrl+N | Open Navidrome | Ctrl+Shift+N * | Search Navidrome |
  | Ctrl+K * | Quick search (playlist and YouTube Music) | Ctrl+B | Browse YouTube Music inside the skin |

  *Ctrl+R* works for local files too: it finds the song on YouTube Music by its artist and title, and the radio plays after the current song without touching the rest of the playlist. In the YouTube Music window: Ctrl+F = search, Alt+← = back, Ctrl+1 = Home, Ctrl+2…7 = liked songs, playlists, albums, artists, songs, history, Ctrl+8 = lyrics, Ctrl+W or Esc = close. The skin library closes with Ctrl+W or Esc too. The media keys can't be taken if another program already holds them, and under Wayland they depend on the desktop.
- **Video:** in the default skin, a video panel slides out beside the disc. Double-click it (or use its ⛶ button) for fullscreen, where Esc or a double-click exits, Space pauses, ←/→ seek, ↑/↓ change the volume, C cycles subtitles and A cycles audio tracks. Native skins show video in a `data-video` region, WMP skins in their `VIDEO` elements and VLC skins in their `Video` control. In any skin (also those without a video area, such as K-Jöfol), **F11** or right-click → **Fullscreen video** shows the picture fullscreen.
- **Subtitles:** `movie.srt`, `movie.en.srt` and the like (`.srt`, `.vtt`, `.ass`/`.ssa`) next to a video load automatically. Drop a subtitle file on the window, or use right-click → **Subtitles → Load subtitle file…**. Text subtitles embedded in MKV/MP4 are listed too. ASS styling is not rendered; its text, italics and top/bottom placement are.
- **Audio tracks:** right-click → **Audio track** when a file has more than one.
- **Formats:** Chromium plays MP3, AAC/M4A, FLAC, Ogg/Opus, WAV, WebM, MP4/MOV and most MKV itself. Everything else (AVI, WMV/WMA, FLV, MPEG/TS/VOB, APE, AC3/DTS audio, …) plays through the bundled ffmpeg ([ffmpeg-static](https://www.npmjs.com/package/ffmpeg-static)). It remuxes when the codecs are playable and transcodes (H.264 / AAC, or FLAC for audio-only files) when they aren't. Set `SKINAMP_FFMPEG` to use another ffmpeg binary.
- `electron . --skin=path/to/skin.skinamp song.mp3` loads a skin and files from the command line.

## Development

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
| `npm run pack-skin -- <folder> <out.skinamp>` | Validate a skin folder and pack it (`npm run pack-samples` builds Aurora) |
| `npm run harness` | Build a browser harness that runs the real renderer with a mocked `window.api` |
| `npm run ytm-smoke` | Live check of the YouTube Music client against the real API, signed out (needs the network): search and filters, continuations, playlists, albums, radio, suggestions, home |
| `node tests/harness/ytm-e2e.mjs` | End-to-end YouTube Music playback in the built app (needs the network and `npm run build`): plays a radio and checks state, duration, cover art, visualizer frames, pause, seek, volume, next, and moving on at the end of a track. Signed out, ads make it slow. `SKINAMP_YTM_SHOW=1` shows the hidden player page. |
| `node tests/harness/shoot.mjs "skin=wmp&track=1" out.png 3000 "click:222:100"` | Screenshot the harness in headless Chrome, with real mouse input |
| `node tests/harness/batch.mjs <skins> <out> 4 . [convert]` | Render every `.wmz` in a folder (optionally after converting it to `.skinamp`) and summarise errors |
| `node tests/harness/skinpage.mjs <skin> out.png "click:24:321,drag:…" "state=playing"` | Import a VLC / K-Jöfol / Winamp classic skin with the real importer and run the result in headless Chrome against a stub SDK (`tests/harness/sdk-stub.js`), with real mouse input. Prints the import warnings and the commands the skin sent. Needs `npm run harness`. |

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

### Security model

Skins are untrusted code. The renderer runs sandboxed, with context isolation and a
CSP that blocks all network access. `window.api` exposes only harmless operations:
dialogs, window moves, the context menu. Local media is served through `media://`
only for files the user picked or dropped. ffmpeg only ever opens those same files, and only
subtitle files next to them are read. Skin JScript runs in a scope that hides
browser globals, but **that scope is not a security boundary**. The limits come from
the sandbox and the small API.

## WMP skin compatibility

These rules were checked against 175 skins from the
[Windows Media Player Skins Collection](https://archive.org/details/windowsmediaplayerskinscollection)
(`test-skins/wmp`): all parse and compile (`npm run corpus`), and all load in the render harness
(`batch.mjs`). The script errors left in about 40 of them are bugs in the skins themselves (calls
to functions or element ids the skin never defines). WMP hides those, and so do we: they only go
to the devtools log.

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
- WMP's string table: `res://wmploc.dll/RT_STRING/#n` (also `res://wmploc/…`, `res://-/…`) in attributes, script assignments and `theme.loadString`
- The script named like the `.wms` (`Kids.wms` → `Kids.js`), which WMP runs in views that list no `scriptFile`
- Player sub-objects used unqualified in handlers (`network.bufferingProgress` inside `<NETWORK>`), `event.screenWidth` / `screenHeight`, `playlistCollection.newPlaylist`, `PLAYLIST.playlist`
- `jscript:` attribute expressions, `scriptFile` sources, `function player::Event()` handlers
- `moveTo`, `alphaBlendTo`, `onendmove` / `onendalphablend`, view `timerInterval` / `ontimer`, and `onload`, which drives startup animations
- Keyboard: view `onkeydown` / `onkeypress` / `onkeyup` with `event.keyCode`; on single elements too (`tabStop`, Tab order, `focusObjectID`, `onfocus` / `onblur`, `event.cancelBubble` / `returnValue = false` keep a key from the view)
- Files dropped on any view window, extra ones included
- `savePreference` / `loadPreference`, `playSound`, and `mediacenter.*` properties
- `EFFECTS` / `WMPEFFECTS` / `VISUALIZATION` / `BARS` (our own visualizers, since WMP's are native DLLs: Bars, Ocean Mist, Scope, and MilkDrop with its presets as the effect's presets)
- `EQUALIZERSETTINGS`: a real 10-band equalizer with presets, `gainLevel1…10` and `presetTitle()`
- `POPUP` menus, `LISTBOX`, `EDITBOX`, `STATUSTEXT`, `TRACKNAMETEXT`, and `NETWORK` / `CURRENTPLAYLIST` / `CURRENTMEDIA` change events
- `WMPImage_AlbumArtSmall` / `Large`: the current track's cover art
- WMP's colour-keyed rendering: a pixel in a view's clipping colour is transparent whichever image drew it
- `VIDEO` / `WMPVIDEO`, including `onvideostart`, `zoom`, `shrinkToFit` / `stretchToFit` / `maintainAspectRatio`, and `fullScreen` (also `player.fullScreen` and double-click). Subtitles are drawn onto the picture.
- Audio tracks through `controls.audioLanguageCount` / `getAudioLanguageDescription` / `currentAudioLanguageIndex`, and subtitles through `player.closedCaption` (`SAMILangCount`, `getSAMILangName`, `SAMILang`)
- `PLAYLIST` / `ITEMSPLAYLIST`

**Not yet:**

- WMP's stock images (`res://wmploc.dll/RT_BITMAP/#n`, `RT_IMAGE`) and its other built-in script (`res://-/RT_TEXT/#169`). Windows 10's WMP 12 no longer ships these either, so skins draw nothing there, as in WMP 12. (One of the 175 test skins uses one: Revert's empty album-art placeholder.)

When a skin uses something unsupported, the app shows a toast and logs the details in devtools.

## Roadmap

1. ✅ Core player, a transparent shaped window, the default skin
2. ✅ `.wmz` loader and renderer (views, clipping, button groups, sliders, text)
3. ✅ Bindings, JScript, events, animations
4. ✅ Multi-window views, property-change handlers, resizable views, a static scan of real skins
5. ✅ Tested against 175 real skins. Added a real 10-band equalizer, `POPUP`/`LISTBOX`/`EDITBOX`, and album art (`WMPImage_AlbumArt*`).
6. ✅ The `.skinamp` format: native HTML skins with an SDK, a `.wmz` importer, and a skin library
7. ✅ **Video, in the player and in skins**
   - ✅ The default skin shows a video panel when a video track starts. Fullscreen has auto-hiding controls.
   - ✅ Native `.skinamp` skins mark a `data-video` region. The host places the real `<video>` under that rectangle, so frames are never copied. The SDK adds the `videostart`, `videosize`, `videoend` and `fullscreen` events, and `video.setFullscreen` and `video.setFit`.
   - ✅ WMP `VIDEO`: `fullScreen`, `zoom` and the fit/aspect attributes
   - ✅ Subtitles: `.srt`, `.vtt`, `.ass`/`.ssa` (text only), sidecar, dropped or embedded. Audio and subtitle track selection.
   - ✅ Formats Chromium can't play (AVI, WMV, MPEG-2, AC3/DTS…) fall back to a bundled ffmpeg that remuxes or transcodes to fragmented MP4 through `media://stream/`. Seeking restarts the stream at the nearest keyframe, or re-encodes when keyframes are far apart.
   - ✅ Hardware-accelerated transcoding: re-encoded video uses the GPU's H.264 encoder (NVENC, Quick Sync, AMF, VAAPI or VideoToolbox) when one works, falling back to libx264. Right-click → Settings → Hardware video encoding turns it off.
   - (Full ASS styling and image subtitles, PGS / VobSub, were dropped: not worth it for a music player.)
8. **More skin importers.** Each converts to `.skinamp`, like `.wmz` does today.
   - ✅ **Winamp 2 classic `.wsz`**: sprite BMPs, `region.txt`, `pledit.txt`, `viscolor.txt`, using the fixed 275×116 layout plus the EQ and playlist windows. Webamp (MIT) is the reference. Balance, preamp and the playlist editing menus work, plus double size, the clutter bar, the oscilloscope, skin cursors, a `gen.bmp` video window, a resizable playlist, kbps/kHz, and loading / saving playlists.
     ✅ **Separate windows, as in Winamp**: the main window, EQ, playlist and video window are windows of their own, each dragged by its title bar. They snap to each other and to the screen edges (10 px). Windows docked to the main window move with it, and a window that shades or resizes pushes the ones docked below or beside it. Double size scales the whole arrangement. Positions are remembered. Built on `skinamp.window.open`, which native skins can use too (SKIN_FORMAT.md, "More windows").
   - ✅ **VLC skins2 `.vlt`** (tar.gz, tar or zip): bitmaps and sub-bitmaps with their alphacolor, fonts, `<Include>`, windows with several layouts (`setLayout`), panels and controls placed with VLC's anchor and keep-ratio rules so resizable layouts reflow, images (mosaic / scale, animated, album art), buttons, checkboxes, Bézier sliders with frame-strip backgrounds, radial sliders, `$`-variable text, playlists / playtrees with scroll sliders, video, popup menus, and boolean expressions over `vlc.*`, `playlist.*`, `equalizer.*` and window variables. Windows are composed into one host window, docked where the theme places them. Built from VLC's `skin.dtd` and checked against VLC's default theme and the 16 most-downloaded themes on videolan.org. Also bitmap fonts, IniFile colours, maximize, playback speed, repeat-one, loading / saving playlists, windows docked on any side, and playtrees shown as a tree of album nodes.
   - ✅ **K-Jöfol `.kjofol` / zip / `.tar.gz` / `.tar.bz2`**: the main `.rc` window, following Noatun's K-Jöfol loader (GPL, read for reference only). Pressed backgrounds, grey value-map seek bar and volume knob, equalizer sliders, bitmap fonts (title, time, volume), analyzer; magenta is transparent. Tested with the four skins Noatun ships (kjofol, HexoBronx, phong, vibrocentric). Also dock and window-shade modes, the playlist window, pitch, kbps/kHz and the oscilloscope. Dock mode is the compact layout only: Noatun's dock mode also follows other applications' windows, which is dropped on purpose (it needs a native module per OS and can't work on Wayland).
   - ✅ **Winamp 3/5 modern `.wal`**: the XML (includes, `<elements>`, groupdefs with inheritance, XUI tags, containers and layouts, `sendparams` / `hideobject`), Wasabi's geometry (`relatx` / `relatw`…), layers, animated layers, buttons and toggle buttons, texts with bitmap and TrueType fonts, sliders (seek, volume, balance, EQ, `cfgattrib`), status, visualizer, EQ curve, album art, menus, the playlist / video / Media Library components, colour themes (gamma sets), Winamp's own menus, accelerators, regions, double size, the component bucket, playlist drag and drop, reading the skin's XML files (`XmlDoc`), and a **MAKI bytecode interpreter** (the format as documented by Webamp) with the System object and the GUI, Timer, List, Map, Region, PopupMenu and config classes. Pictures are hit-tested by their pixels, as in Winamp. Checked against Winamp Modern (5.66), Winamp 3's default skin, MMD3, CornerAmp Redux and the Winamp 3 skinning tutorial's skin.
   - ✅ A library browser with previews, search and type filters. Winamp skins in the library run the current runtime: loading one swaps in this version's `classic.js`, so they don't need importing again (VLC and K-Jöfol skins keep theirs, their config format changed).
   - ✅ Multi-window native skins (`skinamp.window.open`).
9. ✅ **YouTube Music inside the player**
   - ✅ **Sign-in**: music.youtube.com in a window of its own, in a persistent session partition (`persist:ytmusic`). The password goes to Google only; we keep nothing but that session's cookies.
   - ✅ **Our own UI** (the YouTube Music window): Home, search with filters and suggestions, album, artist and playlist pages, the library (liked songs, playlists, albums, artists, history), play / play next / add, "start radio", artist mixes.
   - ✅ **Data** from YouTube Music's internal web API (InnerTube, the approach ytmusicapi uses), called by the main process with the session (SAPISIDHASH when signed in). The parser walks the responses for the renderers it knows rather than fixed paths.
   - ✅ **Playback** from a hidden music.youtube.com page. Its preload (isolated from YouTube's scripts) loads tracks through the page's own player API, reports state / position / duration, and keeps YouTube Music from moving on to tracks of its own queue.
   - ✅ **A remote engine in `PlayerCore`.** `ytm:<videoId>` tracks share the playlist with local files, so every skin works unchanged (WMP `currentMedia` / `controls`, the SDK, the imported formats). The 10-band EQ, preamp and balance run inside the hidden page (Web Audio on YouTube's MediaSource audio), and its analyser frames feed the skins' visualizers. Cover art is fetched into the track.
   - ✅ **Music videos in the skin.** The hidden page captures its `<video>` and streams the picture to the player over a local WebRTC connection (no ICE servers; the main process relays the offer and answer). The player shows it in its own `<video>` element, so WMP video windows, Winamp's video window, VLC skins and fullscreen work unchanged. Songs without a video (and the time between tracks) report no picture, and skins go back to their cover art. Checked in WMP, VLC and K-Jöfol skins and fullscreen; the picture trails the sound by roughly 0–15 ms (the WebRTC hop takes 45–65 ms, and the sound's own output latency is about 50 ms), so the audio isn't delayed.
   - Ads play as on the site and are never blocked. YouTube's own **Skip ad** button is pressed as soon as YouTube shows it, with real input events from the main process (YouTube ignores clicks made by scripts).
   - ✅ **Liking songs** (signed in): a heart on song rows in the window, Like / Remove from liked songs in their right-click menu, and Ctrl+H or right-click → YouTube Music → **Like this song** for the one playing.
   - ✅ A setting to turn YouTube Music off entirely (right-click → Settings).
   - ✅ **Inside the skins:** Ctrl+B shows the YouTube Music pages in the skin's own look: a `gen.bmp` Media Library window in Winamp skins, the PLAYLIST colours (or the skin's palette) in WMP skins, the skin's palette in VLC and K-Jöfol skins, and a `data-library` region plus `skinamp.library` calls in native skins.
   - ✅ **Ctrl+K quick search** over the playlist and YouTube Music.
   - ✅ **Editing your playlists** (new, rename, delete, add, remove, reorder), **lyrics** (synced when YouTube Music has them timed), **gapless** transitions (the next song preloads in a second, muted page).
   - Caveats: unofficial API, so it can break when YouTube changes it. Respect its terms: no downloading and no ad stripping.
10. ✅ **Navidrome / Subsonic**: a window to browse and search your server (album lists, artists, playlists, stars), playing through the player's own media protocol (Range requests pass through; the server transcodes formats Chromium can't play). Also stars (Ctrl+H), ratings, internet radio stations, lyrics (synced ones follow the song), scrobbling, saved playlists, editing your own playlists on the server (new, edit, delete, add songs, reorder by drag, remove, save the player's playlist), browsing inside skins (Ctrl+B) and Ctrl+K, gapless playback, podcasts (subscribe by feed, newest episodes, download on the server, play), and a setting to turn it off.
11. ✅ **MilkDrop visualizations** through [Butterchurn](https://github.com/jberg/butterchurn) (MIT) and its 100-preset pack: Winamp modern skins' visualization window (AVS presets are dropped; that window shows MilkDrop instead, with its Prev / Next / Random buttons and Ctrl+Shift+K), a gen.bmp MilkDrop window in Winamp classic skins (Ctrl+Shift+K, the Options menu), a fourth effect in WMP skins' `EFFECTS`, and a `data-milkdrop` region plus `skinamp.milkdrop` in native skins. Rendered by the player from its own audio, so it follows local files, YouTube Music and Navidrome alike. Right-click → **MilkDrop** and **Video window** work in every skin: the skin's own window when it has one, otherwise a plain window of the player's. MilkDrop stands still while nothing plays.

## Releases

Pushing a tag like `v0.2.0` runs [`.github/workflows/release.yml`](.github/workflows/release.yml):
it builds the Windows (installer, zip) and Linux (AppImage, tar.gz) packages on GitHub's runners,
with the version taken from the tag, and publishes them as a GitHub release. Tags with a `-`
(`v0.2.0-beta.1`) become pre-releases.

```sh
git tag v0.2.0 && git push origin v0.2.0
```

## License

Copyright (C) 2026 RaresBaa. Skinamp is free software, released under the GNU General Public
License version 3 only ([LICENSE](LICENSE)). Source: <https://github.com/RaresBaa/skinamp>.

The bundled ffmpeg binary ([ffmpeg-static](https://www.npmjs.com/package/ffmpeg-static))
is a separate program under its own license (GPL v3), run as a child process.
