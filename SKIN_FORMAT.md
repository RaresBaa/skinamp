# The `.skinamp` skin format

A `.skinamp` file is a **zip archive** with a `skin.json` manifest at its root. The
manifest names an **engine** that runs the rest of the package:

| Engine | What it is |
|---|---|
| `html` | A skin written for this player in HTML, CSS and JS, using the `skinamp` SDK |
| `wmp` | An imported Windows Media Player skin, stored pre-parsed |

Importers convert other formats into packages, either into an engine of their own (`wmp`)
or into an ordinary `html` skin (Winamp classic `.wsz`, K-Jöfol, VLC `.vlt`). Players reject `formatVersion`s newer
than they understand.

## `skin.json`

```json
{
  "format": "skinamp-skin",
  "formatVersion": 1,
  "name": "Aurora",
  "author": "You",
  "description": "Optional",
  "version": "1.0",
  "engine": "html",
  "entry": "html/index.html",
  "window": { "width": 400, "height": 160 },
  "preview": "preview.png"
}
```

| Field | Required | Meaning |
|---|---|---|
| `format` | yes | Always `"skinamp-skin"` |
| `formatVersion` | yes | `1` |
| `name` | yes | Display name |
| `engine` | yes | `"html"` or `"wmp"` |
| `entry` | yes | Engine entry point inside the package |
| `author`, `copyright`, `description`, `version` | no | Shown in the library |
| `preview` | no | An image inside the package, used for previews |
| `window` | html | Initial window size in CSS pixels. The skin can change it at runtime. |
| `assets`, `scripts` | wmp | Maps each original WMP file name to its path in the package |
| `source` | no | Where an imported skin came from: `{type, file, importer, importedAt}` |

## Making a native skin (`html` engine)

```
my-skin/
  skin.json
  preview.png          (optional)
  html/index.html      the entry
  html/style.css
  html/skin.js
  html/…images, fonts
```

Pack it with `npm run pack-skin -- my-skin my-skin.skinamp`, then drop the file on the
player. [`skins/aurora`](skins/aurora) is a complete example.

### The window and its shape

The window is frameless and **transparent**. Whatever your page doesn't paint is see-through,
and clicks there go through to the desktop. Hit-testing follows elements, including their
`border-radius` and `clip-path`. Put `data-shape="alpha"` on an `<img>` or `<canvas>` to
hit-test by its pixel alpha instead.

- `data-drag` on an element: dragging it moves the window. Buttons, inputs and links inside
  it still work normally, and so do elements marked `data-no-drag`.
- `data-passthrough`: an element that is visible but never catches the mouse.
- The window is shown once your page's first frame is ready, so startup animations play
  from the start. To animate closing, run the animation and then call `skinamp.window.close()`.
- Right-clicking opens the player menu.

### More windows

`skinamp.window.open(name, {x, y, width, height}, title?)` opens another window for the skin,
such as an equalizer or playlist that the user can move on its own. Like the main window it is
frameless and transparent. It belongs to the main window: it minimizes with it and has no
taskbar button. It starts as a blank page on the skin's own origin, with the skin's stylesheets
copied in. The skin **moves its own elements into `win.document.body`** and keeps driving them
from its one script, so every window shares the skin's state. It returns the window, or `null`
where the player has none (then lay everything out in the main window).

- `name` is letters, digits, `-` and `_`. Opening a name that is already open returns that window
  and moves it.
- `data-drag`, `data-no-drag`, the player menu on right-click and `[data-video]` work there too.
  In another window the video is drawn into a canvas in the region, frame by frame, instead of
  being placed under it.
- Listeners on the main `document` don't see events in the other windows: add them to each
  window's document as well (`win.document.addEventListener(…)`). After a mousedown in a
  window, its mousemove / mouseup events go to that window's document.
- Read a window's position from what you last gave it. Its own `screenX` / `screenY` lag behind
  moves made by the player.
- The player closes the windows when the skin is unloaded. If the user closes one (Alt+F4), it
  fires `pagehide`.

```js
const eq = skinamp.window.open('eq', { x: window.screenX, y: window.screenY + 116, width: 275, height: 116 }, 'Equalizer');
if (eq) eq.document.body.append(eqPanel);
skinamp.window.setBounds('eq', x, y, 275, 116);   // move / resize it
skinamp.window.closeWindow('eq');

// Drag with your own placement (snapping, moving several windows together): `move` gets the
// dragged window's proposed top-left in screen coordinates; nothing moves unless you move it.
titleBar.addEventListener('mousedown', (e) => skinamp.window.startDrag(e, (x, y) => {
  skinamp.window.moveTo(x, y);                     // the main window…
  skinamp.window.setBounds('eq', x, y + 116, 275, 116); // …and one docked under it
}));
```

