# Progress

What's still open: things built but not checked in the way that matters, known limitations, and
what was decided against. What was built and verified when is in the git log (the dated session
notes this file used to hold are in its history, up to commit 02ee9ee).

## Where it stopped (2026-12-09)

The full skin sweep's findings are fixed and checked with real X input in Xvfb
(`tests/sweep/tools/xclick.sh`). Next: hands-on review with the user, one skin at a time, for what
the sweep can't judge. Open per-skin items: [tests/sweep/FINDINGS.md](../tests/sweep/FINDINGS.md), "Open".

## Not verified yet

**Real input / by hand**

- The 2026-12-07 fixes in the running app: K-Jöfol tarballs, Winamp2000SP4, fullscreen and VLC
  `$F` (only sweep / CDP checks; `xclick.sh` only knows WMP controls). Fullscreen on a real
  desktop (window manager, GPU).
- F11 and right-click → Fullscreen video pressed by hand.
- The Settings menu's checkboxes with real clicks.
- Shortcuts: the stop / next / previous media keys, Ctrl+← / → with real tracks, Ctrl+T, the
  YouTube Music window's Ctrl+1…7, the F1 text.
- A VLC theme that really has a `speed.slider`.
- MilkDrop: the song-title animation; WMP preset buttons in a real skin (OrbitTest has none);
  frame rate and GPU load at large window sizes.

**Platforms**

- Linux shape / move code on a HiDPI (scaled) display and on a plain X11 session; a pure Wayland
  session without XWayland (no relaunch then: every window at 0,0).
- The AppImage relaunch onto X11, and the Linux packages in general (only built by the release
  workflow, which hasn't run: no tag pushed yet).
- macOS: nothing run there.
- Mixed DPI (Winamp classic's separate windows).
- Hardware encoding: VAAPI (Linux), VideoToolbox (macOS), a GPU where NVENC or AMF works.
- Bluetooth audio: its output latency would put a YouTube Music video's picture ahead of the
  sound, which a DelayNode can't fix.

**YouTube Music, signed in** (it would change a real account; the requests follow ytmusicapi)

- Library pages, account name / avatar, the sign-in window closing itself.
- Liking: the hearts' initial state, the request, the menu tick.
- Playlist editing (add / new / rename / delete / move / remove) and the add-to-playlist list.
- Signed out: an ad landing in the gapless standby page; the cookie-notice fallback click (the
  `SOCS` cookie alone was always enough).

**Navidrome** (checked against demo.navidrome.org and a fake Subsonic server)

- A real server's podcasts (and whether its version has them), podcast cover art, radio
  stations, lyrics embedded in files or `.lrc` sidecars.
- The scrobble itself; saving a playlist through the file dialog; the player menu's Rating
  submenu and Lyrics item by hand.
- Servers other than Navidrome (Gonic, Airsonic…), and LDAP / reverse-proxy logins that refuse
  token authentication.

**Winamp modern** — TrueType text sizes against real Winamp.

## Known limitations

- WMP's stock images (`res://wmploc.dll/RT_BITMAP/#n`, `RT_IMAGE`) and `res://-/RT_TEXT/#169`
  draw nothing: WMP 12 doesn't ship them either.
- `.wal` ClassicPro skins need the ClassicPro plugin's engine, which isn't in the skin.
- `.wal` `Layout.setDesktopAlpha(false)` is remembered but doesn't flatten the window.
- Winamp classic's shaded main window is 39 px tall on Windows (its minimum window height); the
  extra strip is transparent and click-through.
- YouTube Music uses an unofficial API, so it can break when YouTube changes it.
- No code signing for the Windows builds.

## Decided against

- AVS presets: MilkDrop replaces them.
- Full ASS styling and image subtitles (PGS / VobSub): not worth it for a music player.
- K-Jöfol dock mode following other programs' windows (as Noatun's does): it needs a native
  module per OS and can't work on Wayland. Dock mode is the compact layout.
