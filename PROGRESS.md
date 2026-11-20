# Progress log

What was built when, what was verified, and what is known to be missing. The README's
Roadmap is the plan; this file is the record.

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

- Liking songs, playlist editing, lyrics; YouTube Music pages inside skins; gapless playback.