The Winamp classic runtime (`src/skin-runtimes/winampClassic.ts`) uses all of this. It docks and
snaps windows the way Winamp does.

### Video

Mark an element with `data-video` and the player shows the current video under it. Frames
are never copied: the player's own `<video>` is placed at that element's rectangle, *below* your
page, and follows it as it moves, resizes or animates. It also takes the element's
`border-radius`.

- Keep the region **transparent**. The picture shows through it. Anything you paint on top,
  such as buttons or a title bar, stays visible and clickable.
- The region counts as solid for click-through, like any other element.
- Only the first visible `[data-video]` element is used. Hide it (`display: none`) when there is no
  video. The `videostart` / `videoend` events tell you when.
- Fullscreen uses the player's own overlay, which has a seek bar, Esc to exit and auto-hiding controls.
- Subtitles are drawn by the player inside the region, so you get them for free. `state.subtitleTracks`
  and `state.audioTracks` list what the file has (`{label, lang}`), and the `tracks` event fires when
  the lists or the selection change.

```js
skinamp.on('videostart', (s) => { /* s.video = {width, height} */ });
skinamp.on('videosize', (s) => { /* size or fit changed; s.video is null for audio */ });
skinamp.on('videoend', (s) => {});
skinamp.on('fullscreen', (s) => { /* s.fullscreen */ });

skinamp.video.setFullscreen(true); skinamp.video.toggleFullscreen();
skinamp.video.setFit('contain' /* letterbox */ | 'cover' /* crop */ | 'fill' /* stretch */);

skinamp.on('tracks', (s) => { /* s.audioTracks, s.audioTrack, s.subtitleTracks, s.subtitleTrack (-1 = off) */ });
skinamp.video.setAudioTrack(1);
skinamp.video.setSubtitleTrack(-1);
```

Aurora shows a video screen under its capsule. See `skins/aurora`.

### YouTube Music inside the skin

Mark an element with `data-library` and the player fills it with a YouTube Music panel: a search
box, Home / library / Lyrics tabs, and album, artist and playlist pages, all text. Double-click or
Enter plays, Shift+Enter adds to the playlist, right-click has Play next, Start radio and the
artist / album, Backspace goes back. The panel takes its look from the element's CSS variables,
or, without them, from the element's own `color`, `background-color` and font:

```css
.library {
  --library-bg: #3a2712;          /* background */
  --library-fg: #f3d9a4;          /* text */
  --library-muted: #b0946a;       /* subtitles, section titles */
  --library-select-bg: #c98b2b;   /* selected row, hovered buttons */
  --library-select-fg: #2b1d0e;
  --library-line: #6b4a1e;        /* borders */
  --library-font: 12px Georgia, serif;
}
```

Ctrl+B (right-click → YouTube Music → **Browse in the skin**) puts the cursor in the region's
search box. A skin without a `data-library` region still gets the panel on Ctrl+B: in a window
of the skin's own (`skinamp.window.open`), in colours taken from the skin's images. For anything
else, use the calls below; everything goes through the player, which checks every argument.

```js
skinamp.library.available;                    // YouTube Music is turned on in the player
const page = await skinamp.library.call('search', 'daft punk', 'songs'); // 'all' | 'songs' | 'videos' | 'albums' | 'artists' | 'playlists'
await skinamp.library.call('home');           // also 'browse' (browseId, params), 'library' ('liked' | 'playlists' | 'albums' | 'artists'),
                                               // 'more' (continuation token), 'lyrics' (videoId), 'account'
await skinamp.library.call('enqueue', { mode: 'play', items: page.sections[0].items, start: 0 }); // or { mode: 'next' | 'queue', playlistId } / { radio: videoId }
const panel = skinamp.library.mount(el, { bg: '#000', fg: '#0f0', selBg: '#00f', selFg: '#fff', font: '9px Arial' });
skinamp.library.onToggle(() => { /* Ctrl+B: show your own library window instead */ });
skinamp.library.openWindow(); skinamp.library.closeWindow();
```

