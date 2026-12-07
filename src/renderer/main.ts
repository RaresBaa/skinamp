import { addFolder, loadPlaylistFile, savePlaylistFile } from './core/playlistIo';
import type { ContextAction, ServiceSettings, SkinFile } from '../shared/api';
import { isSkinPackage, readSkinPackage } from '../shared/skinPackage';
import { PlayerCore } from './core/player';
import { installVideoFullscreen } from './core/videoFullscreen';
import { YtRemote } from './core/ytRemote';
import { currentServices } from './core/services';
import { ytmVideoId } from '../shared/ytmusic';
import { isNdStream, ndEpisodeId, ndSongId } from '../shared/navidrome';
import { installNdScrobbler } from './core/ndScrobble';
import type { Track } from '../shared/api';
import { getMainShell, initWindowShell, setInputDebug } from './shell/windowShell';
import { createDefaultSkin } from './skins/defaultSkin';
import { loadHtmlSkin } from './skins/html/htmlSkin';
import { importWmz } from './skins/import/wmz';
import { importKjofol, isKjofol } from './skins/import/kjofol';
import { isArchive, isZip } from '../shared/archive';
import { importWsz, isWsz } from './skins/import/wsz';
import { importWal, isWal } from './skins/import/wal';
import { importVlt, isVlt } from './skins/import/vlt';
import { withCurrentRuntime } from './skins/import/runtimes';
import { PlayerMilkdropWindow, PlayerVideoWindow } from './shell/playerWindows';
import type { SkinInstance } from './skins/skin';
import { loadWmpPackage, loadWmpSkin, type WmpSkinOptions } from './skins/wmp/runtime';

const stage = document.getElementById('stage')!;
const toastEl = document.getElementById('toast')!;
const player = new PlayerCore();
player.backend = window.api.media;
player.attachRemote(new YtRemote(window.api.ytm));
installNdScrobbler(player, window.api.nd);
installVideoFullscreen(player);
let skin: SkinInstance | null = null;
let skinKind: 'default' | 'wmp' | 'html' = 'default';
/** Right-click → Video window / MilkDrop for skins without such windows of their own. */
const videoWindow = new PlayerVideoWindow(player);
const milkdropWindow = new PlayerMilkdropWindow(player);
/** A new skin brings its own windows (or none): the stand-ins go. */
const closePlayerWindows = () => {
  videoWindow.close();
  milkdropWindow.close();
};
const dev = window.api.devOptions();

let toastTimer = 0;
function toast(msg: string, ms = 3500): void {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), ms);
}

/** Numbers skin loads: the last one picked wins, whichever finishes first. */
let skinLoads = 0;

function useDefaultSkin(): void {
  // A skin still loading doesn't replace this one when it's done.
  skinLoads++;
  skin?.destroy();
  closePlayerWindows();
  window.api.window.setSkipTaskbar(false);
  getMainShell().onMoved = undefined;
  skin = createDefaultSkin(stage, player);
  skinKind = 'default';
}

const wmpOptions: WmpSkinOptions = {
  onReturnToDefault: () => {
    void window.api.forgetSkin();
    useDefaultSkin();
  },
};

/**
 * Loads any supported skin file: a .skinamp package (html or wmp engine), a raw .wmz or a
 * Winamp classic .wsz. Raw skins are also converted into the library (unless `importIt` is
 * false), so next time the player starts from its own format.
 */
