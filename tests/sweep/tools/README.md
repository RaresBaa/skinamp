# Sweep debugging tools

Small scripts for digging into one skin after the sweep flags it. Each launches the real app
(`npm run build` first) with a scratch profile, attaches over CDP, does its thing and kills the
app (`taskkill` on Windows, a plain kill elsewhere).
They strip `ELECTRON_RUN_AS_NODE` from the environment.

A short track to play: `samples/test-audio.wma` (about 6 s, so it ends quickly; good enough for
pause / play checks).

- **probe.mjs** `<skin> <track> <exprFile> [waitMs]`: evaluates the JavaScript in `exprFile` in
  every page and frame and prints the results. Set `SKINAMP_LOG=1` in the environment to get the
  debug hooks (`skinampPlayer`, `skinampMenu`, `skinampSkin.debugControls()`, `__skinampDebug`).
  Useful expressions: `document.elementsFromPoint(x, y)` with each node's class / zIndex /
  canvas alpha at the point (what's really on top of a control).
- **press.mjs** `<skin> <track> <x> <y>`: presses the main window at (x, y) (skin-frame
  coordinates; for .wal skins that's `__skinampDebug.controls()` output) with real CDP mouse
  events and logs every player state change, mouse events reaching the frame, and calls to
  `skinamp.player.play/pause/…` with stacks. `PREPAUSE=1` pauses first (to test play).
  `JSCLICK=PAUSE` also dispatches a plain JS click on the element with that `data-action`
  (tells "the button is broken" from "the press doesn't reach it").
- **trace.mjs** `<skin> <track>`: .wal only. Lists the play/pause buttons' visibility and alpha,
  wraps their show/hide/alpha/target methods to log calls, toggles play/pause twice from the
  menu. For a full MAKI call trace, temporarily add a `console.log` in `host.call`
  (`src/skin-runtimes/winampModern.ts`).
- **xclick.sh** `<skin>...` (Linux, in `xvfb-run`): presses each WMP skin's pause and play with
  real X input (xdotool / XTEST) instead of CDP events, and logs the states and where the page
  saw each press. Usage and its two Xvfb pitfalls (scale factor, window position) are in its
  header. `cdp-eval.mjs <port> <expr>` evaluates in the player's page.
- **dis.ts** `<file.maki> <from> <to>`: disassembles compiled MAKI between two code indexes and
  lists the event bindings starting there. Bundle and run:
  `npx esbuild tests/sweep/tools/dis.ts --bundle --platform=node --format=esm --outfile=dis.mjs && node dis.mjs scripts/x.maki 0 99999`
  (extract the .wal first). `mov` shows a bogus operand (it takes two stack values).