Pages are `{title, subtitle, sections[{title, layout, items[{kind, title, subtitle, videoId?, browseId?, playlistId?, artists[], album?, duration}], continuation?}], play?, radio?}`.
The imported Winamp skins use `mount` and `onToggle` for their Media Library window.

### The SDK: `window.skinamp`

It's injected before your scripts run.

```js
skinamp.on('track', (s) => { /* s.track: {title, artist, album, duration, cover?} */ });
skinamp.on('playstate', (s) => { /* s.playState: 'stopped'|'paused'|'playing'|'buffering'|'ended' */ });
skinamp.on('time', (s) => { /* s.position, s.duration (seconds) */ });
skinamp.on('volume', (s) => { /* s.volume 0…1, s.muted, s.balance −1…1 */ });
// also: 'state' (any change), 'playlist', 'mode' (shuffle/repeat), 'eq'
const off = skinamp.on('state', cb); off(); // unsubscribe

skinamp.state; // latest snapshot, or null before the first update

skinamp.player.play() / pause() / toggle() / stop() / next() / previous();
skinamp.player.seek(seconds);
skinamp.player.setVolume(0.8); skinamp.player.setMuted(true);
skinamp.player.setShuffle(true); skinamp.player.setRepeat(true);
skinamp.player.setRepeatOne(true);     // replay the current track (state.repeatOne)
skinamp.player.setRate(1.5);           // playback speed 0.25…4, pitch kept (state.rate)
skinamp.player.playIndex(2); skinamp.player.openFiles();
skinamp.player.setEqGain(band /* 0–9: 31 Hz…16 kHz */, db /* −14…14 */);
skinamp.player.setEqEnabled(true);
skinamp.player.setEqPreamp(db /* −14…14, applied before the bands */);
skinamp.player.setBalance(-0.5 /* −1 left … 1 right */);

skinamp.playlist.remove([0, 3]);       // indices into state.playlist
skinamp.playlist.reorder([2, 0, 1]);   // order[k] = current index of the entry moving to k
skinamp.playlist.clear();
skinamp.playlist.addFolder();          // folder picker; adds its media files, sub-folders too
skinamp.playlist.addUrl('https://music.youtube.com/watch?v=…');  // YouTube links only
skinamp.playlist.load();               // .m3u / .m3u8 / .pls / .xspf, replaces the playlist
skinamp.playlist.save();               // save dialog, .m3u8 or .pls

skinamp.video.setFullscreen(true); skinamp.video.setFit('cover'); // see "Video" above
skinamp.video.setAudioTrack(i); skinamp.video.setSubtitleTrack(i);

skinamp.window.setSize(w, h); skinamp.window.close(); skinamp.window.minimize();
skinamp.window.moveTo(x, y);           // screen coordinates (window.screenX / screenY = where it is now)
skinamp.window.moveBy(dx, dy);         // e.g. grow up or left while the content stays put
skinamp.window.menu(); skinamp.window.startDrag(mouseDownEvent /*, (x, y) => place it yourself */);
skinamp.window.open(name, { x, y, width, height }, title); skinamp.window.setBounds(name, x, y, w, h);
skinamp.window.closeWindow(name);      // see "More windows" above

skinamp.spectrum(32, (bands) => { /* 32 values 0…1, bass first, every frame */ });
skinamp.waveform(76, (samples) => { /* 76 values −1…1, an oscilloscope trace, every frame */ });
skinamp.formatTime(125); // "2:05"

// Strings kept between runs for this skin (settings, presets, layout), at most 256 KB.
// The skin's own localStorage doesn't last: its origin changes every time it loads.
skinamp.on('state', () => { const layout = skinamp.storage.get('layout'); /* string or null */ });
skinamp.storage.set('layout', JSON.stringify({ eq: true })); skinamp.storage.remove('layout');
skinamp.storage.keys();
```

The full snapshot looks like this:
`{playState, position, duration, volume, muted, balance, shuffle, repeat, repeatOne, rate, track{url, title, artist, album, fileName?, duration, cover?, bitrate? (kbps), sampleRate? (Hz), channels?}, playlist[{url, title, artist, album, duration}], index, eq{enabled, gains[10], preamp}, video{width, height}|null, videoFit, fullscreen, audioTracks[{label, lang}], audioTrack, subtitleTracks[{label, lang}], subtitleTrack}`.

### Sandbox

A native skin runs in its own origin (`skin://<random id>`), in a sandboxed frame, under this
Content Security Policy:

- Scripts, styles, images, fonts and media must come from inside the package.
- `data:` and `blob:` URLs are allowed for images and media.
- No network access, no frames, no forms, no plugins.

It can't reach the player app or the file system. Everything goes through the SDK, and the
player only accepts the listed commands with the documented argument types.

## Imported WMP skins (`wmp` engine)

Loading a `.wmz` converts it automatically. You can also convert many at once with
right-click → **Skins → Import WMP skins into library…**. The library lives in the app's
user-data folder, under `skins/`.

| In the `.wmz` | In the `.skinamp` |
|---|---|
| `*.wms` (often UTF-16, loose XML) | `wmp/theme.json`: the parsed element tree |
| Script files | `wmp/scripts/*.js` in UTF-8 |
| BMP / GIF art | Lossless PNG. Exact colours are kept, because colour keys and mapping images depend on them. |
| PNG, JPEG, sounds… | Copied unchanged |
| — | `preview.png`, drawn statically from the layout |

`assets` and `scripts` in the manifest map the original names (lower-cased, `/`-separated)
to package paths, so skin scripts that build image names at runtime keep working.
Preferences and window positions are keyed by the original file name, so they survive the
import. Importing never runs skin code.

## Imported Winamp classic skins (`html` engine)

A `.wsz` needs no engine of its own: the importer writes a normal native skin.

| In the `.wsz` | In the `.skinamp` |
|---|---|
| `main.bmp`, `cbuttons.bmp`, `titlebar.bmp`, `eqmain.bmp`, `pledit.bmp`… | `html/img/*.png`, lossless |
| `viscolor.txt`, `pledit.txt`, `region.txt` | `html/config.js` (`window.WSZ`: colours, playlist font, window-shape polygons) |
| — | `html/classic.js`: the classic runtime (`src/skin-runtimes/winampClassic.ts`), which draws the main window, equalizer, playlist, video window and Media Library (YouTube Music, framed with `gen.bmp`, in the `pledit.txt` colours) from the sprites through the SDK |
| — | `html/index.html`, `html/style.css`, and `preview.png` composed from the main window's sprites |
| The first other `.txt` (usually the readme) | `readme.txt` |

File names are matched case-insensitively and may sit in a sub-folder. Only `main.bmp` is
required: missing sprites are left blank, and without `eqmain.bmp` / `pledit.bmp` the EQ or
playlist is not shown. Classic skins contain no code, so importing runs nothing from the skin.

## Imported K-Jöfol skins (`html` engine)

A K-Jöfol skin (`.kjofol`, or a `.zip`) is a set of bitmaps plus an `.rc` text file of
`Key arg arg…` lines: case-insensitive, `#` comment lines, a repeated key replaces the earlier
one. The importer reads the `.rc` with a `BackgroundImage` (dock and window-shade modes live in
`.dck` / `.wsh` files) and writes a normal native skin. Behaviour follows K-Jöfol as
re-implemented by Noatun's K-Jöfol loader.

| In the skin | In the `.skinamp` |
|---|---|
| `BackgroundImage` | `html/img/*-background.png`; pure magenta becomes transparent, which shapes the window. Also `preview.png` |
| `XxxButton x1 y1 x2 y2 Tooltip BMPn` | a button; its pressed look is cropped from `BackgroundImagePressedN` (`DARKEN`: a brightened background) |
| `SeekRegion` + `SeekImage` | seek bar. `SeekImage` is a *value map*: each grey pixel's level (0–255) is the position it stands for. Pixels below the play position show `BackgroundImagePressed1`; clicking a grey pixel seeks there |
| `VolumeControlButton` + `VolumeControlImage`, `…ImageXSize`, `…ImageNb`, `…ImagePosition` | volume knob: a strip of frames drawn at the control's corner; `…ImagePosition` is the value map for clicks and drags. `VolumeControlType BAR`: the image slides along the control instead |
| `EqualizerWindow x1 y1 x2 y2 tip bands spacing` + `EqualizerBmp width frames file` | equalizer sliders, one frame per gain step, mapped onto the player's 10 bands |
| `FontImage`, `TimeFontImage`, `VolumeFontImage` (+ `…Size`, `…Spacing`, `…Transparent`) | bitmap fonts: text rows `abcdefghijklmnopqrstuvwxyz"@`, `0123456789;_:()-'!_+\/[]*&%.=$#`, `åöä?*,`; time `0123456789: `; volume `0123456789% `. Transparent fonts lose their bottom-right pixel's colour |
| `FilenameWindow`, `MP3TimeWindow`, `VolumeText` | title and length (scrolling when long), elapsed time (click: remaining), volume % |
| `AnalyzerWindow` + `AnalyzerColor` | spectrum analyzer |
| `About` lines | the manifest description (and author, if it says "by …"); the About button shows it |
| — | `html/config.js` (`window.KJ`), `html/kjofol.js` (`src/skin-runtimes/kjofol.ts`), `html/index.html`, `html/style.css` |