async function useSkin(file: SkinFile, importIt = true): Promise<boolean> {
  const load = ++skinLoads;
  try {
    let next: SkinInstance;
    let kind: typeof skinKind;
    let report: string[] = [];
    if (isSkinPackage(file.bytes)) {
      const pkg = readSkinPackage(file.bytes);
      if (pkg.manifest.engine === 'html') {
        next = await loadHtmlSkin(withCurrentRuntime(pkg) ?? file.bytes, pkg.manifest, player, stage);
        kind = 'html';
      } else {
        const w = await loadWmpPackage(pkg, player, stage, wmpOptions);
        report = w.report;
        next = w;
        kind = 'wmp';
      }
    } else if (isVlt(file.bytes) || isKjofol(file.bytes) || isWal(file.bytes) || isWsz(file.bytes)) {
      // .vlt, .kjofol, .wal and .wsz always run from their converted package (the html engine).
      const { bytes, manifest, warnings } = await importRaw(file);
      next = await loadHtmlSkin(bytes, manifest, player, stage);
      kind = 'html';
      report = warnings;
      if (importIt) void saveImported(file.name, bytes, !dev.screenshot);
    } else if (!isZip(file.bytes) && isArchive(file.bytes)) {
      throw new Error('this archive holds no skin the player knows (VLC theme.xml, K-Jöfol .rc)');
    } else {
      const w = await loadWmpSkin(file, player, stage, wmpOptions);
      report = w.report;
      next = w;
      kind = 'wmp';
      // (Dev/screenshot runs never change the user's startup skin.)
      if (importIt) void addToLibrary(file, !dev.screenshot);
    }
    // A later pick is on its way: it takes the window, not this one.
    if (load !== skinLoads) {
      next.destroy();
      return false;
    }
    // Build first, then swap, so a broken skin never leaves an empty window.
    const prev = skin;
    skin = next;
    skinKind = kind;
    prev?.destroy();
    closePlayerWindows();
    if (report.length) {
      console.groupCollapsed(`[skin] "${file.name}": ${report.length} compatibility notes`);
      report.forEach((r) => console.log(r));
      console.groupEnd();
      toast(`Skin "${file.name}" loaded with ${report.length} compatibility note(s) — see devtools`);
    }
    return true;
  } catch (err) {
    console.error('[skin] failed to load', err);
    toast(`Could not load "${file.name}": ${(err as Error).message}`, 6000);
    return false;
  }
}

async function saveImported(name: string, bytes: Uint8Array, remember: boolean): Promise<void> {
  try {
    await window.api.saveToLibrary(name, bytes, remember);
  } catch (err) {
    console.error(`[import] could not save ${name}`, err);
  }
}

/** Converts a VLC, K-Jöfol or Winamp classic / modern skin into an html-engine package. */
function importRaw(file: SkinFile) {
  if (isVlt(file.bytes)) return importVlt(`${file.name}.vlt`, file.bytes);
  if (isWal(file.bytes)) return importWal(`${file.name}.wal`, file.bytes);
  return isKjofol(file.bytes) ? importKjofol(`${file.name}.kjofol`, file.bytes) : importWsz(`${file.name}.wsz`, file.bytes);
}

/** Converts a .wmz, .wsz, .wal, .vlt or K-Jöfol skin into a .skinamp package and saves it in the skin library. */
async function addToLibrary(file: SkinFile, remember: boolean): Promise<boolean> {
  try {
    const { bytes, warnings } = isVlt(file.bytes) || isKjofol(file.bytes) || isWal(file.bytes) || isWsz(file.bytes) ? await importRaw(file) : await importWmz(`${file.name}.wmz`, file.bytes);
    await window.api.saveToLibrary(file.name, bytes, remember);
    if (warnings.length) console.warn(`[import] ${file.name}:`, warnings);
    return true;
  } catch (err) {
    console.error(`[import] ${file.name} failed`, err);
    return false;
  }
}

async function importMany(): Promise<void> {
  await importSkinFiles(await window.api.pickSkinsToImport());
}

/** Converts skins into the library (from the import dialog, or dropped on the Skin Library). */
async function importSkinFiles(files: SkinFile[]): Promise<void> {
  if (!files.length) return;
  let ok = 0;
  for (const [i, f] of files.entries()) {
    toast(`Importing ${i + 1}/${files.length}: ${f.name}…`, 60000);
    if (await addToLibrary(f, false)) ok++;
  }
  toast(`Imported ${ok} of ${files.length} skin(s) into the library — right-click → Skins`, 6000);
}

/**
 * Tracks picked in the YouTube Music window. "Play" replaces the playlist (like YouTube Music
 * does); a radio keeps growing: when the player nears its end, the next batch is fetched.
 */
