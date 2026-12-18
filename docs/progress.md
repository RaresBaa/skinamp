# Status

What's still open: features not yet checked the way that matters, known limitations, and what was
decided against. Open issues with specific skins are in
[tests/sweep/FINDINGS.md](../tests/sweep/FINDINGS.md), under "Open".

## Not verified yet

**Real input / by hand**

- K-Jöfol tarballs, Winamp2000SP4, fullscreen and VLC `$F` in the running app (only checked by
  the sweep and over CDP; `xclick.sh` only knows WMP controls). Fullscreen on a real desktop
  (window manager, GPU).
- F11 and right-click → Fullscreen video pressed by hand.
- The Settings menu's checkboxes with real clicks.
- Shortcuts: the stop / next / previous media keys, Ctrl+← / → with real tracks, Ctrl+T, the
  YouTube Music window's Ctrl+1…7, the F1 text.
- A VLC theme that really has a `speed.slider`.
- MilkDrop: the song-title animation; WMP preset buttons in a real skin (OrbitTest has none);
  frame rate and GPU load at large window sizes.

**Platforms**

- Linux on a real desktop: only KDE Plasma on Wayland (through XWayland), run from source. The
  packages and other setups were checked in containers only (Ubuntu 24.04, Xvfb and a headless
  Weston): the AppImage and tar.gz from a clean `npm ci && npm run dist`, the AppImage through
  FUSE, the relaunch onto X11 from a Wayland session, input shapes and window moves at scale 2,
  and a pure Wayland session without XWayland (the app runs on Wayland itself and the compositor
  places its windows). Still open: the packages on a real desktop, a real HiDPI display, other
  desktops and distributions, dragging skins on pure Wayland.
- The release workflow built and published v0.1.0, but the packages it made haven't been run
  anywhere yet. The Windows builds are unsigned, so SmartScreen warns on them.
- macOS: nothing run there, and the release workflow builds no macOS package.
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