Buttons: play, pause, stop, next/previous song, forward/rewind (5 s), open file, repeat,
shuffle, equalizer on/off/reset, preferences (the player menu), minimize, close and about.
Pause, repeat and the EQ on/off buttons stay lit while on. Other buttons (playlist, dock mode,
equalizer window…) are kept and say "not supported yet" when clicked; the import notes list
them, along with the dock / window-shade modes, pitch and the kbps / kHz displays.

## Imported VLC skins (`html` engine)

A VLC skins2 theme (`.vlt`) is a tar.gz (sometimes a plain tar or a zip) holding `theme.xml`,
written against VLC's `skin.dtd`, and the images and fonts it names. The importer writes a
normal native skin; the shared runtime rebuilds the windows from the theme at load.

| In the theme | In the `.skinamp` |
|---|---|
| `<Bitmap>` / `<SubBitmap>` | `html/img/*.png`, one per bitmap and per sub-bitmap, with `alphacolor` made transparent. `nbframes` / `fps` / `loop` animate frames stacked vertically |
| `<Font>` (TrueType / OpenType) | `html/fonts/*`, loaded with `@font-face`. `<BitmapFont>` falls back to the default font |
| `<Include file>` | spliced in place before anything else |
| `<Window>` / `<Layout>` trees, `<PopupMenu>` | `html/config.js` (`window.VLT`): the element tree with lower-cased attribute names |
| `<ThemeInfo>` | the manifest's name, author and description |
| — | `html/vlc.js` (`src/skin-runtimes/vlc.ts`), `html/index.html`, `html/style.css`, and `preview.png` drawn from the first window's layout |

At run time:

- **Placement** follows VLC's builder: each control's `lefttop` / `rightbottom` corners are
  anchored to corners of its parent (the layout or a `<Panel>`), so resizing a layout (an `<Image>`
  with `action="resizeS|resizeE|resizeSE"`, within the layout's min/max size) moves and stretches
  controls as VLC does. `xkeepratio` / `ykeepratio` keep the share of free space on each side.
- **Windows** share the skin's one host window. The first visible one is the anchor; the others
  go where the theme places them relative to it when that is right of or below it without
  overlapping, otherwise below. `win.show()`, `win.hide()` and `win.setLayout(id)` recompose.
  The `fullscreenController` window is skipped: fullscreen uses the player's own controls.
- **Variables** in `visible` / `state` expressions (`not`, `and`, `or`, parentheses):
  `vlc.isPlaying`, `isStopped`, `isPaused`, `isSeekable`, `isMute`, `isFullscreen`, `hasVout`,
  `hasAudio`, `isOnTop`, `playlist.isRandom`, `playlist.isLoop`, `equalizer.isEnabled`,
  `<window>.isVisible`, `<layout>.isActive`. Others (`isRepeat`, `isMaximized`, `dvd.isActive`…) are false.
- **Slider values**: `time`, `volume`, `equalizer.preamp` and `equalizer.band(0…9)` (mapped onto
  the player's ±14 dB), and `playlist.slider` / `playtree.slider` for list scrolling.
- **Text** variables: `$N` (name), `$F` (path), `$T` / `$t` (time), `$D` / `$d` (duration),
  `$L` / `$l` (time left), `$V` (volume %), `$H` (tooltip of the control under the mouse), `$R` (rate).
- **Actions** (`;`-separated): `vlc.play/pause/stop/mute/volumeUp/volumeDown/fullscreen/minimize/quit`,
  `playlist.add/del/next/previous/sort/setRandom/setLoop`, `equalizer.enable/disable`,
  `dialogs.file` (open files), `dialogs.popup` and the other dialogs (the player menu),
  `<menu>.popup()`, `<window>.show/hide/setLayout`. Unsupported ones are logged once.