function installYtMusicQueue(): void {
  let radioToken: string | undefined;
  let fetching = false;
  window.api.ytm.onQueue((tracks, mode, start, continuation) => {
    if (mode === 'play') {
      player.clear();
      player.add(tracks, false);
      player.load(start, true);
      radioToken = continuation;
    } else if (mode === 'next') {
      const at = player.index >= 0 ? player.index + 1 : player.playlist.length;
      player.insert(at, tracks);
      // A radio started from the current song keeps growing like one started in the window.
      if (continuation) radioToken = continuation;
    } else {
      player.add(tracks, false);
    }
    toast(
      mode === 'play'
        ? `YouTube Music: ${tracks[start]?.title ?? ''}`
        : continuation && mode === 'next'
          ? `Radio: ${tracks.length} songs play next`
          : `${tracks.length} track(s) ${mode === 'next' ? 'play next' : 'added to the playlist'}`,
    );
  });
  player.on('playlist', () => {
    if (!player.playlist.length) radioToken = undefined;
  });
  player.on('track', async () => {
    if (!radioToken || fetching || player.playlist.length - player.index > 3) return;
    fetching = true;
    try {
      const more = await window.api.ytm.more(radioToken);
      const known = new Set(player.playlist.map((t) => t.url));
      player.add(
        more.tracks.filter((t) => !known.has(t.url)),
        false,
      );
      radioToken = more.continuation;
    } catch (err) {
      console.warn('[ytmusic] could not extend the radio', err);
      radioToken = undefined;
    } finally {
      fetching = false;
    }
  });
}

/** Songs picked in the Navidrome window: "Play" replaces the playlist, the others add to it. */
function installNavidromeQueue(): void {
  window.api.nd.onQueue((tracks: Track[], mode, start) => {
    if (mode === 'play') {
      player.clear();
      player.add(tracks, false);
      player.load(start, true);
    } else if (mode === 'next') {
      player.insert(player.index >= 0 ? player.index + 1 : player.playlist.length, tracks);
    } else {
      player.add(tracks, false);
    }
    toast(mode === 'play' ? `Navidrome: ${tracks[start]?.title ?? ''}` : `${tracks.length} track(s) ${mode === 'next' ? 'play next' : 'added to the playlist'}`);
  });
}

/**
 * Ctrl+K picks. Enter: a playlist entry plays; a YouTube Music song goes in after the current
 * track and plays. Shift+Enter: the entry moves up to play next; the song goes to the end.
 */
function installQuickPicks(): void {
  window.api.onQuickPick(
    (index, queue) => {
      const t = player.playlist[index];
      if (!t) return;
      if (!queue) return player.load(index, true);
      if (index === player.index) return;
      const order = player.playlist.map((_, i) => i).filter((i) => i !== index);
      order.splice(order.indexOf(player.index) + 1, 0, index);
      player.reorder(order);
      toast(`"${t.title || t.fileName}" plays next`);
    },
    (tracks, queue) => {
      if (offReason(tracks[0]?.url ?? '')) return toast(offReason(tracks[0].url)!, 5000);
      if (queue) {
        player.add(tracks, false);
        return toast(`"${tracks[0].title}" added to the playlist`);
      }
      const at = player.index >= 0 ? player.index + 1 : player.playlist.length;
      player.insert(at, tracks);
      player.load(at, true);
    },
  );
}

/** Which online services are on (right-click → Settings); kept current by the main process. */
let services: ServiceSettings = { ytMusic: true, navidrome: true };
const YTM_OFF = 'YouTube Music is turned off (right-click → Settings)';
const ND_OFF = 'Navidrome is turned off (right-click → Settings)';

/** A track of a turned-off service: why it can't play, or null. */
function offReason(url: string): string | null {
  if (!services.ytMusic && ytmVideoId(url)) return YTM_OFF;
  if (!services.navidrome && isNdStream(url)) return ND_OFF;
  return null;
}

/** A YouTube Music radio from the current song: its own, or the best match for a local file's tags. */
async function startRadio(): Promise<void> {
  if (!services.ytMusic) return toast(YTM_OFF, 5000);
  const t = player.current;
  if (!t) return toast('Play something first, then start a radio from it');
  const videoId = ytmVideoId(t.url) ?? undefined;
  const query = videoId ? undefined : [t.artist, t.title].filter(Boolean).join(' ') || t.fileName.replace(/\.[^.]+$/, '');
  toast(`Starting a radio from "${t.title || t.fileName}"…`, 10000);
  try {
    const n = await window.api.ytm.radio({ videoId, query });
    if (!n) toast('YouTube Music found nothing to start a radio from');
  } catch (err) {
    console.warn('[ytmusic] radio failed', err);
    toast('Could not reach YouTube Music', 5000);
  }
}

