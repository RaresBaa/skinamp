# Progress log

What was built when, what was verified, and what is known to be missing. The README's
Roadmap is the plan; this file is the record.

## 2026-12-09 (the 2026-12-07 fixes with real mouse input)

### Done

- **`tests/sweep/tools/xclick.sh`**: presses a WMP skin's pause and play with real X input
  (XTEST through xdotool, now in `nix develop`) in Xvfb, gliding onto the point first, and logs
  the player's states and where the page saw the press. The sweep's presses are CDP events; these
  go through the X server like a physical mouse's. `cdp-eval.mjs` beside it.

### Verified

- In Xvfb with `xclick.sh`: pause, then play, works in all 13 Plus! skins (Aquarium, da Vinci,
  Nature, Space and both Bionic Dots among them), tubeframe and holiday_skin. Each press landed on
  the exact page pixel aimed at.
- On the desktop, driven with guictl (KDE Wayland, the app under XWayland): Plus! Aquarium's pause
  and play with the real pointer, focused and unfocused. Two things that looked like app bugs
  weren't:
  - guictl lands one pixel left of the point asked for (page x = asked − 1). Aquarium's pause
    region starts at page x 451, so a press aimed at its edge (451) missed.
  - guictl jumps the pointer without motion; XWayland then sometimes delivered the click where the
    pointer last was over the window (twice in five fresh launches: the press meant for pause
    reached the next button, at (496, 334)). Gliding the pointer there first avoids it.
- Under Xvfb, Chromium scales by ~1.04 at the default DPI (an 860 × 600 page in a 901 × 629 X
  window) and `window.screenX` isn't where the X window is: pass `--force-device-scale-factor=1`
  and take the window's position from the X server when aiming real input.
