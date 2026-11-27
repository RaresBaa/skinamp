# Skin sweep findings

What the sweep (`tests/sweep/sweep.mjs`) turned up, skin by skin, and what became of it.
Results and screenshots are in `sweep-out/` (not committed; `state.json` there is what makes a
run resumable). Re-run a skin after a fix with `node tests/sweep/sweep.mjs --only <name> --redo`.

## How to run

```
npm run build
node tests/sweep/sweep.mjs --kinds wal,wmp,vlc,kjofol,wsz --by-kind --limit 40   # riskiest kinds first
node tests/sweep/report.mjs                # summary + flagged skins; writes sweep-out/index.html
```

On Linux (NixOS: inside `nix develop`), run it in a virtual display so no windows open on the
desktop; Xvfb has no GPU, so give Chromium software WebGL or MilkDrop falls back and flags every skin:

```
SWEEP_ELECTRON_ARGS='--use-angle=swiftshader --enable-unsafe-swiftshader' env -u WAYLAND_DISPLAY \
  xvfb-run -a -s '-screen 0 1920x1080x24' node tests/sweep/sweep.mjs --kinds wmp,vlc,kjofol,wsz,wal --by-kind
```

The harnesses start the app with `--ozone-platform=x11` on Linux (window positions need X11).

Options: `--kinds`, `--by-kind` (finish each folder in `--kinds` order; without it skins are
taken round-robin), `--only <regex>`, `--redo`, `--redo-failed`, `--no-milkdrop`,
`--no-controls`, `--out <dir>`. Ctrl+C stops after the current skin; the next run carries on.
About 11 s per skin. Windows open on the desktop; no real mouse or keys are used.

Each skin: launched with a scratch profile and a 60 s beat, windows captured at load
(`a-sheet.png`) and 1.5 s later (does anything move?), the right-click menu's MilkDrop item
toggled on (`md-sheet.png`) and off, then **the controls test**: each engine reports where its
play / pause / stop controls are (WMP: `skinampSkin.debugControls()`; native skins:
`window.__skinampDebug.controls()` in the skin frame, VLC adds canvas controls through
`__skinampControlsExtra`), the sweep presses pause (else stop) with a real CDP mouse event,
checks the player state, then presses play. It also asks the window whether a press there
reaches the skin or falls through to the desktop (`solid`).

**Looking right is not enough** (Back to the Future looked fine but no button took a click),
so the controls test matters as much as the sheets.

Flags are hints: `toast` is often just "loaded with N compatibility notes", `console-errors`
includes skin-runtime warnings, `static` is normal for skins without a time display or vis.
The ones that mean something: `control-dead`, `control-click-through`, `no-controls-found`,
`blank-window`, `load-failed`, `run-error`.

## Status

| Batch | Skins | Date | Notes |
|---|---|---|---|
| Trial | first 10 (2 per kind) | 2026-11-26 | |
| 2 | all 27 .wal + first 15 .wmp (alphabetical, through `Batman Begins`) | 2026-11-26 | controls test added after this batch |
| 3 | all 27 .wal again (`--redo`), with the controls test | 2026-11-27 | 4 dead controls, all fixed; a later full .wal re-run had none |
| 4 | next 40 (`--kinds wmp,vlc,kjofol,wsz --by-kind --limit 40`): all .wmp, `Blinx` … `Half-Life_2` | 2026-11-27 | 13 dead controls |
| 5 | first 55 .wmp again (`--redo --kinds wmp --by-kind --limit 55`) after the re-aiming fix | 2026-11-27 | 3 dead controls left (see Open) |
| 6 | first run on Linux (Xvfb): the open .wmp items, then all kinds (`--kinds wmp,vlc,kjofol,wsz,wal --by-kind`) | 2026-11-27 | Classic, Gorillaz fixed; digitaldj is the skin's design |

`sweep-out/` isn't committed: on another machine the sweep starts from scratch (`state.json`
is what makes it resumable). Debugging tools for one skin: `tests/sweep/tools/README.md`.

## Where it stopped (2026-11-27), and next steps

1. **wmp/Classic** (in progress): for audio its `StartPlaying()` sets `view.height = 359 - 183`
   (176). `videoview` has `verticalAlignment="stretch"` and `cpane` (all the controls) has
   `verticalAlignment="bottom"`, so in WMP `cpane` moves up with the bottom edge. Here it stays at
   y = 208, outside the 176-px window: only the nav bar shows and play/pause/stop are clipped
   away (sweep: `control-dead`, `control-click-through`). Look at how a script setting
   `view.height` reaches `sizeChanged()` → `parentResized()` (`src/renderer/skins/wmp/elements.ts`,
   ~line 165–210): maybe `ctx.initializing` is still true, or the view's own size change doesn't
   go through `sizeChanged`, or `cpane`'s `top="jscript:…"` binding is re-evaluated afterwards
   and undoes the move. `cpane`: `top="jscript:videoview.top+videoview.height"
   height="jscript:view.height - top"`.
