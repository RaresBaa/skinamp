# WMP skin compatibility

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