- Processes at startup (Xvfb, one skin): WMP skin: one renderer (414 MB PSS for the whole app);
  Winamp classic and `.wal`: two (the skin's `skin://` frame runs in a process of its own), and
  the classic EQ / playlist windows share the player's renderer. YouTube Music, Navidrome, the
  library and Ctrl+K open their windows on first use; all but Ctrl+K's are destroyed on close
  (YouTube Music's player pages 10 min after it stops).

### Not verified

- The first real click on Aquarium in the guictl session (before event logging) did nothing; not
  seen again in about 20 presses. Most likely the stale XWayland pointer above.
- K-Jöfol tarballs, Winamp2000SP4, fullscreen and VLC `$F` with real input (still only the sweep /
  CDP checks of 2026-12-07); `xclick.sh` only knows WMP controls.

## 2026-12-07 (the sweep's findings, and the small open items)

### Done

- **K-Jöfol tarballs** (kipod, kipod.bmp, snes_pad): `.tar.gz` / `.tar.bz2` skins went to the WMP
  loader ("Not a valid .wmz archive"). One archive reader (`src/shared/archive.ts`: zip, tar,
  tar.gz, tar.bz2) for the K-Jöfol and VLC importers, with a small bzip2 decoder
  (`src/shared/bzip2.ts`, checked byte for byte against `bzip2`). The open / import dialogs and
  the Skin Library take tarballs; an archive with no skin in it says so.
- **WMP `wmpenabled:` written as a call** (Plus! Aquarium, da Vinci, Nature, Space:
  `wmpenabled:player.controls.play();`) ran `play()` whenever the bindings updated, so every
  pause was undone 20 ms later. It's read as the method name now.
- **WMP hit testing** skips what's faded out (alphaBlend 0) and what a parent's region mask clips
  (the page's hit testing ignores CSS masks); and a subview's `transparencyColor` now clips an
  effects child behind its picture (Bionic Dot ×2: the visualization filled its whole box,
  covering the control pad and taking the pause button's presses).
- **`.wal` visualizer** drew each bar a pixel row at a time (thousands of `fillRect`s a frame):
  with software GL that saturated the GPU process and froze Winamp2000SP4's windows (the sweep took
  181–240 s on it, now 12 s). Bars are cut from a pre-drawn colour strip, one `drawImage` each.
- **Fullscreen video**: a skin re-laying out its windows (Winamp classic: Alt+G / Alt+E) resized
  the fullscreen main window back to the skin's size. While fullscreen, the main window's size and
  position requests become where fullscreen returns to, and skin windows opened meanwhile show
  when it ends.
- **Sweep harness**: VLC checkbox play / pause (one checkbox, `action1` / `action2`: 19 of the 25
  "no controls" themes) and WMP buttons whose press is in `onmousedown` or calls the skin's own
  `Play()` (tubeframe, holiday_skin) are found now.
- **VLC `$F`** showed the media URL (`track/<uuid>`) where VLC shows the file: it's the file name
  now (skins never get paths). Playlist entries sent to skins carry `fileName`, so VLC and `.wal`
  playlists fall back to it for untagged files too. VLC skins already in the library keep their
  old runtime until imported again.
- **Sweep harness**, after the full VLC re-sweep: VLC controls are reported only where they're
  the topmost control (Airflow opens with its FILE menu over the play button); WMP controls not
  where nothing is drawn (Radio's drawer); controls are listed again before pressing play
  (holiday_skin shows play only once paused).
- Looked at and left (the skins' own design or bugs): the other 6 VLC themes, penguin,
  CoversOnly, PowerToys; the console errors (see `tests/sweep/FINDINGS.md`).

### Verified

- typecheck, `npm test` (bzip2 / archive checks added); every item above in Xvfb with the
  sweep or a CDP script (fullscreen: main window bounds and every window's visibility through
  fullscreen, Alt+G twice / three times, exit; the same script shows the bug on the old build).
- Every .wmp swept again (with the hit-test and clipping changes) and compared with the
  2026-12-04 run, flags and sheets (against each skin's own animation noise): the six Plus!
  fixes; Radio's pause now counts as see-through, rightly (it's in a closed drawer the view's
  region cuts off; the old hit test ignored that); otherwise only visualizer frames and the
  usual `static` flicker.
- All 122 VLC themes swept again: the 19 found controls, and Airflow, which the sweep had
  pressed under its open menu (fixed in the harness); otherwise only the title text above.
- All .wal and K-Jöfol skins swept again and compared the same way: only Winamp2000SP4 (plays,
  12 s) and the three tarballs changed.

### Not verified

- Not tried by the user in the running app. Fullscreen on a real desktop (window manager, GPU).

## 2026-12-04 (regression check and full skin sweep)

### Done

- **Regression check** of the 2026-11-27 WMP fixes: every .wmp screenshotted with the build
  before them and after, diffed against each skin's own animation noise, the 18 that changed
  looked at. Most changes were fixes (TDK, portals, elvis, HueShifter, the US military skins,
  Hard Boiled); three were regressions, now fixed:
  - Subview `transparencyColor` clipping is narrowed to subviews whose picture is only a shape
    (its children cover ≥ 90 % of what it draws): Gorillaz's headphones (child subviews beside
    the head, over the key colour) had vanished. Hidden texts with a negative zIndex no longer
    stop the clipping (Plasma Ball, Hard Boiled: their full-size layers showed as rectangles).
  - WMP `<slider clippingColor>` is keyed out (springflower's volume bar showed solid red).
- **Linux window moves:** `_NET_MOVERESIZE_WINDOW` is used only when the window manager lists it
  in `_NET_SUPPORTED`. With no window manager (Xvfb) the moves were lost, so every second window
  in the sweep stayed where it was created.
- **Full sweep** of all 393 test skins (batch 7) with MilkDrop and the controls test, in Xvfb,
  muted. What it flagged, and the order to take it in: `tests/sweep/FINDINGS.md`, "Where it
  stopped (2026-12-04)". Short version: Plus! skins' pause is dead (6), K-Jöfol tarballs go to
  the WMP loader (3), one .wal never plays, and 25 VLC themes where the harness finds no
  play/pause (likely the harness).
- `nix develop` has `xvfb-run` (Linux); old sweep results kept as `sweep-out.2026-11-27/`.

### Verified

- typecheck, `npm test`; the fixed build screenshotted over all .wmp again: only the intended
  skins changed. The WM check on the desktop's X server (KWin under XWayland: used) and in Xvfb
  (falls back), with a bare X connection, no window.

### Not verified

- Not looked at in the running app by the user; window moves on the desktop with the new check
  (the check passes there, so the path is the same as before).

## 2026-11-27, evening (hands-on skin review on Linux)

### Done

- Reviewed with the user one skin at a time (test video playing): Grinch, Ice, Josie, Colorchooser,
  holiday_skin, elvis, MSN, Beck, Spider-man, Disney_Mix_Central now work as tried.
- **Linux:** shaped skins were unclickable under XWayland (the click-through cursor poll never
  sees the pointer come back); the window's X11 shape now follows its painted pixels
  (`src/main/inputShape.ts`). KWin kept self-moved windows on screen; moves now go out as
  `_NET_MOVERESIZE_WINDOW` (`src/main/x11Move.ts`).
- **WMP:** transparencyColor pixels of buttons take clicks; sliders take clicks over their box;
  `theme.openDialog('FILE_OPEN')`; nested passThrough; views opened twice at once (leftover
  windows after switching skins); custom-slider frame size; subview `transparencyColor` clips its
  children (not those behind it); Webdings/Marlett text; `<effects>` clipping; case-insensitive
  skin function lookup; blank attributes keep defaults; slider `borderSize` is the thumb-centre
  margin; `MediaType`/`Bitrate` in `getItemInfo`; size-less subviews sized by their children.
  Details: `tests/sweep/FINDINGS.md` (Fixed).

### Verified

- Each fix in the skin it came from, by the user in the running app; typecheck and `npm test`.

### Not verified

- **No regression check yet** across all .wmp for the broad changes (subview clipping, slider
  `borderSize`, blank attributes, size-less subviews). First thing next time: FINDINGS "Where it
  stopped" 1. The full sweep was stopped at wmp 88/393.
- Linux shape/move code on a HiDPI (scaled) display, and on a plain X11 session.

## 2026-11-27 (first run on Linux; skin sweep continued)

### Done

- **Linux (NixOS, KDE Wayland):** builds, typechecks and passes `npm test` in `nix develop`.
- `nix develop`: Electron died with SIGILL at once (also `electron --version`). Chromium finds the
  non-setuid `chrome-sandbox` beside nixpkgs' bare binary and aborts; nixpkgs' wrapper
  (`bin/electron`) sets `CHROME_DEVEL_SANDBOX` and works. The dev shell's
  `ELECTRON_OVERRIDE_DIST_PATH` now points at a dist dir whose `electron` is that wrapper. (The
  packaged flake app already used the wrapper.)
- About one launch in three never showed the player: on Wayland a window that was never shown
  gets no frames, and the built-in and WMP skins showed it only after two
  `requestAnimationFrame`s. A 500 ms fallback shows it anyway (native skins already had one).
- Under Wayland the app restarts itself on X11 (XWayland): Wayland lets no app place its windows
  or know where they are (every window at 0,0: no docking, snapping or self-drawn drags). The
  backend is fixed before the main script runs, so it's `app.relaunch` with
  `--ozone-platform=x11` (AppImages relaunch `$APPIMAGE`); any `--ozone-platform` given keeps it.
  Harnesses pass the flag themselves.
- Harness tools kill the app portably (`taskkill` only on Windows); `SWEEP_ELECTRON_ARGS` passes
  extra switches to the sweep's app (software WebGL in Xvfb, see `tests/sweep/FINDINGS.md`).
- WMP: `jscript:` attribute expressions run in the element's scope (Classic's controls, and
  layout fixes in compact, 9SeriesDefault, rad, Revert); a view whose clipping region comes out
  empty gets none (Gorillaz drew nothing). Details: `tests/sweep/FINDINGS.md`.

### Verified

- 8 of 8 launches show the player (was ~2 of 3); the relaunched app's processes are all on X11;
  sweep windows have real positions again (EQ docked under Philco, Winamp's three windows stacked).
- Before/after sweeps of the 10 skins with scoped `jscript:` expressions and the 22 with a view
  `clippingColor`: only the intended changes.
- The sweep in Xvfb with SwiftShader gives the same results as on the desktop, MilkDrop included.

### Not verified

- AppImage relaunch (no AppImage built here); a pure Wayland session without XWayland (no
  relaunch then; windows at 0,0 as before). Real mouse drags of the windows on X11.

## 2026-11-27 (skin sweep, continued: dead controls)

- Swept: all .wal again, the .wmp folder through `Half-Life_2` (82 skins with the controls
  test so far). Open items and exactly where it stopped: `tests/sweep/FINDINGS.md`
  ("Where it stopped"). Next up: wmp/Classic (a `verticalAlignment="bottom"` panel doesn't
  follow a script's `view.height` change).
- Fixes: WMP mouse input re-aimed at the painted element (presses fell into see-through
  holes of subviews above the buttons: 10 skins); stacked WMP buttongroups pass presses down;
  WMP `<view visible="false">` ignored. .wal: `rectrgn="1"` and `<Wasabi:Button>` take clicks
  over their whole box; `System.onShowLayout` / `onHideLayout` sent (EMP's play/pause);
  ClassicPro skins name the missing plugin; no `:componenttitle` in titles.
- `tests/sweep/tools/`: probe / press / trace scripts and a MAKI disassembler for debugging one
  skin.

## 2026-11-26 (skin sweep over test-skins/)

- `tests/sweep/sweep.mjs` (resumable; `report.mjs` makes a gallery): every skin in the real app,
  window sheets, errors, MilkDrop, and a controls test that presses pause / play with real mouse
  events. Findings and what's next: `tests/sweep/FINDINGS.md` (52 of 393 skins so far).
- Fixes from it: WMP magenta default key for buttongroups/buttons, WMP `passThrough`,
  `network.bandWidth`; .wal dynamic containers stay closed at startup, `<Wasabi:TitleBox>`;
  no blocked `<base>` in native-skin popups. Debug-only hooks (`SKINAMP_LOG=1`):
  `skinampMenu`, `skinampHitTest`, `skinampSkin.debugControls()`, `__skinampDebug` in skin frames.

## 2026-11-26 (right-click Video window / MilkDrop in every skin)

### Done

- Player menu: **Video window** and **MilkDrop**. A skin's own windows answer them (Winamp classic,
  `.wal`, the built-in skin's video panel); otherwise a plain window of the player's: from the SDK
  for native skins (`skinamp.video.onToggle` / `skinamp.milkdrop.onToggle`, `toggleWindow`), from
  `renderer/shell/playerWindows.ts` for the built-in and WMP skins. A second one opens below the first.
- MilkDrop stands still on its last frame while nothing plays (regions, WMP `EFFECTS`, the window).
- Winamp classic: Alt+V / the menu open the video window without a picture too (empty, as Winamp's).
- Winamp classic: EQ, PL, shuffle, repeat and the EQ's ON / AUTO took no clicks (a window drag
  started instead: `toggle()` lacked `data-no-drag`).
- VLC themes: right-click showed no menu (the runtime asked for it a second time; Windows closed it).
- Window drags: a fast drag no longer loses the window (cursor polled during drags).
- Skin Library: skin files can be dropped on it. Ctrl+K: unfiltered YouTube Music search (videos too).
- Closing the main window while YouTube Music plays quits (its `beforeunload` cancelled the quit).
- Winamp classic: `region.txt` polygons are added together (`nonzero`), not `evenodd`: skins with two
  overlapping rectangles for cut corners (Bento_Classified) had an invisible main window.
- WMP: an element's `zIndex` orders it among its siblings only, above its parent's own picture
  (`isolation` per element, the surface canvas lowest): Headspace's drawers (zIndex -1) took no clicks.
- VLC: each window's layout and visibility are remembered (chaos starts on its 14-pixel bars).
- `.wal`: a video window opened by a picture starting closes when the picture goes (an ad before an
  audio-only YouTube Music song left it open).
- Skin Library: a click that focused the window could be lost (the list was rebuilt between
  mousedown and mouseup); overlapping skin loads: the last one picked wins.

### Verified in the real app

- Bento_Classified's main window draws; Headspace's drawers open and close (app-drive, CDP clicks),
  OrbitTest's EFFECTS checks still pass; chaos comes back on its big layout after a reload; Winamp 3's
  default `.wal` closes the video window when a video is followed by an audio file.
- Menu items with base-2.91.wsz, the built-in skin, KjofolTest, OrbitTest.wmz, VltTest.vlt and
  Winamp 3's default `.wal`: each opens / closes its window; video and subtitles show in the stand-in
  windows; MilkDrop frames differ while playing and are identical when stopped, paused or ended.

### Not fixed

- Toggling a Winamp classic window while in fullscreen video can shrink the fullscreen window
  back to the skin's size (seen once, by accident).

## 2026-11-24 (MilkDrop in Winamp classic and WMP skins)

### Done

- **Winamp classic:** a MilkDrop window, framed with gen.bmp like the video and Media Library windows
  (title MILKDROP): Ctrl+Shift+K or Options → MilkDrop opens / closes it; it is a window of its own,
  snaps and docks like the others, and its open state and place are remembered. Click: next preset,
  Shift+click: previous.
- **WMP `EFFECTS`:** MilkDrop is a fourth effect after Bars, Ocean Mist and Scope. Its presets are the
  effect's presets (`presetCount`, `currentPreset`, `currentPresetTitle`, `getPresetTitle(i)`,
  `nextPreset` / `previousPreset`); `next()` / `previous()` go through the presets and then on to the
  next effect, as in WMP. The chosen effect is remembered (`wmp.effect`). Without WebGL 2 it falls
  back to Bars.
- **Engine:** `select(name)`, `presets`, `dispose()` (frees the WebGL context when a region or
  effect goes away); one loader (`milkdropLoader.ts`) shared by native and WMP skins.

### Verified

- `tsc`, `npm test`, `tests/harness/milkdrop.mjs` (now also `select`).
- Classic, `skinpage.mjs` with ClassicTest.wsz: Ctrl+Shift+K adds a 256×198 `data-milkdrop` region
  below the playlist (the stub stacks the windows), the layout saves `md: true`, and Ctrl+Shift+K
  again hides it.
- WMP, the browser harness with OrbitTest and a tone playing, `?effect=MilkDrop` (new harness option):
  MilkDrop draws in the skin's round effects area; no page errors.

### Verified in the real app (on the desktop, with the user's OK)

- New `tests/harness/app-drive.mjs`: launches the built app with a scratch profile, a generated
  beat and a skin, and runs steps (`tests/harness/drive/*.mjs`) over the DevTools protocol (CDP
  keys and clicks, screenshots of each window).
- MilkDrop window (`drive/milkdrop-window.mjs`), all passing: Winamp Modern, Winamp 3's default skin,
  MMD3, ClassicTest.wsz. Frames reach the window and move, click → next preset, Shift+click → back,
  Ctrl+Shift+K closes it; the player page stays at 60 fps.
- WMP (`drive/wmp-effects.mjs`, OrbitTest): MilkDrop draws in EFFECTS, `nextPreset` steps, `next()`
  after the last preset moves on to Bars, the effect is remembered over a reload.
- Classic with a gen.bmp: Winamp's base skin 2.91 (from Webamp's repo) passes the same steps; the
  window is framed with its gen.bmp and titled MILKDROP in its alphabet.
- `local-gapless.mjs` re-run: 0 ms of silence between the files (10 ms without the standby).

### Fixed after testing in the app

- `.wal` components didn't take clicks: a group without a picture lets clicks through (CSS and the
  pixel hit test both skipped it) and started a window drag. Components are interactive now, so
  MilkDrop's click works (and the video component's double-click).
- Skins without a visualization window (Winamp 3's default, MMD3) did nothing on Ctrl+Shift+K;
  they get a plain MilkDrop window of the player's (`wal/milkdropWindow.ts`), also in the Windows
  menu.

### Not verified

- The song-title animation wasn't looked at. WMP preset buttons in a real skin (OrbitTest has none).

## 2026-11-24 (MilkDrop instead of AVS; GPL v3)

### Done

- **Licence:** GPL v3 only (was GPL v2 only): the bundled ffmpeg is GPL v3, and v3 takes Apache-2.0 code.
- **MilkDrop** (`renderer/skins/html/milkdrop.ts`, its own bundle `dist/renderer/milkdrop.js`, loaded on
  first use): Butterchurn (MIT) with butterchurn-presets' default pack (100 presets). It runs in the
  player's page, since presets compile with `new Function` and the skins' CSP doesn't allow that;
  frames go to the skin as ImageBitmaps. The audio is the player's own waveform (`core.waveform`,
  the last 1024 samples), given to Butterchurn per frame with a silent `OfflineAudioContext`, so
  local files, YouTube Music and Navidrome all drive it. A random preset every 20 s (2.7 s blend),
  click = next, Shift+click = previous, the last preset is remembered, the song title animates on
  track changes.
- **SDK:** `[data-milkdrop]` regions (the first visible one, in the main window or a skin window),
  `skinamp.milkdrop.next / previous / setRandom`.
- **`.wal`:** the visualization (AVS) component is a MilkDrop region instead of a spectrum; `VIS_NEXT` /
  `VIS_PREV` switch presets; the AVS `Random` attribute turns the automatic changes on and off;
  Ctrl+Shift+K (`TOGGLE_VIS`) opens the window, also shown in the Windows menu.
- `.wal` `Layout.setDesktopAlpha` / `getDesktopAlpha` remember the flag.

### Dropped

- AVS presets: MilkDrop replaces them.

### Verified

- `tsc`, `npm test`.
- `tests/harness/milkdrop.mjs` (new; headless Chrome, the built `milkdrop.js`, a synthetic beat):
  frames at the asked size, 60–93 % lit, moving; next / previous / remembered preset; resize.
- Harness, Winamp Modern: Ctrl+Shift+K opens the Visualizer window, whose component is a
  342×232 `data-milkdrop` region (a hidden one in the drawer comes first, so regions are picked
  by visibility); Prev / Next / Random reach `skinamp.milkdrop`. Winamp Modern sets Random to 0, so
  in that skin the preset only changes on Next / Random.
- The five `.wal` skins re-rendered in the harness: no page errors.

### Not verified

- Anything in the real app: the host side (frames sent to the skin, the click on the region,
  the title animation) wasn't run, since that needs the app on the desktop. Frame rate and GPU
  load at large window sizes are unknown.

## 2026-11-24 (the known gaps: `.wal`, local gapless, Navidrome; window dragging; smaller package)

### Done: dragging skins with the mouse

- **WMP skins:** a press on a picture that is a disabled BUTTON (skins use those as plain images) or that
  misses a button's pixels now drags the window (`ButtonBase.dragsWindow`, `runtime.ts`). Measured over
  the test skins: 97–100 % of each skin's painted area drags; what's left are real controls.
- **`.wal` skins:** only objects that are interactive (buttons, sliders, edits, components…) block a
  move; a layer a script merely watches no longer does (CornerAmp Redux: 9 % → 75 % of its area).
- **Drags that never ended:** Wasabi objects stop `mouseup` from bubbling, so a drag (window, slider,
  playlist rows) could keep following the mouse after the button was released. Every drag now listens
  in the capture phase (`wal/gui.ts`, `wal/windows.ts`, `wal/components.ts`, the SDK's `startDrag`).

### Done: `.wal` gaps

- **Winamp's own menus** (`wal/menus.ts`): File, Play, Options (colour themes, double size, EQ, …),
  Windows, Help, and the playlist's File / Playlist / Selection / Sort menus, built from the player's
  commands with their keys shown; the skin's menu-bar titles, SYSMENU and `MENUHOTKEY_*` open them.
- **Accelerators** (`wal/keys.ts`): the skin's `<accelerators>` sections for the layout or its visible
  groups, then Winamp's own keys (Z X C V B, L, Ctrl+D, Alt+G/E/L, R, S, arrows…).
- **Regions** (`wal/region.ts`): `region=` on layers, `setRegion`, `setRegionFromMap`, and the Region
  class (from a bitmap or a map, offset, stretch, add, subtract, rectangles, bounding box). Clicks
  outside an object's region pass through; the picture is masked.
- **Active / inactive alpha** of layouts follows window focus.
- **Double size** (`scale`, Ctrl+D, `DOUBLESIZE` actions): every window scales, keeping its place
  relative to the main window; remembered.
- **Component bucket** (thinger): the skin's `wndtype` groupdefs, or icons for the playlist, Media
  Library, video, AVS and EQ windows (the skin's `winamp.thinger.*` bitmaps); scrolling and the MAKI
  methods; hover hints in the skin's hint text.
- **Playlist:** drag rows to reorder (a selection moves together), Ctrl+A, select all / none / invert,
  remove / crop selected, sort.
- **`File` / `XmlDoc`:** the importer now packages the skin's `.xml` / `.txt` / `.ini` files (up to
  2 MB), and scripts can read and parse them (`parser_*` callbacks).
- **TrueType sizes:** measured from the font's own ascent + descent instead of a fixed 0.82 × factor,
  and redrawn once web fonts finish loading.

### Done: gapless local files

- `PlayerCore` keeps a second, hidden `<audio>` for the next local or Navidrome track (`media://track`,
  `media://nd`, `media://nd-ep`), wired into the same EQ / preamp chain. It starts 15 ms before the
  current track ends; the main element then takes the song over at the same position (seeking until
  they're within 12 ms) with an 8 ms crossfade, so effects, visualizers and skins keep using the one
  element. Pause, stop, seek, a new load or an error cancel the handoff.

### Done: Navidrome gaps

- **Podcast episodes** play through `media://nd-ep/` and are no longer sent as songs for now-playing and
  scrobbles; Ctrl+H on one explains that episodes can't be starred.
- **Drag to reorder** on a playlist page (besides ↑ / ↓).
- **Save the player's playlist to the server** (right-click → Navidrome → *Save the playlist to the
  server…*): its Navidrome songs become a new server playlist.
- **In-skin browsing** (Ctrl+B panel): a YT / ND switch with Starred, Playlists, Albums and Artists,
  search, pages, lyrics (`main/navidrome/panel.ts` converts the server's pages).
- **Ctrl+K** searches the server too (with covers).

### Done: smaller package

- `build.electronLanguages: ["en-US"]`: the packaged app ships one Chromium locale instead of 55
  (`locales/` 49 MB → 0.5 MB).

### Verified

- `tsc`, `npm test` (new: playlist block moves, Region maths).
- `electron-builder --dir`: `release/win-unpacked/locales` holds only `en-US.pak`. (The installer and
  zip in `release/` weren't rebuilt.)
- Earlier in the session, with scratch profiles: harness renders of the five `.wal` skins (menus,
  keys, double size, bucket, regions); drag coverage measured over all WMP test skins and the `.wal`
  skins; `tests/harness/local-gapless.mjs` (two sine WAVs, longest silence at the join, skew, the main
  element taking over); a fake Subsonic server for the Navidrome changes (14 checks).
- Real mouse (SetCursorPos / mouse_event): CornerAmp Redux and the tutorial skin dragged and stopped
  following the mouse after release.

### Not verified

- One real-mouse grab of the tutorial skin near its bottom edge failed; that spot is solid in the
  harness and in the app's frame, and the later runs of that test couldn't find the app's window at
  all, so it looks like the test setup. Stopped there at the user's request (no more tests on their
  desktop). The real-mouse WMP drag wasn't repeated.
- The gapless and Navidrome checks weren't re-run after the last edits (the gapless one opens the app on
  the desktop). The headless harness renders of the five `.wal` skins were re-run later: no page errors.
- TrueType sizes against real Winamp; Linux / macOS.

### Known gaps

- AVS presets: dropped later in favour of MilkDrop (see above).
- Layout `desktopalpha`: closed. Windows are always per-pixel transparent, so every layout already
  gets desktop alpha; `Layout.setDesktopAlpha` / `getDesktopAlpha` now remember the flag for scripts
  (it was dropped, and the getter always said true). Turning it off doesn't flatten the window.

## 2026-11-24 (Winamp 3 / 5 modern skins: `.wal` importer, runtime and MAKI interpreter)

### Done

- **Importer** (`renderer/skins/import/wal.ts`): finds `skin.xml` (also one folder down), expands
  `<include>`s (relative to the including file; `@DEFAULTSKINPATH@` ones are Winamp's and skipped),
  packages each image once (BMP magenta keyed out), TrueType fonts, and the `.maki` files as they are.
  Bitmap fonts whose image only has the digits row (`numfont.png`) are detected. The preview is the
  skin's own screenshot. `.wal` is accepted by drop, Load skin, bulk import and the library (filter:
  Winamp); imported `.wal` packages get the current runtime on load, like `.wsz`.
- **MAKI** (`skin-runtimes/wal/makiParser.ts`, `makiVm.ts`): the bytecode as documented by Webamp
  (MIT); class GUIDs and method signatures from Webamp's std.mi data (`makiClasses.json`). A stack
  VM with event bindings (also on script-declared classes), user functions, stack protection and
  opcode 0x70, float division, string comparison ignoring case, a step limit, and calls that wait
  (a `PopupMenu.popAtMouse` pauses the script until a choice is made; the menu opens in windows
  of its own at the mouse, so a small skin window doesn't cut it off). Predeclared objects
  (System, Config, WinampConfig, PlDir) are filled in.
- **Runtime** (`skin-runtimes/winampModern.ts` + `wal/*`):
  - Containers → windows (`skinamp.window.open`), layouts (switch, shade), snapping and docking as in
    the classic runtime, remembered places / layouts / visibility; resize handles (`resize=…`).
  - Groupdefs (defaults + `inherit_group`), XUI tags with `onSetXuiParam` and `embed_xui`,
    `sendparams` (with `group=`), `hideobject`, `<scripts>`; a group's scripts start once it is in its
    layout; `onResize` when a layout appears.
  - Objects: layer, animated layer, button / toggle / n-states, text (bitmap fonts, TrueType, ticker,
    `display=` sources, `:componentname`), slider (seek / volume / pan / EQ / preamp / cfgattrib),
    status, grid / progress grid, rect, edit, vis, EQ curve, album art, menu-bar titles, layout status,
    components (playlist list, video region, YouTube Music Media Library, a spectrum for AVS).
  - System API (strings, maths, dates, private ints / strings, player state and control, EQ, VU,
    viewport, keys), Timer, List, BitList, Map (bitmap values), Region (no-op), PopupMenu, Config /
    ConfigItem / ConfigAttribute (shuffle / repeat mapped to the player), WinampConfig, Application,
    PlEdit, PlDir.
  - Colour themes (gamma sets), with the skin's theme list and COLORTHEMES_* actions.
  - Clicks are hit-tested by pixels (transparent parts of a picture, and empty parts of groups, let
    clicks through), and objects a script handles clicks on don't drag the window.
  - Stand-ins for Winamp's own Wasabi frames, buttons and title bars when a skin uses them without
    shipping them.

### Verified

- `tsc`, `npm test` (new: a hand-assembled `.maki`: header / tables, the System GUID, float division
  into an Int, call arguments with stack protection, event arguments, 0x70, string `+`, return value).
- Headless harness (`tests/harness/skinpage.mjs`, new `eval:` action) and the built app over CDP
  (scratch profiles, no real input), with the five skins in `test-skins/wal/`:
  - Winamp Modern 5.66: player (menu bar, time, song ticker, live spectrum, seek / volume), playlist,
    album art; Play clicked → playing; ML button → Media Library window with YouTube Music; window-shade
    layout; a video opened the video window with the picture; dragging the player moved the docked
    playlist and album-art windows with it.
  - MMD3: the colour-theme drawer slides out (script animation) and picking "clean | grey" recolours
    the skin.
  - CornerAmp Redux: its script picks the corner layout; right-clicking the title opens the script's
    corner menu in its own window, and "Right Down Corner" moved the player to that screen corner with
    the matching layout. Playlist / video windows in stand-in frames.
  - Winamp 3's default skin (stand-in frames around its content, thinger and playlist) and the
    skinning tutorial's skin.

### Not verified

- Anything with a real mouse (drags were CDP input, whose screen coordinates are off, so only that
  docked windows follow was checked), Linux / macOS, skins beyond the five.

### Known gaps

- Winamp's own menus (the skin's File / Play… titles, SYSMENU) open the player menu.
- Not done: accelerators (keyboard shortcuts in skin.xml), regions (`setRegion`, `region=`), layout
  transparency / `desktopalpha`, double size (`scale=`), the thinger / component bucket contents,
  drag and drop in the playlist, `File` / `XmlDoc` (they find nothing), and AVS presets (the AVS window
  shows the spectrum).
- TrueType text sizes are approximate (Wasabi's font sizes are taken as 0.82 × CSS px).

## 2026-11-24 (YouTube Music in skins, Ctrl+K, lyrics, playlists, gapless; Navidrome playlists and podcasts; hardware encoding)

### Done: YouTube Music

- **Browsing inside skins** (Ctrl+B, right-click → YouTube Music → **Browse in the skin**). One panel
  (`skin-sdk/libraryPanel.ts`: search, Home, the library tabs, album / artist / playlist pages, lyrics;
  text only, built with DOM calls) themed per skin:
  - **Winamp classic:** a **Media Library** window, as in Winamp 5 (Alt+L, the Options menu), framed with
    `gen.bmp` (the video window's frame code is now shared: `paintGenFrame`) in `pledit.txt`'s colours and
    font. It docks and snaps like the other windows and its open state is remembered.
  - **WMP:** a view window in the colours, selection colours and font of the skin's PLAYLIST element
    (`livePlaylists`), else in a palette taken from the skin's images (`skin-sdk/palette.ts`: the commonest
    colour as the background, readable text tinted from it, the most vivid common colour for the selection).
  - **VLC, K-Jöfol, native skins without a region:** the SDK opens a window of the skin's own in its palette.
  - **Native skins:** a `data-library` region, styled by `--library-*` CSS variables; `skinamp.library`
    (`call`, `mount`, `onToggle`, `openWindow`) for the rest. Calls go over the skin protocol (`lib` /
    `lib-result`; the host allows only the browsing methods) to `ytm:lib`, which runs the same validated
    functions as the YouTube Music window (one table in `main/ytmusic/index.ts`).
  - The panel's stylesheet sits inside it with `!important` positioning, because skins' runtimes style
    every `div` (`#app div { position: absolute }` in Winamp skins) and move elements between documents.
- **Ctrl+K quick search** (`main/quickSearch.ts`, `src/quicksearch/`): a frameless box over the player's
  display; the playlist (every word in title / artist / album / file name, accents ignored) and YouTube Music
  songs as you type. Enter plays (a YouTube song goes in after the current track), Shift+Enter queues (a
  playlist entry moves up to play next). The main process asks the renderer for its playlist
  (`main/playerQuery.ts`).
- **Lyrics:** the `next` endpoint's lyrics tab; timed lyrics from the Android Music client's answer (as
  ytmusicapi does, sent without the account), else the web page's plain ones, with their source. A Lyrics
  page in the window (Ctrl+8, right-click → YouTube Music → **Lyrics…**) follows the player, highlighting the
  current line from the hidden page's status; the in-skin panel has a Lyrics tab too.
- **Your playlists** (signed in): Add to a playlist (`playlist/get_add_to_playlist`, songs or a whole
  album / playlist), New playlist, New playlist from the player's playlist, Rename, Delete, Remove / Move up /
  Move down on your own playlist's page (`browse/edit_playlist` with the rows' `setVideoId`; own pages are
  the ones with the editable header). Names are asked in an in-page dialog (`prompt()` doesn't exist in Electron).
- **Gapless:** `main/ytmusic/player.ts` keeps two hidden pages. While a track plays, the core
  (`maybePreload`, 10 s in or halfway) hands the engine the next entry (shuffle now picks it ahead,
  `shufflePick`); a muted standby page loads it and holds it paused at its start. Moving on swaps the pages.
  An ad in the standby page is paused and plays when that page becomes the playing one (ads are never run
  in the background). Right-click → Settings → **YouTube Music: gapless** (`ytGapless`).
- **YouTube's cookie notice is refused automatically:** the session gets `SOCS=CAI` (the "Reject all"
  answer) before any page loads, unless it already holds an answer; if the notice shows anyway, the hidden
  page presses its "Reject all" (the `set_eom=true` form) with a real click, and only after 10 s of that does
  the user see it.

### Done: Navidrome (playlists, podcasts)

- **Editing the server's playlists** (the user's own; another user's and smart playlists stay read-only):
  - Playlists page: **New playlist…**. Playlist page: **Edit…** (name, comment, public) and **Delete**.
  - **Add to a Navidrome playlist…** in the right-click menu of songs, albums, artists and playlists, and on album and playlist pages: the user's playlists, or a new one made with those songs.
  - On the playlist page: ↑ / ↓ / ✕ on each row (Alt+↑ / Alt+↓ / Delete from the keyboard). Before a remove or reorder, the main process checks the entries against the server's current list; if it changed, nothing is changed and the page reloads.
  - Requests longer than 6000 characters (big song lists) go as a form POST.
- **Podcasts** (Ctrl+9 in the window): newest episodes and the podcasts; a page per podcast with its episodes, newest first. **Add podcast…** (feed address, http/https only), **Check for new episodes**, **Remove podcast**. Episodes the server hasn't downloaded are greyed out with their status and a **Download on the server** button. Downloaded ones play, play next and add like songs, through `media://nd/<streamId>`. Servers without the podcast calls (501 / 404 / "not implemented") get an explanation instead.

### Done: hardware video encoding

- **Hardware H.264 encoding for the ffmpeg fallback** (`main/ffmpeg.ts`): when a stream re-encodes video (formats Chromium can't decode, and the exact-seek `x=1` path), the first hardware encoder that ffmpeg lists *and* that passes a 30-frame test encode is used: Windows NVENC → QSV → AMF, Linux VAAPI (`/dev/dri/renderD128`) → NVENC → QSV, macOS VideoToolbox. Probed once, on the first re-encode (startup isn't slowed); otherwise libx264 as before. Output stays High-profile 4:2:0 H.264, keyframe every 250 frames, same fragmented MP4.
  - A hardware encode that fails before sending anything (e.g. a resolution the GPU can't do) is retried with libx264 in the same request, and that encoder isn't used again this run.
  - Right-click → Settings → **Hardware video encoding** (`hwEncode`, on by default).
  - The chosen encoder is logged once. `SKINAMP_HW_ENCODERS` (comma list) overrides the candidates, for testing.

### Dropped

- **K-Jöfol dock mode following other applications' windows** (Noatun's does): it would need a native
  module per OS and can't work on Wayland. Dock mode stays the compact layout (README, `kjofol.ts`).

### Verified

- `tsc`, `npm test` (new: lyrics parsing timed / untimed / plain, add-to-playlist targets, editable pages and
  `setVideoId`, create / remove / move / rename / delete requests, a refused edit, mobile requests without the
  account, Ctrl+K matching, the palette), `npm run ytm-smoke` (live, signed out: lyrics plain and synced).
- `tests/harness/ytm-gapless.mjs` (built app, fresh profiles, live): with the standby page the second song
  plays 20 ms after the switch, without it 198 ms (plus the 0.4 s the first song is ended early, in both).
  Two hidden pages with gapless on, one with it off. Both fresh profiles played without the cookie notice.
- Built app over CDP (scratch profiles), in-skin panel opened, home loaded, a search run, a double-click
  played through the player (a 50-track radio), screenshots checked:
  - Winamp `base-2.91.wsz` and `ClassicTest.wsz`: Media Library window with the `gen.bmp` frame and title,
    `pledit.txt` colours; opened by a real Ctrl+B (guictl) and by Alt+L.
  - WMP `9SeriesDefault.wmz` (PLAYLIST colours and font) and `ALXVortex.wmz` (no PLAYLIST: the palette,
    sampled from the skin's view windows).
  - `VltTest.vlt` and `KjofolTest.kjofol`: the SDK's own window in the skin's palette.
  - A native test skin with a `data-library` region and `--library-*` variables.
- Ctrl+K with a real key: the playlist entry and YouTube Music songs listed together (thumbnails load),
  Shift+Enter queued the song at the end, the box closed.
- The YouTube Music window's Lyrics page: 82 lines, the current line follows the song.
- Navidrome, built app against a fake Subsonic server that keeps state (22 checks, all pass): create from the Playlists page and from the picker; another user's playlist shows no edit controls; ↓, Alt+↑ and ✕ change the server's list and the page; Edit… saves the name, comment and public; a stale page is refused and reloads; album → playlist adds all its songs; delete goes back to the list; add podcast, a refused file:// feed, download on the server makes an episode playable, an episode plays from its streamId, remove podcast, a server answering 501.
- Hardware encoding on this machine (Intel UHD 770 + GeForce GT 710): the bundled ffmpeg lists nvenc / qsv / amf / mf; NVENC and AMF fail the test encode, QSV passes and is picked. Over CDP: an MPEG-2 / MP2 `.avi` plays through QSV and seeks; an H.264 / AC3 `.mkv` with 20 s keyframes seeks through the `x=1` re-encode on QSV; a 4320×2160 MPEG-4 `.avi` makes QSV fail and plays through the libx264 retry; with no usable candidate it falls back to libx264.

### Not verified

- Signed in to YouTube Music: playlist editing (add / new / rename / delete / move / remove), the
  add-to-playlist list. The requests follow ytmusicapi and the web app; only synthetic responses were tested.
- An ad landing in the standby page (none came up in the runs).
- The cookie-notice fallback click (the cookie alone was enough).
- A real Navidrome server (and whether its version has podcasts), cover art for podcasts.
- VAAPI (Linux), VideoToolbox (macOS), a GPU where NVENC or AMF works; the new Settings checkboxes with real clicks.

### Known gaps

- Gapless covers YouTube Music → YouTube Music only; local files still switch sources on the one `<video>`.
- Navidrome: playing a podcast episode sends its stream id for now-playing and scrobbles (servers may reject
  those; logged only), Ctrl+H on an episode says "not found"; reordering is up / down only; the player's
  playlist can't be saved to the server yet. The in-skin panel and Ctrl+K cover YouTube Music, not Navidrome.

## 2026-11-23 (YouTube Music video in other skins, A/V sync)

### Done

- **VLC skins showed no video at all** (local files too): the `<video>` sits under the skin, and
  themes put a backdrop or a "no video" image under their `Video` control (VLC's own video
  window covers those). While a picture plays, every other control of that layout now gets a
  hole cut where the video goes (`cutVideoHole`, `clip-path` with `evenodd`); clicks still hit
  the window as before.
- **Fullscreen video for every skin**: F11 (player windows) and right-click → **Fullscreen
  video** (greyed out without a picture). K-Jöfol and many WMP skins have no video area, so
  this was the only way to see a music video there. Fullscreen opens on the display under the
  pointer when it's over a player window, otherwise on the main window's display (F11 from the
  keyboard), and the window is raised (`moveTop`).
- A/V sync: no audio delay added (measured below).

### Verified

- `scratchpad ytv-test.mjs` (CDP, a fresh profile that rejects Google's cookie notice), with
  dQw4w9WgXcQ: WMP `Television.wmz`, VLC `default.vlt` and `windows_media_player_12.vlt`, and
  Noatun's K-Jöfol skin. The picture reaches the player, shows in the skin's video area, goes
  fullscreen (1920×1080, in the overlay) and comes back still playing. All pass.
- Real screen (guictl region screenshots): Television shows the video in its TV; both VLC
  themes show local video and the YouTube video after the fix (before: black, and the music
  note); K-Jöfol fullscreen via F11 (sent through CDP's input pipeline, so the app's own key
  handling ran), then Esc.
- Sync: the brightness of every frame sampled in the hidden page and in the player, then
  cross-correlated: the player's picture trails the page's by 45–65 ms (WebRTC
  capture→display 41–67 ms by `requestVideoFrameCallback`). The page's sound has about 50 ms of
  output latency (`baseLatency` 10 + `outputLatency` 40), so the picture trails the sound by
  roughly 0–15 ms, under what people notice.
- `tsc`, `npm test`.

### Not verified

- F11 and the menu item pressed by hand; Bluetooth audio (much higher output latency: the
  picture would then lead the sound, which a DelayNode can't fix).

## 2026-11-23 (Navidrome extras)

### Done

- **Internet radio** (`subsonic.ts` `radios` / `radioStream`): a Radio page (Ctrl+7) lists the server's stations (http(s) streams only). They play from `media://nd-radio/<stationId>`: the main process looks the address up on the server (kept 10 minutes) and streams it, because the player's CSP allows no http media. A live stream skips the "find the duration" seek.
- **Ratings**: `userRating` on songs and albums; `setRating`. Song rows show their stars; the item menu has a row of five stars (clicking the current one removes the rating). Right-click → Navidrome → **Rate this song** for the one playing.
- **Lyrics**: OpenSubsonic `getLyricsBySongId` (synced preferred, `offset` applied), else the classic `getLyrics` by artist and title; a server error there means no lyrics. A Lyrics page (Ctrl+8, or right-click → Navidrome → **Lyrics…**) shows the playing song's and follows the player to the next song. For synced lyrics the page asks for the position (`nd:watch-position`); the player then sends it about 5 times a second (`nd:position`), only while the page is open, and the current line is highlighted and scrolled to the middle.
- **F1**: with YouTube Music off and Navidrome on, Ctrl+H is listed under Navidrome as "Star / unstar"; with Navidrome off, it reads "Like / unlike".
- Dropped from the roadmap: full ASS styling and image subtitles (PGS / VobSub); K-Jöfol dock mode following other programs' windows (needs a native module per OS and can't work on Wayland). Dock mode stays the skin's compact layout in a normal window.

### Verified

- Unit tests: stations (non-http dropped), station lookup, setRating, song rating, synced lyrics with offset, the getLyrics fallback, no lyrics.
- The built app against a fake Subsonic server (CDP): a station plays through `media://nd-radio` from a chunked stream with no length; the Radio page lists it without a star button; the lyrics page shows the synced lines and the highlight follows the song line by line (screenshot checked); a song row shows ★★☆☆☆, the menu shows two lit stars, and picking four sends `setRating id=s1 rating=4` and updates the row.

### Not verified

- A real Navidrome server (stations, lyrics embedded in files or `.lrc` sidecars), the player-menu Rating submenu and Lyrics item by hand, the F1 text.

## 2026-11-23 (settings, small gaps)

### Done

- **Right-click → Settings**, saved in settings.json:
  - **YouTube Music** on / off (`ytMusicEnabled`). When off:
    - its windows close and the hidden page is destroyed;
    - every `ytmwin:` / `ytm:` call is refused, except `ytm:load`, which answers with an error status so the player says why;
    - the menu, keys and F1 entries are hidden, and `--ytmusic` does nothing;
    - playlist files skip YouTube links.
  - **Navidrome** on / off (`navidromeEnabled`). When off:
    - the window closes;
    - `media://nd` and `media://nd-art` answer 503, and scrobbles are dropped;
    - the menu, keys and F1 entries are hidden;
    - the login stays saved.
  - The renderer learns the state over `services:get` / `services:changed`. A playing track of a service that's turned off stops, with a toast. Ctrl+R / Ctrl+H explain why they do nothing.
  - **A different skin at every start** (`randomSkin`): `skin:last` picks a library skin, or the built-in one, other than the last one used. `--skin` wins.
  - `loadSettings` now keeps the file in memory (the media protocol asks on every request).
- **VLC playtrees as a tree:**
  - Runs of 2+ tracks from the same album become nodes, drawn with `openimage` / `closedimage` (▾ / ▸ without them). Tracks are drawn with `itemimage`, indented.
  - Click a node to open or close it; double-click to play from its first track. Scrolling counts rows.
  - `flat="true"` and Playlist controls are unchanged.
  - The SDK's playlist entries now carry `album`. Skins never see paths, so folder nodes aren't possible.
- **Navidrome ALAC in .m4a:** when Chromium can't decode a song that the server did send (checked with a 2-byte range request), the entry switches to `?mp3` and plays the server's transcode. Saved playlists then keep `&format=mp3`.

### Verified

- Built app, scratch profile, CDP (both services off, `--ytmusic --navidrome`):
  - no YouTube Music, Navidrome or hidden youtube.com page opened;
  - radio, like and star are refused with the "turned off" message, and `media://nd` answers 503;
  - a `ytm:` track stops with the reason and no page loads.
  - Six starts in a row: a different skin each time, the built-in one included.
- A fake Subsonic server (ALAC `.m4a` raw, MP3 with `format=mp3`): the song plays through the transcode. A server error answer isn't retried as MP3 ("did not send").
- `skinpage.mjs` with the test theme switched to `flat="false"`, 7 tracks with albums:
  - nodes and indented tracks show, and the playing track is highlighted;
  - a click closes a node, and a double-click on a node sends `playIndex 3`;
  - the flat theme renders as before.
- `tsc`, `npm test`.

### Not verified

- The Settings menu with real clicks: the user was at the machine. The click handlers only call `saveSettings`, whose change listeners the CDP runs above covered.

### Left as is

- Mixed DPI (Winamp classic windows) and the unverified shortcuts need real hardware / input.

## 2026-11-23 (Navidrome)

### Done

- **Subsonic client** (`src/main/navidrome/subsonic.ts`):
  - Token login: md5(password + salt). The password is never sent or stored.
  - Album lists, album, artist and playlist pages, artists, playlists, starred items, search3, getSong.
  - Star / unstar, scrobble.
  - Errors carry the server's message. API calls time out after 30 s.
- **Login** (`src/main/navidrome/index.ts`): the token and salt go in settings.json, the token encrypted with `safeStorage` (async API) when the OS offers it.
- **Streaming:** `media://nd/<songId>` and `media://nd-art/<coverId>` are new hosts of the media scheme (`serveMediaHost`). The main process fetches from the server with `net.fetch`.
  - Range and the content headers pass through. Error answers (JSON / XML) become 502.
  - Songs whose suffix Chromium can't play get `?mp3`, so the server transcodes.
  - Covers: a track's `art` can be a media:// URL. The player reads it into `cover` as a data: URL, so every skin gets it the usual way.
- **The Navidrome window** (`src/navidrome/`):
  - A connect form, with a warning for plain http to a non-local address.
  - Pages: recently added / played, most played, random, all albums ("Load more"), artists by letter, playlists, starred, search.
  - Album / artist / playlist pages with Play, Play next, Add and a star. Rows show the track number on album pages.
  - Right-click menus, Back, Ctrl+1…6, Ctrl+F, Esc. The playing song is highlighted.
- **The player:**
  - `nd:queue`: Play replaces the playlist, Play next and Add insert.
  - Ctrl+H stars or unstars a Navidrome song. Right-click → Navidrome has Open, Search and a "Star this song" check.
  - Shortcuts: Ctrl+N and Ctrl+Shift+N.
  - Scrobbling (`ndScrobble.ts`): "now playing" when a song starts playing, then a scrobble after half the song or 4 minutes of playing time. Songs under 30 s aren't scrobbled.
- **Playlists** keep Navidrome songs as `<server>/rest/stream?id=…[&format=mp3]`, and load them back while connected to that server.
- Tests: token, server addresses, URL helpers, the client's requests and parsing against recorded answers, error messages.

### Verified (in the app, against demo.navidrome.org, DevTools input)

- A wrong password shows "Wrong username or password". demo/demo connects, and the first page shows covers through `media://nd-art/`.
- Clicking song 2 on an album queued all 9 songs and played song 2 with its cover. The window highlighted the row.
- `media://nd/` Range requests come back as 206 with the right byte range. An unknown id returns 502.
- Ctrl+H's call starred and unstarred the playing song, and the window's star followed both times.
- Search (songs, albums, artists), an artist page, playlists (158), starred, artists by letter, and Back all work. The demo is slow: the artist index takes 6–10 s.
- After a restart, the login was restored (decrypted) and an album played in the Winamp classic skin: titles in the playlist, cover in the skin's state.
- A playlist file with two demo songs and one from another server loaded the two (with covers) and skipped the other. The transcoded (`format=mp3`) one played and seeked to 120 s.
- The saved token is DPAPI-encrypted. Disconnecting removes it, and `media://nd/` then returns 404.

### Not verified

- Saving a playlist through the dialog (the screen was locked): the location code is the same as the loader's format above.
- The scrobble itself (no warnings were logged; the demo's play counts are shared by everyone).
- Servers other than Navidrome (Gonic, Airsonic…), and LDAP / reverse-proxy logins that refuse token authentication.
- ALAC in .m4a: the suffix says m4a, so it's requested raw, and Chromium can't decode ALAC.

## 2026-11-23 (separate Winamp windows)

### Done

- **`skinamp.window.open(name, bounds, title)`**: native skins can open more windows
  (SKIN_FORMAT.md, "More windows"). The sandboxed skin frame gets `allow-popups`. main.ts
  allows only `about:blank` with the frame name `skinwin:<mount>:<name>`, which keeps the
  skin's sandbox and origin. These windows are owned by the main window (`parent`), so they
  minimize with it and have no taskbar button. They join `viewWindows`, so always-on-top,
  shortcuts and file drops work there. The skin moves its own DOM into them, so there is still
  one script and one state. Added the `windowBounds` / `windowMove` commands, the
  `win:set-bounds` IPC, and `win:close-skin-windows` (called from htmlSkin's destroy).
- **The SDK in those windows**: copies the skin's stylesheets (with a `<base>`), handles
  `data-drag`, the context menu, and `startDrag(e, move)` for skin-placed drags. A
  `[data-video]` region in another window gets the picture frame by frame: htmlSkin draws the
  `<video>` into an OffscreenCanvas at the region's size, fitted and with subtitles
  (`drawSubtitle`, now exported from the WMP elements), and transfers an ImageBitmap. The SDK
  shows it in a `bitmaprenderer` canvas.
- **Winamp classic** (winampClassic.ts, "windows"): each window is its own window.
  - The main window brings everything docked to it, transitively, closed windows included.
  - Dragging the EQ, playlist or video window moves only that window.
  - Windows snap to each other and to the screen's work area within 10 px.
  - Shading, or resizing the playlist, pushes the windows docked below or to the right.
  - Double size scales the positions around the main window's corner.
  - Positions are saved relative to the main window.
  - Alt+F4 on a window acts like its close button.
  - The runtime registers document listeners in every window (`onDocs`, `docOf`).
  - Hosts without `window.open` (the test harness) still get the stacked layout.
- **Library Winamp skins run the current runtime** (`skins/import/runtimes.ts`): loading an
  imported `.wsz` package swaps in this build's `classic.js` and `style.css`, so library skins
  pick up runtime changes without being imported again. Not for VLC / K-Jöfol packages: their
  config.js changed shape (2026-11-19/20), so an old package can't run today's runtime.
- **The main window's position is saved after skin drags.** `moved` doesn't fire for
  `setPosition`, so `win:set-position` now saves 500 ms after the last move.

### Verified (DevTools input and window positions, screen locked)

- ClassicTest.wsz opens four windows with the EQ and playlist under the main window and the
  video window to its right.
- Dragging the main window by (50, 40) moved the windows docked to it and left one 12 px away.
- Dragging the EQ moved only the EQ. Released 7 px below the main window, it snapped flush.
- Shading the main window moved the EQ and playlist up 102 px, and they came back when it was
  unshaded. Ctrl+D doubled every window and kept them docked.
- Alt+G and the EQ's close button close its window. Reopening puts it back where it was.
- The playlist resizes from its corner.
- Positions survive a restart, including from the library copy of the skin.
- The test video plays in the separate video window.
- Switching to the default skin closes the extra windows.
- Minimizing hides them; restoring shows them.
- `npm test` and `npm run typecheck` pass.

### Then, with the real mouse (guictl, three 1920 px monitors side by side)

- Dragging the main window by (50, 40) moved all four windows by exactly that.
- An EQ dropped 5 px from the main window's left edge snapped flush, with its bottom lined up
  with the playlist's top.
- The main window moved onto the right-hand monitor with its docked video window. The
  playlist, no longer docked once the EQ was gone, stayed behind. Positions survived a restart
  across monitors.
- Released 5 px short of the right edge of the first monitor, the window snapped to it. The
  edge snap now uses the screen the window is on during the drag, not the one it started on.
- Dragging an EQ band in the EQ window set it, and X typed there started playback.
- **Fixed: fullscreen from the separate video window.**
  - The EQ and playlist windows covered the fullscreen video: Windows keeps owned windows above
    their owner. The skin's windows now hide during fullscreen and come back after.
  - Fullscreen went to the main window's monitor. It now uses the monitor under the pointer.
  - Esc did nothing, because activating the main window gave focus back to the skin frame
    (htmlSkin's `focusFrame`). Focus now stays alone while fullscreen is on.
  - Verified: double-clicking the video window on the second monitor went fullscreen there
    with nothing on top, and Esc brought all four windows back.

### Not verified

- Mixed DPI.
- The shaded main window is reported as 39 px tall (Windows' minimum window height). The
  extra strip is transparent and click-through, as before.

## 2026-11-23 (YouTube Music videos, ad skipping)

### Done

- **Music videos in the skins.** The hidden page captures its `<video>` (`captureStream`) and
  sends the picture over a local WebRTC connection: the page offers, the player answers, the
  main process relays (`ytp:video-signal` / `ytm:video-signal`), no ICE servers, no trickle.
  The status carries `video` (a picture with a size); `PlayerCore` then puts the stream in its
  `<video>` (`srcObject`), so every skin's video area and fullscreen show it. A capture stops
  getting frames when YouTube swaps the media (ad → song) while its track still says 'live',
  so the page captures again on `loadedmetadata` / `resize`. mDNS host-candidate hiding is off
  (`WebRtcHideLocalIpsWithMdns`) so the two ends connect without a lookup.
- **Ads skip themselves when YouTube allows.** YouTube ignores script clicks (`isTrusted`), so
  the page sends the Skip button's position and the main process clicks it with
  `sendInputEvent` (`ytp:press`). This also fixes the window's Skip ad button and Ctrl+Shift+A,
  which never worked. Ads without a Skip button play to the end.
- Winamp classic: a right-click on a slider (EQ, volume, balance, seek) no longer moves it.

### Verified (in the app, Winamp classic skin, signed out)

- A music video (dQw4w9WgXcQ): the ad shows in Winamp's video window, its Skip button is pressed
  as it appears (5 s into a 95 s ad), then the video shows at 640 px while it plays.
- An audio-only song (lYBUbBu4W08): ad shown and skipped, then no picture: the video window
  closes.

### Not verified

- WMP / VLC / K-Jöfol skins' video areas and fullscreen with a YouTube video (same `<video>`
  element as local files, so expected to work). Audio/video sync was not measured (the picture
  goes through a WebRTC encoder, so it may trail the sound slightly).

## 2026-11-23 (liking YouTube Music songs)

### Done

- **Liking songs** on the signed-in account: InnerTube `like/like` / `like/removelike`
  (`InnerTube.setLike`), and `likeStatus` from the `next` endpoint's `playerOverlays` like
  button. Rows carry `liked` from their menu's `likeButtonRenderer` (playlist, album and
  liked-songs pages say; search results mostly don't).
- The YouTube Music window: a heart on song rows when signed in (filled and always shown when
  liked), and Like / Remove from liked songs in the row menu. Changes from anywhere update the
  hearts on screen (`ytmwin:liked`).
- The player: Ctrl+H (all windows) and right-click → YouTube Music → **Like this song** (a
  checkbox, ticked when the playing song is liked) toggle the playing song, with a toast. The
  main process looks up the playing song's status when it starts and caches it; signing in or
  out drops the cache. Signed out, it says to sign in.

### Verified

- Unit tests: like status from row menus, the playing song's status (not a queue row's), the
  like / removelike requests. Typecheck.
- Signed out, in the app: no hearts on rows; Ctrl+H on a playing YouTube Music song shows "Sign
  in to YouTube Music to like songs"; the menu item is there, enabled and unticked.

### Not verified

- Liking against a real signed-in account (it would change the account): the hearts' initial
  state, the request going through, the menu tick.

## 2026-11-23 (app icon)

### Done

- **App icon**: `build/icon.svg` is the source. `npm run icon` renders it with Electron's Chromium
  (no image libraries) into `build/icons/<n>x<n>.png` (16 to 1024) and `build/icon.ico` (16 to
  256, PNG entries); the outputs are committed, so CI doesn't render. electron-builder uses them
  for the Windows exe / installer and the Linux packages, every window gets `dist/icon.png`
  (`browser-window-created`, for Linux and `electron .`), and the Nix package installs them into
  `share/icons/hicolor` for its desktop entry.

### Verified

- `npm run dist`: no "default Electron icon" warning; the exe's icon is the new one.
- `electron .`: the taskbar shows the icon. Typecheck, `npm test`.

### Not verified

- Linux packages and the flake (as before).

## 2026-11-23 (shortcuts, small gaps)

### Done

- **Keyboard shortcuts** (`src/shared/shortcuts.ts`, `src/main/shortcuts.ts`): one table drives the
  key handling, the right-click menu's accelerator hints and the F1 list. Keys are caught in the main
  process (`before-input-event`), so they work in any skin, iframe or view window, and they all use
  Ctrl or F-keys, so skins' bare-key hotkeys stay theirs. Text-editing combos only apply in the
  player's windows. Media keys are registered system-wide (Chromium's own media-key handling is off,
  so they don't also pause the element or drive the hidden YouTube page).
- **YouTube Music shortcuts**: open (Ctrl+Y), search (Ctrl+Shift+Y, focuses the box), radio from the
  current song (Ctrl+R; a local file is matched by artist + title), skip ad (Ctrl+Shift+A); in its
  window Ctrl+1…7 for Home and the library pages, Ctrl+W / Esc to close. The menu got a YouTube Music
  submenu with the same.
- **Winamp classic**: EQ Auto (a preset per track, kept by file name or YouTube id in the skin's
  storage; PRESETS → Save… → *Save for this track*); the Options menu (clutter bar O and MISC →
  Options); R / S / Alt+G / Alt+E.
- **VLC**: `speed.slider` (logarithmic 0.25×–4×, 1× in the middle).
- The skin snapshot's track has `fileName`. `--keys=ctrl+M,alt+G` (testing) presses keys before a
  `--screenshot`.
- **Fixes found by testing with real input** (guictl):
  - Native skins never had keyboard focus: their mousedown handlers call `preventDefault()`, which
    also stops a click from focusing the skin's iframe, so Winamp's Z X C V B / R / S / Esc did
    nothing. The SDK now focuses the frame on mousedown, and the player focuses it on load and
    whenever the window is activated.
  - `PlayerCore.setEqGain` and the EQ on/off switch didn't emit a change, so while stopped or paused
    a skin's EQ graph didn't redraw and a Winamp preset saved (named or per-track) the previous
    gains. Both now emit, and the band gains and on/off are remembered across runs (the preamp
    already was).
  - Options menu: "EQ Auto presets" is now a toggle with a check mark (it only opened the EQ).
  - F1 list: the dialog's font is proportional and drops tabs, so lines are "keys: what".

### Verified

- Typecheck, `npm test`.
- With real key presses and clicks (guictl, Winamp test skin):
  - Ctrl+P plays / pauses; Ctrl+↓ lowers the volume, also while the skin frame has focus.
  - The play/pause media key, with the player in front and with another app in front.
  - Winamp keys with no click first: S (shuffle), Alt+G / Alt+E (windows close and the window
    shrinks, then come back), Ctrl+D (double size), Esc (closes Options).
  - F1 opens the list; Ctrl+Q quits.
  - Ctrl+Shift+Y opens YouTube Music with the search box focused (typing shows suggestions); Esc
    clears the box, then leaves it, then closes the window; Ctrl+Y opens, Ctrl+W closes.
  - Ctrl+R against YouTube Music: 12 radio songs inserted after the current track.
  - The Options menu opens from the clutter bar's O and shows the current state.
  - EQ Auto: a preset saved for the track loads when the track starts (EQ left flat, app quit and
    restarted with AUTO on: the band comes back); with AUTO off, flat stays flat.

### Not verified

- Stop / next / previous media keys; Ctrl+Left / Right with real tracks; the YouTube Music window's
  Ctrl+1…7; Ctrl+T; a VLC theme that really has a `speed.slider`; anything on Linux.

### Known gaps

- VLC: a real tree (our playlist is flat).
- K-Jöfol: dock mode doesn't follow other applications' windows (Noatun's does).

## 2026-11-23 (packaging)

### Done

- **License**: GPL v3 only (`LICENSE`, `package.json`, `flake.nix`). The bundled ffmpeg-static
  binary is also GPL v3, a separate program run as a child process.
- **Packaging** (`npm run dist`, electron-builder): Windows NSIS installer + zip, Linux AppImage +
  tar.gz, into `release/`. ffmpeg-static is unpacked from the asar (the path rewrite in
  `main/ffmpeg.ts` already expected that). npm 11's `allowScripts` approves the install scripts of
  ffmpeg-static, esbuild and electron-winstaller.
- **Release workflow** (`.github/workflows/release.yml`): a `v*` tag builds on Windows and Ubuntu
  runners (version from the tag, `npm test` first) and publishes a GitHub release.
- **Nix flake**: `packages.default` (buildNpmPackage with `importNpmLock`, so no deps hash; nixpkgs'
  Electron and ffmpeg via `SKINAMP_FFMPEG`; a desktop entry), `apps.default`, `devShells.default`.

### Verified

- `npm run dist` on Windows: installer and zip built; the unpacked app starts, renders the
  remembered skin, and its ffmpeg is in `app.asar.unpacked`.

### Not verified

- The flake (no Nix on this machine): needs `nix build` / `nix run` on Linux, then `flake.lock`
  committed.
- The workflow and the Linux packages: only run once a tag is pushed.
- No code signing. (The app icon came later the same day.)

## 2026-11-23 (later)

### Done: the WMP gaps

- **Keyboard on single elements** (`wmp/elements.ts`): an element with `tabStop="true"` or a key /
  focus handler takes focus (Tab order for tab stops, a click for the rest, the view's
  `focusObjectID` at load) and gets `onkeydown` / `onkeypress` / `onkeyup` before the view; a
  handler that sets `event.cancelBubble = true` or `event.returnValue = false` keeps the key from
  the view. Enter / Space press a button focused from the keyboard (dotted focus rectangle, as
  WMP). `onfocus` / `onblur` on any element. `tabStop` set from script after load works too.
- **Drops on extra view windows**: view windows get their own preload (`preload/viewPreload.ts`)
  that turns dropped files into paths and sends them, through the main process, to the main
  window's drop handling (media, playlists, subtitles, skins). Filling the window with
  `document.write` removes every listener, so the renderer asks for them back (`armDrops`).
- **Stock images**: checked WMP 12's `wmploc.dll` / `.mun`: there are no `RT_IMAGE` resources and
  no `RT_BITMAP #521` (the only stock image the 175 test skins use, Revert's placeholder art), so
  WMP 12 draws nothing there either. Left as is: no warning, nothing drawn.

### Verified

- Harness (new `key:<name>` action in `shoot.mjs`): a test skin with two tab-stop buttons:
  `focusObjectID`, element-then-view order, `cancelBubble`, Tab + Enter, onfocus.
- Electron, `--remote-debugging-port`: a two-view skin; a file dropped (CDP drag events) on the
  second window lands in the playlist.
- All 174 test skins in the harness: same 42 skins with script errors as before (their own
  undefined ids / functions), nothing new. `npm test`, corpus scan: pass.

- **SDK storage** (`skinamp.storage.get/set/remove/keys`): strings a native skin keeps between
  runs, saved by the host in its localStorage per skin (by original file name for imported
  skins), at most 256 KB. A skin's own localStorage doesn't last, its `skin://<id>` origin is
  new each mount. The host now sends nothing before the skin's `ready`, then its storage, then
  the first state, so a skin can read its storage in the first `state` event.
- **Winamp classic**: EQ presets (`winampEq.ts`): Winamp's 17 built-in presets (its own values,
  as Webamp ships them), the user's own (Save / Delete, in `skinamp.storage`), `.eqf` / `.q1`
  files (all their presets are added, the first applied), Flat. The playlist's window shade
  (Webamp's layout: track, length, restore, close, width-only resize; double-click title / bar).
  The window state is remembered: EQ / playlist open, both shades, double size, playlist size,
  visualizer mode.

### Verified (Winamp classic, SDK storage)

- `npm test`: EQ value mapping (1 / 33 / 64 = −12 / 0 / +12 dB), the built-in list, `.eqf` write
  and read back, other files rejected.
- Harness, `base-2.91.wsz`: presets panel, applying Rock (10 `setEqGain` commands), saving it as
  "My Rock" (new `type:` / `key:` actions in `skinpage.mjs`), the playlist shade by button and
  double-click both ways, a saved layout restored (EQ closed, playlist shaded at 350 px, scope).
- Electron: `skinamp.storage` values survive a restart (with a normal close; a killed app may not
  have written them yet, as with any localStorage).

### Known gaps

- VLC: a real tree (our playlist is flat), playback-speed sliders.
- K-Jöfol: dock mode doesn't follow other applications' windows (Noatun's does).
- Winamp classic: EQ "Auto" (per-file presets), the Options menu.

## 2026-11-23

### Done: the importers' smaller gaps

- **Playlists in the player** (`shared/playlistFile.ts`, `main/tracks.ts`, `renderer/core/playlistIo.ts`):
  load `.m3u` / `.m3u8` / `.pls` / `.xspf` (relative and `file://` paths, YouTube links become
  YouTube Music tracks, missing files and other URLs are skipped), save as `.m3u8` or `.pls`, and
  "Add folder" (recursive, in name order). Playlist files and folders also work from Open, drops
  and the command line. Context menu: Add folder…, Playlist ▸ Load / Save.
- **Player**: repeat-one and playback speed (0.25–4×, pitch kept; on YouTube Music it never
  applies to ads), the track's bitrate / sample rate / channels.
- **SDK**: `playlist.addFolder/addUrl/load/save`, `player.setRepeatOne/setRate`, `waveform()`,
  `window.moveTo/moveBy`; the snapshot has `repeatOne`, `rate`, `track.bitrate/sampleRate/channels`.
- **Winamp classic**: double size (Ctrl+D, clutter bar "D"), the clutter bar's O/A/I/D/V
  buttons, oscilloscope (click the visualizer: spectrum → scope → off), skin cursors
  (`.cur` / `.ani` → PNG + hot spot, `import/cursor.ts`), a video window framed with `gen.bmp`
  (with its letters) that opens while a video plays, resizable playlist (25 × 29 steps, with the
  bottom tiles and visualizer box), Add URL / Add folder / Load / Save list / File info, kbps and
  kHz, mono/stereo from the channel count.
- **VLC**: `<BitmapFont>` (VLC's digits/text metrics), `font="a;b"` and image fallback lists,
  `<IniFile>` constants in colours, `<win>.maximize()` / `unmaximize()` / `isMaximized`,
  `vlc.faster()` / `vlc.slower()` and `$R`, `playlist.setRepeat` / `isRepeat`,
  `playlist.load()` / `save()`, Playtree item icons. Windows docked left of or above the main
  one now go there (the host window moves). A list's `<Slider>` is placed like the list's
  siblings, as VLC does (it was placed inside the list).
- **K-Jöfol**: dock mode (`DockModeButton` / `UnDockModeButton`), window shade (double-click
  the background), the playlist window (`PlaylistBmp`, `PlaylistWindow…Button`, list, counts),
  `IncludeRCFile`, the pitch knob and `PitchText` (0.8–1.2× speed, as Noatun), `MP3KbpsWindow` /
  `MP3KhzWindow`, oscilloscope (click the analyzer). The seek region no longer blocks clicks
  on the controls under it.

### Verified

- `npm test`: new checks for playlist parsing/writing, YouTube links, cursors, VLC bitmap-font
  metrics, IniFile constants, `.rc` includes. All pass.
- Harness (headless Chrome): Winamp's `base-2.91.wsz` (cursors, video window, double size,
  scope, playlist resize); VLC's `default.vlt` (playlist, maximize) and VLC's own `winamp2.xml`
  packaged with `base-2.91` bitmaps (bitmap fonts land on Winamp's digit positions, IniFile
  colours); a test theme with the playlist docked above; Noatun's four K-Jöfol skins (main,
  dock, shade, playlist, scope, seek, pitch).
- Electron: `base-2.91.wsz` playing `samples/test-video.webm` in the `gen.bmp` video window.
- Playlist load/save against real files (relative paths, a YouTube link, a missing file, a
  stream URL).

### Known gaps

- WMP: stock images (`RT_IMAGE`), keyboard events on single elements, drops on extra view windows.
- VLC: a real tree (our playlist is flat), playback-speed sliders.
- K-Jöfol: dock mode doesn't follow other applications' windows (Noatun's does).
- Winamp classic: the playlist's window-shade mode, EQ presets, saving the window state.

## 2026-11-20

### Done

- **Render harness fixed.** `npm run harness` broke when the importers started embedding their
  runtimes (`?bundle` imports). The esbuild plugin now lives in `scripts/bundleText.mjs` and
  is shared by `scripts/build.mjs` and the new `scripts/build-harness.mjs`.
- **WMP compatibility: 124 → 132 of 174 test skins run without script errors; all load.**
  - The script named like the `.wms` (`Kids.wms` → `Kids.js`) runs in views with no `scriptFile`.
  - WMP's string table `res://wmploc.dll/RT_STRING/#n` (`wmpStrings.ts`, read from WMP 12's
    `wmploc.DLL.mui`) in attributes, script assignments and `theme.loadString`.
  - Bare `network` / `controls` / `settings` / … inside handlers, `event.screenWidth` /
    `screenHeight`, `playlistCollection.newPlaylist` and friends, `PLAYLIST.playlist`.
  - The ~40 skins that still log errors call functions or element ids they never define.
    Real WMP hides those errors too. `RT_TEXT #132/#169` are not shipped by Windows 10's WMP 12.
- **VLC skins2 `.vlt` importer + runtime** (`vlt.ts`, `vlc.ts`, `vlcCore.ts`, `shared/tar.ts`).
  Verified against VLC's `default.vlt` and the 16 most-downloaded themes on videolan.org
  (all import and render, no errors), plus the synthetic `npm run test-vlt` sample.
- **`tests/harness/skinpage.mjs`**: imports a VLC / K-Jöfol / Winamp classic skin with the real
  importer and drives it in headless Chrome against a stub SDK, with real mouse input.
- Dropping a `.vlt` on the window now loads it as a skin (the drop handler didn't know the extension).
- **YouTube Music** (roadmap item 9), end to end. Details below.

### Known gaps

- VLC: maximize, playback speed, repeat-one, saving / loading playlists, bitmap fonts,
  a real tree view; windows the theme places left of / above the main one are stacked below.
- WMP: stock images (`RT_IMAGE`), keyboard events on single elements, drops on extra view windows.
- Winamp classic: double size, oscilloscope, cursors, `gen.bmp`, resizable playlist.

### Next

1. **Winamp 3/5 `.wal`** with a MAKI bytecode interpreter.
2. YouTube Music inside skins (SDK `search` / `browse`), liking and playlist editing.

## YouTube Music: status (2026-11-20)

**Built**

- `src/main/ytmusic/innertube.ts`: InnerTube client (search with filters, suggestions, browse, home,
  library pages, continuations, queues / radio, full playlists, account). SAPISIDHASH when signed in.
- `src/main/ytmusic/parse.ts`: responses → `shared/ytmusic.ts` (rows, cards, top-result card,
  queue entries, headers, continuation tokens tagged with how they're requested).
- Sign-in window, YouTube Music window (`src/ytmusic/`), hidden player page + preload, `PlayerCore`
  remote engine (`ytm:` URLs), cover art, EQ / balance / volume / visualizer through the page,
  growing radios, "Play next" (`PlayerCore.insert`), Skip ad (YouTube's own button).

**Verified**

- `npm run ytm-smoke` against the live API (signed out): all checks pass.
- `npm test`: parser and client tests on synthetic responses.
- `tests/harness/ytm-e2e.mjs` in the built app, signed out: radio enqueue, playback, duration,
  cover art, visualizer frames, pause, seek, volume reaching the page, next track, moving on at the
  end of a track (all 11 checks pass). Ads before and after
  tracks are real: they run from 15 s to over 4 minutes, which makes the run slow.

**Found on the way**

- YouTube Music often swaps in ads or its own next video at the end of a track without the
  `<video>` firing `ended`. The preload ends the track itself in its last 0.4 s (and, as a fallback,
  when an ad starts within 2 s of the end). Verified: the e2e run now moves on to the next track.
- The SDK fired `track` only on URL changes; late cover art (YouTube Music's) now fires it too.

**Not verified**

- Signed in (needs a Google account): library pages, account name / avatar, the sign-in window
  closing itself. The code follows ytmusicapi's requests; the parser is shape-agnostic.

**Known gaps**

(Liking, music videos and ad skipping came on 2026-11-23; Navidrome too, in its own section.)

- Browsing happens only in the YouTube Music window, not inside the skins (SDK `search` / `browse`,
  Winamp `gen.bmp` / `pledit.txt` colours, a WMP palette).
- No Ctrl+K quick search across local files and YouTube Music.
- Playlist editing, lyrics, gapless playback.

**Todo, later**

- (YouTube Music video in WMP / VLC / K-Jöfol and fullscreen, and A/V sync: done 2026-11-23.)