/** Likes the playing YouTube Music song on the signed-in account (or stars a Navidrome song), or undoes it. */
async function toggleLike(): Promise<void> {
  const t = player.current;
  const songId = t ? ndSongId(t.url) : null;
  if (t && songId) {
    if (!services.navidrome) return toast(ND_OFF, 5000);
    try {
      const on = await window.api.nd.toggleStar(songId);
      toast(on ? `Starred "${t.title}"` : `Unstarred "${t.title}"`);
    } catch (err) {
      toast(`Navidrome: ${String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}`, 5000);
    }
    return;
  }
  if (t && ndEpisodeId(t.url)) return toast('Podcast episodes can\'t be starred (Subsonic stars songs, albums and artists)', 5000);
  const videoId = t ? ytmVideoId(t.url) : null;
  if (!t || !videoId) return toast('Only YouTube Music and Navidrome songs can be liked');
  if (!services.ytMusic) return toast(YTM_OFF, 5000);
  try {
    const liked = await window.api.ytm.toggleLike(videoId);
    toast(liked ? `Liked "${t.title}"` : `Removed "${t.title}" from your liked songs`);
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    toast(/sign in/i.test(msg) ? msg : `Could not reach YouTube Music: ${msg}`, 5000);
  }
}

async function boot(): Promise<void> {
  initWindowShell();
  setInputDebug(!!dev.logInput);
  // Debug runs (SKINAMP_LOG=1): reach the core from devtools.
  if (dev.logInput) {
    (window as unknown as { skinampPlayer: PlayerCore }).skinampPlayer = player;
    Object.defineProperty(window, 'skinampSkin', { get: () => skin });
  }

  services = await window.api.services.get();
  currentServices(); // starts the shared copy skins read (core/services.ts)
  window.api.services.onChanged((s) => {
    services = s;
    // A song of the service just turned off can't go on playing.
    const t = player.current;
    if (t && offReason(t.url) && player.state !== 'stopped') {
      player.stop();
      toast(offReason(t.url)!, 5000);
    }
  });

  const last = await window.api.lastSkin();
  // --skin (dev/testing) and library skins don't need re-importing.
  if (!last || !(await useSkin(last, !dev.screenshot || !!dev.importSkin))) useDefaultSkin();

  window.api.onTracksAdded((tracks) => player.add(tracks));
  // (Without cover art: it can be megabytes per track.)
  window.api.onPlaylistRequest(() => player.playlist.map(({ cover: _cover, ...t }) => t));
  installQuickPicks();
  installYtMusicQueue();
  installNavidromeQueue();
  window.api.media.onSubtitlesDropped((files) => {
    if (!player.current) return toast('Play a video first, then drop its subtitles');
    files.forEach((f) => player.addSubtitleFile(f));
    toast(`Subtitles: ${files[files.length - 1].label}`);
  });
  window.api.media.onTrackChosen((kind, i) => {
    if (kind === 'audio') player.setAudioTrack(i);
    else void player.setSubtitleTrack(i);
  });
  // Keep the context menu's Audio track / Subtitles submenus in step with the player.
  const syncMenu = () =>
    window.api.media.setMenuInfo({
      audio: player.audioTracks.map((t) => t.label),
      audioIndex: player.audioTrack,
      subtitles: player.subtitleTracks.map((t) => t.label),
      subtitleIndex: player.subtitleTrack,
      hasTrack: !!player.current,
      hasVideo: player.hasVideo,
    });
  player.on('tracks', syncMenu);
  player.on('track', syncMenu);
  player.on('video', syncMenu);
  player.on('error', () => {
    const t = player.current;
    const why = t && offReason(t.url);
    if (why || player.lastError) toast(why || player.lastError, 5000);
  });
  window.api.onSkinDropped((file) => void useSkin(file));
  window.api.onImportSkins((files) => void importSkinFiles(files));
  window.api.onLibrarySkinChosen(async (path) => {
    const file = await window.api.loadLibrarySkin(path);
    if (file) await useSkin(file, false);
  });
  const menuAction = async (action: ContextAction): Promise<unknown> => {
    // Playback shortcuts (src/shared/shortcuts.ts).
    switch (action) {
      case 'play-pause': return player.current ? player.toggle() : player.playlist.length ? player.load(0, true) : undefined;
      case 'stop': return player.stop();
      case 'next': return player.next();
      case 'previous': return player.previous();
      case 'volume-up':
      case 'volume-down': {
        const v = Math.max(0, Math.min(1, player.volume + (action === 'volume-up' ? 0.05 : -0.05)));
        player.setVolume(Math.round(v * 100) / 100);
        return toast(`Volume ${Math.round(player.volume * 100)}%`, 1200);
      }
      case 'mute':
        player.setMuted(!player.muted);
        return toast(player.muted ? 'Muted' : 'Sound on', 1200);
      case 'seek-forward':
      case 'seek-back':
        return player.current && player.skipBy(action === 'seek-forward' ? 10 : -10);
      case 'fullscreen':
        if (player.fullscreen || player.hasVideo) return player.requestFullscreen(!player.fullscreen);
        return toast('This track has no picture to show');
      case 'toggle-video':
        if (!skin?.toggleVideo) return void videoWindow.toggle();
        if (skin.toggleVideo() === false) toast('This track has no picture to show');
        return;
      case 'toggle-milkdrop':
        return skin?.toggleMilkdrop ? skin.toggleMilkdrop() : void milkdropWindow.toggle();
      case 'ytm-radio':
        return void startRadio();
      case 'ytm-like':
        return void toggleLike();
      case 'nd-save-queue': {
        if (!services.navidrome) return toast(ND_OFF, 5000);
        // Only songs are the server's to put in a playlist (not local files, stations or episodes).
        const ids = player.playlist.map((t) => ndSongId(t.url)).filter((id): id is string => !!id);
        if (!ids.length) return toast('The playlist has no Navidrome songs to save', 5000);
        return window.api.nd.saveQueue(ids);
      }
      case 'ytm-browse':
        if (!services.ytMusic) return toast(YTM_OFF, 5000);
        // The built-in skin has no look of its own to browse in: the YouTube Music window.
        return skin?.toggleLibrary ? skin.toggleLibrary() : window.api.ytm.openWindow();
    }
    if (action === 'open-files') player.add(await window.api.openFiles());
    if (action === 'open-folder') {
      const n = await addFolder(player);
      if (n) toast(`Added ${n} file${n > 1 ? 's' : ''}`);
    }
    if (action === 'load-playlist') {
      const n = await loadPlaylistFile(player);
      if (n === 0) toast('No playable entries in that playlist');
    }
    if (action === 'save-playlist') {
      if (!player.playlist.length) return toast('The playlist is empty');
      const r = await savePlaylistFile(player);
      if (r) toast(`Saved ${r.count} entr${r.count === 1 ? 'y' : 'ies'}`);
    }
    if (action === 'load-subtitles') {
      const file = await window.api.media.pickSubtitle();
      if (file) player.addSubtitleFile(file);
    }
    if (action === 'load-skin') {
      const file = await window.api.pickSkin();
      if (file) await useSkin(file);
    }
    if (action === 'import-skins') await importMany();
    if (action === 'default-skin') {
      await window.api.forgetSkin();
      useDefaultSkin();
    }
  };
  window.api.onMenuAction(menuAction);
  // Debug runs: the menu's actions, as the skin sweep (tests/sweep) uses them.
  if (dev.logInput) (window as unknown as { skinampMenu: typeof menuAction }).skinampMenu = menuAction;

  // Space = play/pause in the built-in skin (other skins bring their own hotkeys).
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && skinKind === 'default') {
      e.preventDefault();
      player.toggle();
    }
  });

  const initial = await window.api.initialTracks();
  if (initial.length) player.add(initial, dev.autoplay);

  // Show only once the skin has painted, so the startup animation isn't missed.
  // (Native skins show themselves when their first frame is ready.)
  // The timer is a fallback: on Wayland a window that was never shown may get no frames at all,
  // so requestAnimationFrame never fires and the window would stay hidden.
  if (skinKind !== 'html') {
    let shown = false;
    const show = () => {
      if (shown) return;
      shown = true;
      window.api.window.show();
    };
    requestAnimationFrame(() => requestAnimationFrame(show));
    setTimeout(show, 500);
  }

  if (dev.screenshot) {
    setTimeout(() => {
      const t = player.current;
      const info = {
        skin: skinKind,
        state: player.state,
        volume: player.volume,
        muted: player.muted,
        repeat: player.repeat,
        shuffle: player.shuffle,
        position: Number(player.position.toFixed(2)),
        duration: Number(player.duration.toFixed(2)),
        track: t ? { title: t.title, artist: t.artist, album: t.album, url: t.url } : null,
        error: player.lastError,
        notes: skin && 'report' in skin ? (skin as { report: string[] }).report : [],
      };
      void window.api.captureScreenshot(JSON.stringify(info));
    }, 3500);
  }
}

void boot();