2. **wmp/Gorillaz** — window captured fully transparent (`blank-window`, 781×467). Script error
   `Cannot set properties of undefined (setting 'tabStop')` in `timerHandler()` → `leftEarControls()`
   (`openleft.tabStop`…; some ids it uses don't exist in our tree, or exist only after a
   subview loads). View has `clippingColor="#33CC66"`, tiled `background.gif`, `head` subview
   zIndex 200. Not looked at further; probe what's painted.
3. **wmp/digitaldj** — pause at (391, 436) doesn't pause (`control-dead` after the re-aiming
   fix too). Not looked at yet: run `tools/press.mjs` there and see what takes the press.
4. **wmp/gnome** — fix written and built, **not yet re-swept**: `--redo --only gnome`.
   Still expect a script warning (`bgPlay` etc. don't exist in its XML: skin bug).
5. **wmp/9SeriesDefault** — the sweep's "dead play" was the harness: `debugControls()` took the
   REWBUTTON for a play control (its onclick calls `controls.play()`). Fixed in
   `runtime.ts` `debugControls`, **not yet re-swept**.
6. Then continue: `node tests/sweep/sweep.mjs --kinds wmp,vlc,kjofol,wsz --by-kind --limit 40`
   (the rest of .wmp, then vlc, kjofol, wsz). After that, commit and update this file.
7. Worth a look in the gallery (`node tests/sweep/report.mjs`, open `sweep-out/index.html`):
   many wmp skins flagged `static` (nothing moved in 1.5 s); usually fine, but check a few.

## Fixed (uncommitted fixes are listed in the commit that adds this file)

- **All native-skin popup windows**: logged a CSP violation on open (a `<base>` the skin CSP
  blocks). Removed; the popup inherits the opener's base URL anyway.
- **WMP magenta** (Age_of_Mythology_MP7/MPXP, Back to the Future): `<buttongroup>` and button
  images with no `transparencyColor` on a #FF00FF background showed solid magenta. The SDK
  documents no default, but 33 test skins ship such images (Darkling up to 75 % magenta), so
  magenta is now keyed out by default for buttongroups and buttons.
- **WMP `passThrough="true"`** was ignored: Back to the Future's `introAnim` subview (zIndex 20,
  over the whole player) swallowed every click. Now `pointer-events: none` on that element (its
  children still take clicks). Verified: the pause button pauses.
- **WMP `network.bandWidth` / `bitRate`** were 0; now the track's bitrate in bits/s.
  (activate.wmz then shows "1 kbps": its own script keeps one character when the number has
  no decimal point, so WMP showed the same.)
- **.wal `dynamic="1"` containers** (component-frame templates, `name=":componenttitle"`) were
  opened at startup as empty windows (Apill, ClipUp_101, EMP). Now they stay closed.
  *Not yet re-checked on the sheets.*
- **.wal `<Wasabi:TitleBox>`** was left empty (EMP's and BLAKK's Color Themes, Copperdeck):
  now a caption over its `content` group.
- **wmp stacked buttongroups** (Back to the Future): two identical `<buttongroup>`s at the same
  spot, each mapping half the buttons; the top one swallowed presses on the other's buttons (play
  after pause did nothing). A group with no button of its own under the pointer now hands the
  press and hover to a group below.
- **.wal `rectrgn="1"`** was ignored: WinampModern566's pause button (and many others) is a
  glyph with a transparent middle, so a press between the bars fell through to the background.
  Now the whole box takes clicks, and `<Wasabi:Button>` (Compact) always does.
- **.wal `System.onShowLayout` / `onHideLayout`** were never sent (only the container's own
  events). EMP keeps the current layout from `onShowLayout` and its play/pause/resume buttons
  (stacked, faded with `setTargetA`) did nothing without it; Copperdeck's play was dead after a
  pause too. Now sent whenever a layout comes on screen or goes.
