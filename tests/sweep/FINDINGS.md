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

**Next:** re-run batch 2 with `--redo --kinds wal` (the fixes below changed .wal startup windows
and added the controls test; only Apill, EMP and 1933_Philco were re-run), look at the sheets
again, then continue with `--kinds wmp,vlc,kjofol,wsz --by-kind --limit 40`.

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
  now a caption over its `content` group. *Not yet re-checked on the sheets.*

## Open

- **wmp/Back to the Future Trilogy** — after pausing, pressing play does nothing. The pause
  button hides (`visible="wmpenabled:player.controls.pause"`) and the click lands on the
  `m_buttons` buttongroup's play element at (262, 95), but the state stays paused. Check
  `playelement` in a buttongroup while paused (enabled state? region?).
- **wal/EMP** — pressing the pause button (88, 195 in the main window) doesn't pause, and play
  is at the same point. Probably a play/pause toggle or overlapping buttons; check which
  element takes the press there.
- **wal/Cpro_Winamp_Modern, Cyanian_2010, cPro__Windows_XP** — "This skin has no windows":
  they're ClassicPro skins and include `@COLORTHEMESPATH@/../../Plugins/classicPro/engine/load.xml`,
  the ClassicPro plugin's engine, which isn't in the skin. Can't work without it; at least say
  so instead of "no windows".
- **.wal windows that open on a fresh profile**: BLAKK (Configure, Color Themes), ClipUp
  (homepage), EMP (Color Themes) say `default_visible="1"` themselves, so Winamp shows them too.
  Single-container skins (CoversOnly) get the player's own playlist and music-browser windows;
  decide whether those should start closed.
- **wal titles**: hidden component windows keep the raw `:componenttitle` name.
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
- **wmp Skins Factory skins** (AlienMorph, Alienware*, ALX*, Batman Begins) — a 32×39 empty
  main window: their first view is an invisible `controlView` that opens `mainView` as its own
  window. No longer flagged.

## Clean so far (looks right; controls tested where marked ✓)

wsz/60 ✓, wsz/AmigaPPC-dark, vlc/argenta, vlc/Airflow ✓, kjofol/ahum ✓, kjofol/Aluminotic1-0,
wal/1933_Philco ✓, wal/Apill ✓ (controls), wal/AudioRack, wal/Braun_CC_42, wal/Chronabie,
wal/Compact, wal/CornerAmp_Redux, wal/D-Reliction, wal/Default_winamp3_build499,
wmp/activate ✓, wmp/Age_of_Mythology_MP7 ✓, wmp/amped2, wmp/anemone, wmp/anime, wmp/aoe,
wmp/Asimov_Radio, wmp/Batman Begins.
