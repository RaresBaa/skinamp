# Skinamp

A cross-platform media player built on Electron, made for
**skins**: non-rectangular windows, startup animations, and the ability to load
**Windows Media Player `.wmz` skins**, **Winamp 2 classic `.wsz` skins**, **Winamp 3 / 5 modern `.wal` skins**,
**K-Jöfol skins** and **VLC `.vlt` skins**.
It also plays **YouTube Music** and your own **Navidrome** (Subsonic) server: browse and
search each in its own window, and their songs play in whatever skin is loaded.

Skins use the player's own **`.skinamp` format** ([docs/skin-format.md](docs/skin-format.md)):

- **Native skins**, written in HTML/CSS/JS against a small SDK and run sandboxed.
  [`skins/aurora`](skins/aurora) is a working example; [`skins/turntable`](skins/turntable) is a
  bigger one, with its own docking windows for the equalizer, visualizer, video, playlist and
  YouTube Music.
- **Imported skins.** `.wmz`, `.wsz`, `.wal` (with a MAKI interpreter, so the skin's own scripts
  run), K-Jöfol and `.vlt` files are converted into `.skinamp` packages when loaded.

## Running

```sh
npm install
npx install-electron     # downloads the Electron binary (once)
npm start                # build + launch
```

With Nix (Linux): `nix run` builds and starts it, `nix build` leaves it in `./result`, and
`nix develop` gives a shell with Node, ffmpeg and nixpkgs' Electron for `npm install` / `npm start`.
Ready-made Windows and Linux builds are on the [releases page](https://github.com/RaresBaa/skinamp/releases).

Drop audio/video files or a skin file on the window, or right-click for the player menu.
F1 lists the keyboard shortcuts.

## Documentation

| | |
|---|---|
| [docs/usage.md](docs/usage.md) | Everything the player does: skins and the skin library, YouTube Music, Navidrome, settings, shortcuts, video, subtitles, formats |
| [docs/skin-format.md](docs/skin-format.md) | The `.skinamp` format and the skin SDK, and how each imported format maps onto it |
| [docs/wmp-compatibility.md](docs/wmp-compatibility.md) | What of WMP's skin model is supported, checked against 175 real skins |
| [docs/features.md](docs/features.md) | What each importer, runtime and service supports |
| [docs/development.md](docs/development.md) | Build and test commands, source layout, security model, releases |
| [docs/progress.md](docs/progress.md) | Status: what is still open or unverified, known limitations |
| [docs/test-skin-links.txt](docs/test-skin-links.txt) | Where to download each skin in `test-skins/` |
| [tests/sweep/FINDINGS.md](tests/sweep/FINDINGS.md) | The skin sweep: how to run it, and per-skin findings |

## License

Copyright (C) 2026 RaresBaa. Skinamp is free software, released under the GNU General Public
License version 3 only ([LICENSE](LICENSE)). Source: <https://github.com/RaresBaa/skinamp>.

The bundled ffmpeg binary ([ffmpeg-static](https://www.npmjs.com/package/ffmpeg-static))
is a separate program under its own license (GPL v3), run as a child process.