- **ClassicPro skins** say they need Winamp's ClassicPro plugin instead of "no windows".
- **.wal titles**: a `:componenttitle` placeholder name no longer shows in window titles.
- **WMP mouse input goes to what's painted** (13 skins in batch 4: BlueCrush, bruteforce,
  Constantine, Crimson_Skies, deepbluesomething, Gold, Grinch, Half-Life_2…). A subview whose
  picture has a see-through hole (Gold's body over its button drawer at zIndex −1) took every
  press meant for the buttons showing through: the page sends input to the topmost box, WMP to
  the topmost painted pixel. Mouse events are now re-aimed in a capture listener on the view
  root at what the window hit test (`paintedAt()` in `runtime.ts`) finds, with a synthetic
  `mouseleave` for hover. Verified by re-sweeping the first 55 .wmp: 10 of 13 fixed, no new
  failures except 9SeriesDefault (harness, see above).
- **WMP `<view visible="false">`** (gnome) hid the whole window; VIEW ignores `visible` now
  (WMP must, gnome never shows itself). Re-swept on Linux: controls pass (its script warning
  about `bgPlay` is the skin's own).
- **WMP `jscript:` attributes run in the element's scope** (as handlers already did): a bare
  `top` / `left` / `width` / `value` is the element's own. Before, `top` was the page's
  `window.top` and `left` undefined, so the expression came out NaN → 0. wmp/Classic's `cpane`
  (`height="jscript:view.height - top"`) was 0 px high: no transport controls once a song started.
  10 skins use such expressions (static scan); before/after sweep of all 10: Classic's controls
  work, compact's visualizer has a width, 9SeriesDefault's status text, rad's time and Revert's
  seek slider show; nothing got worse. (The view resize in "Where it stopped" 1 was fine.)
- **WMP view with an empty clipping region** (Gorillaz): its tiled `background.gif` is all
  `clippingColor`, so the region was empty and hid every subview (the whole skin). A view whose
  region comes out empty now gets none (the background stays keyed). Tried first: no region
  for any view's `clippingColor` (pure colour keying); that broke aoe, claw, gadget and
  YIL!OMA2K, whose region trims their `backgroundColor` fill, so WMP does clip views to the
  region. The empty-region rule changes none of the other 21 skins with a view `clippingColor`
  (before/after sweep). Pause / play work; its `ejectclose` script error is the skin's own (no
  such id in its .wms).
- **Linux: harness tools** killed the app with `taskkill` only; they use a plain kill off Windows.

## Open

- **wal/Cpro_Winamp_Modern, Cyanian_2010, cPro__Windows_XP** — ClassicPro skins: they include
  `@COLORTHEMESPATH@/../../Plugins/classicPro/engine/load.xml`, the plugin's engine, which isn't
  in the skin. They now say so; making them work would mean writing that engine.
- **.wal windows that open on a fresh profile**: BLAKK (Configure, Color Themes), ClipUp
  (homepage), EMP (Color Themes) say `default_visible="1"` themselves, so Winamp shows them too.
  Single-container skins (CoversOnly) get the player's own playlist and music-browser windows;
  decide whether those should start closed.
- **wal warnings worth a look** (no visible effect yet): groups `wasabi.window`,
  `wasabi.panel`, `wasabi.window.embedded` (Winamp's default-skin frames) missing in 7 skins;
  `missing image $solid` in 7 skins; `<wasabi:togglebutton>`, `<wasabi:combobox>`,
  `<wasabi:editbox>`, `<gradient>`, `<addparams>` unsupported; `System.getwac()`,
  `Group.settext()`, `Button.getcurcfgval()` not supported.
- **wmp/Age_of_Mythology** — calls `checkPlayerMediaGlobal()`, which its own script never
  defines (skin bug).

## Looked at, not a bug

- **vlc/Airflow** — starts with its FILE tab open: the theme's first layout is `tab_file`, and
  VLC starts each window on its first layout.
- **wmp/activate** — 2 missing images are missing from the .wmz itself; the black panel with a
  logo is the design (the visualizer is in the EQ subview).
- **wmp/9SeriesDefault** — 859×468 window, mostly transparent and click-through: the view's size.
  Its REWBUTTON is disabled while paused, as it should be (see Where it stopped, 5).
- **wmp/digitaldj** — `control-dead` is the skin's first-run screen: `theme.loadPreference('ACC')`
  is `'--'` on a fresh profile (as in WMP), so it disables its transport buttons and shows the
  Media Library access-rights panel until one of its three links is clicked. (Side note, not
  changed: our runtime fires `value_onchange` while attributes are applied, before the view's
  `onload`, so its `onPlayLengthChange()` logs an error about `DJQuery` not existing yet. WMP
  probably doesn't fire change handlers for initial values; worth checking across skins.)
- **wmp/Darkling** — a Party Mode skin: it shows its own "designed for Party Mode and will not
  work in Windows Media Player" panel, as WMP does.
- **wmp Skins Factory skins** (AlienMorph, Alienware*, ALX*, Batman Begins) — a 32×39 empty
  main window: their first view is an invisible `controlView` that opens `mainView` as its own
  window. No longer flagged.

## Clean so far (looks right; controls tested where marked ✓)

wsz/60 ✓, wsz/AmigaPPC-dark, vlc/argenta, vlc/Airflow ✓, kjofol/ahum ✓, kjofol/Aluminotic1-0,
wal: every skin passes the controls test except the ClassicPro three (no windows) and CoversOnly
(no transport controls), as of batch 3's re-run. wal/Compact ✓, Copperdeck_II ✓, EMP ✓,
WinampModern566 ✓ after today's fixes.
wmp/activate ✓, wmp/Age_of_Mythology_MP7 ✓, wmp/amped2, wmp/anemone, wmp/anime, wmp/aoe,
wmp/Asimov_Radio, wmp/Batman Begins, wmp/Back to the Future Trilogy ✓; batch 5: all of the first
55 .wmp pass the controls test except Classic, digitaldj, 9SeriesDefault (harness), gnome,
Gorillaz, Darkling (Party Mode).
