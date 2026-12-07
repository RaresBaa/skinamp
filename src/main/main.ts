import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, screen, session, shell } from 'electron';
import { readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { ContextAction, MediaMenuInfo, SkinFile, SubtitleFile, TrackDetails } from '../shared/api';
import { SKIN_EXTENSION } from '../shared/skinFormat';
import { extractSubtitle, ffmpegPath, probe, stopStream, streamStart } from './ffmpeg';
import { handleMediaProtocol, MEDIA_EXTENSIONS, mediaScheme, pathForUrl } from './mediaProtocol';
import { describeSidecar, findSidecars, isSubtitlePath, languageName, readSubtitle, SUBTITLE_EXTENSIONS } from './subtitles';
import { handleSkinProtocol, mountSkin, registerSkinScheme, unmountSkin } from './skinProtocol';
import { loadSettings, onSettingsChanged, saveSettings, services } from './settings';
import { notifyLibraryChanged, openLibraryBrowser, registerLibraryBrowser } from './libraryBrowser';
import { savePlaylist, tracksFromPaths } from './tracks';
import { PLAYLIST_EXTENSIONS } from '../shared/playlistFile';
import { disposeYtMusic, openYtMusicWindow, registerYtMusic, skipYtAd, ytNowPlayingLike } from './ytmusic';
import { ndNowPlayingStar, openNavidromeWindow, registerNavidrome, setNdRating } from './navidrome';
import { installShortcuts, showShortcutsHelp } from './shortcuts';
import { playerPlaylist, registerPlayerQuery } from './playerQuery';
import { openQuickSearch, registerQuickSearch } from './quickSearch';
import { shortcutFor, type ShortcutAction } from '../shared/shortcuts';
import { shapeClickThrough, trackShape } from './inputShape';
import { x11Move } from './x11Move';

const argValue = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const screenshotPath = argValue('screenshot');
const cliSkin = argValue('skin');
const cliMedia = process.argv
  .slice(1)
  .filter((a) => !a.startsWith('-') && [...MEDIA_EXTENSIONS, ...PLAYLIST_EXTENSIONS].includes(extname(a).slice(1).toLowerCase()));

// Must happen before 'ready', in a single call.
protocol.registerSchemesAsPrivileged([mediaScheme(), registerSkinScheme()]);
// HTMLMediaElement.audioTracks, for switching between a file's audio tracks without ffmpeg.
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');
// The media keys are ours (src/main/shortcuts.ts): Chromium's own handling would also pause the
// playing element, or drive the hidden YouTube page's own queue.
// WebRtcHideLocalIpsWithMdns: the hidden YouTube page streams its video to the player over a
// local WebRTC connection; plain host addresses connect it without an mDNS lookup.
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,WebRtcHideLocalIpsWithMdns');
// Linux under Wayland: start again on X11 (XWayland). Skins are free-floating, docked windows the
// player places and drags itself; Wayland lets no app move its windows or know where they are
// (every window sits at 0,0, drags and docking do nothing). The display backend is chosen before
// this script runs, so appendSwitch is too late: it has to be on the command line.
// --ozone-platform=wayland (or any --ozone-platform) keeps what was asked for. (process.argv, not
// app.commandLine: Chromium adds the backend it picked to its own command line.)
if (
  process.platform === 'linux' &&
  process.env.DISPLAY &&
  (process.env.WAYLAND_DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland') &&
  !process.argv.some((a) => a.startsWith('--ozone-platform'))
) {
  // An AppImage's own mount goes away with this process: start the AppImage file itself.
  const execPath = process.env.APPIMAGE || process.execPath;
  app.relaunch({ execPath, args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  app.exit(0);
}

let win: BrowserWindow | null = null;

const isSkinPath = (p: string) => ['.wmz', '.wsz', '.wal', '.kjofol', '.vlt', `.${SKIN_EXTENSION}`].includes(extname(p).toLowerCase());
/** Archives that may hold a K-Jöfol skin (the importers look inside to tell). */
const TARBALL = /\.(tar(\.(gz|bz2))?|tgz|tbz2?)$/i;
const isSkinArchive = (p: string) => extname(p).toLowerCase() === '.zip' || TARBALL.test(p);
/** A skin file's name without its extension (or tarball extensions). */
const skinName = (p: string) => (TARBALL.test(p) ? basename(p).replace(TARBALL, '') : basename(p, extname(p)));
const ARCHIVE_EXTENSIONS = ['zip', 'gz', 'tgz', 'bz2', 'tbz2', 'tar'];

const libraryDir = () => join(app.getPath('userData'), 'skins');

function isInLibrary(p: string): boolean {
  const rel = relative(libraryDir(), resolve(p));
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && extname(p).toLowerCase() === `.${SKIN_EXTENSION}`;
}

function listLibrary(): { name: string; path: string }[] {
  try {
    return readdirSync(libraryDir())
      .filter((f) => f.toLowerCase().endsWith(`.${SKIN_EXTENSION}`))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .map((f) => ({ name: basename(f, extname(f)), path: join(libraryDir(), f) }));
  } catch {
    return [];
  }
}

/** Saves a package into the library under a safe, unique file name; returns its path. */
async function saveToLibrary(fileName: string, bytes: Uint8Array): Promise<string> {
  await mkdir(libraryDir(), { recursive: true });
  const base =
    basename(fileName, extname(fileName))
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 80) || 'skin';
  // Named after the source file, so re-importing a skin replaces its library copy.
  const path = join(libraryDir(), `${base}.${SKIN_EXTENSION}`);
  await writeFile(path, bytes);
  return path;
}

async function readSkin(path: string): Promise<SkinFile | null> {
  try {
    const bytes = await readFile(path);
    return { name: skinName(path), path, bytes: new Uint8Array(bytes) };
  } catch (err) {
    console.error('could not read skin', path, err);
    return null;
  }
}

/**
 * "A different skin at every start": any library skin or the built-in one ('default'), other
 * than the one used last. Unreadable files are skipped. null: the library is empty.
 */
async function randomSkin(last: string | undefined): Promise<SkinFile | 'default' | null> {
  const library = listLibrary().map((s) => s.path);
  if (!library.length) return null;
  // The built-in skin is a choice too (lastSkinPath unset means it was the last one).
  const pool: string[] = [...library.filter((p) => !last || resolve(p) !== resolve(last)), ...(last ? ['default'] : [])];
  while (pool.length) {
    const i = Math.floor(Math.random() * pool.length);
    if (pool[i] === 'default') return 'default';
    const skin = await readSkin(pool[i]);
    if (skin) return skin;
    pool.splice(i, 1);
  }
  return null;
}

function createWindow(): void {
  const settings = loadSettings();
  win = new BrowserWindow({
    width: 360,
    height: 360,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: settings.alwaysOnTop ?? false,
    backgroundColor: '#00000000',
    title: 'Skinamp',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // It's a media player: tracks may start without a click (e.g. opened from the command line).
      autoplayPolicy: 'no-user-gesture-required',
      // Skin scripts need eval (WMP skins carry JScript), so keep the page itself locked down.
      webSecurity: true,
      // This window hosts the player and every skin view's scripts: keep timers and audio
      // running at full rate even when its own view is hidden, tiny or minimized.
      backgroundThrottling: false,
    },
  });

  if (settings.windowPosition) {
    const [x, y] = settings.windowPosition;
    const visible = screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return x >= b.x - 100 && y >= b.y - 50 && x < b.x + b.width - 50 && y < b.y + b.height - 50;
    });
    if (visible) win.setPosition(x, y);
  }

  win.on('moved', saveWindowPosition);

  if (screenshotPath || process.env.SKINAMP_LOG === '1') {
    // Smoke-test / debug mode: surface renderer logs in the terminal.
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`));
  }

  // No navigation away from the app, whatever a skin script tries.
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Extra skin views (playlist, EQ, video panels…) are blank same-origin windows the
  // renderer opens and fills itself, so all views share one player and one script world.
  // Native skins open theirs the same way from their sandboxed frame ("skinwin:<mount>:<name>",
  // skinamp.window.open): blank windows on the skin's own origin, filled by the skin's script.
  // They belong to the main window, so they minimize with it and stay off the taskbar.
  // Nothing else may open a window.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const skinWindow = /^skinwin:[\w-]{1,64}:[\w-]{1,32}$/.test(frameName);
    if (url !== 'about:blank' || (!frameName.startsWith('view:') && !skinWindow)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 200,
        height: 200,
        frame: false,
        transparent: true,
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        hasShadow: false,
        show: false,
        alwaysOnTop: win?.isAlwaysOnTop() ?? false,
        backgroundColor: '#00000000',
        title: 'Skinamp',
        ...(skinWindow && win ? { parent: win, skipTaskbar: true } : {}),
        // Children don't inherit the main preload; theirs only forwards file drops.
        webPreferences: {
          preload: join(__dirname, '../preload/viewPreload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      },
    };
  });
  win.webContents.on('did-create-window', (child, { frameName }) => {
    viewWindows.set(frameName, child);
    child.webContents.on('will-navigate', (e) => e.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    child.on('closed', () => {
      if (viewWindows.get(frameName) === child) viewWindows.delete(frameName);
    });
  });

  // The main window owns the player and all view scripts: when it goes, everything goes.
  // destroy(), not close(): a page that asks before unloading (YouTube Music does while a song
  // plays) would otherwise cancel the close, and with it the quit, and keep playing unseen.
  win.on('closed', () => {
    win = null;
    for (const bw of BrowserWindow.getAllWindows()) if (!bw.isDestroyed()) bw.destroy();
    app.quit();
  });

  win.loadFile(join(__dirname, '../renderer/index.html'));

  // Testing: --keys=ctrl+m,alt+g,r presses keys in the player 2 s after it loads (before a --screenshot).
  const keys = argValue('keys');
  if (keys) {
    win.webContents.once('did-finish-load', () =>
      setTimeout(() => {
        for (const combo of keys.split(',')) {
          const parts = combo.split('+');
          const keyCode = parts.pop()!;
          const modifiers = parts.map((m) => (m === 'ctrl' ? 'control' : m)) as Electron.KeyboardInputEvent['modifiers'];
          win?.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
          if (keyCode.length === 1) win?.webContents.sendInputEvent({ type: 'char', keyCode, modifiers });
          win?.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
        }
      }, 2000),
    );
  }
}

function saveWindowPosition(): void {
  if (win && !win.isDestroyed() && !isFullscreenSized(win)) saveSettings({ windowPosition: win.getPosition() as [number, number] });
}
/**
 * 'moved' only fires for moves Windows makes itself, not for the setPosition calls skins drag
 * the window with: those save once the window has been still for a moment.
 */
let positionSave: NodeJS.Timeout | undefined;
function saveWindowPositionSoon(): void {
  clearTimeout(positionSave);
  positionSave = setTimeout(saveWindowPosition, 500);
}

function isFullscreenSized(bw: BrowserWindow): boolean {
  const b = bw.getBounds();
  const d = screen.getDisplayMatching(b).bounds;
  return b.x === d.x && b.y === d.y && b.width === d.width && b.height === d.height;
}

/**
 * While a window is click-through it gets no mouse events (Electron's `forward` option
 * doesn't deliver them reliably), so it could never become clickable again. Instead we
 * poll the cursor and hand its position to the renderer, which hit-tests the skin and
 * turns click-through off when the pointer is over a painted pixel.
 */
const pointerProbes = new Map<BrowserWindow, NodeJS.Timeout>();
function startPointerProbe(bw: BrowserWindow, owner: Electron.WebContents, target: string | undefined): void {
  if (pointerProbes.has(bw)) return;
  let last = '';
  const timer = setInterval(() => {
    if (bw.isDestroyed() || owner.isDestroyed()) return stopPointerProbe(bw);
    const c = screen.getCursorScreenPoint();
    const b = bw.getContentBounds();
    const x = c.x - b.x;
    const y = c.y - b.y;
    if (x < 0 || y < 0 || x >= b.width || y >= b.height) {
      last = '';
      return;
    }
    const key = `${x},${y}`;
    if (key === last) return;
    last = key;
    owner.send('win:pointer', target ?? null, x, y);
  }, 33);
  pointerProbes.set(bw, timer);
  bw.once('closed', () => stopPointerProbe(bw));
}
function stopPointerProbe(bw: BrowserWindow): void {
  const t = pointerProbes.get(bw);
  if (t) clearInterval(t);
  pointerProbes.delete(bw);
}

/** Child view windows by frame name ("view:…"). */
const viewWindows = new Map<string, BrowserWindow>();

function sender(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(e.sender);
}

/** The window an IPC call acts on: a named child view window, or the caller's own window. */
function targetWindow(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, target: unknown): BrowserWindow | null {
  const own = sender(e);
  if (typeof target !== 'string' || !target) return own;
  const child = viewWindows.get(target);
  // Only the main window's renderer may drive view windows.
  return child && !child.isDestroyed() && own === win ? child : null;
}

function toggleAlwaysOnTop(): void {
  const next = !win?.isAlwaysOnTop();
  [win, ...viewWindows.values()].forEach((w) => w && !w.isDestroyed() && w.setAlwaysOnTop(next));
  saveSettings({ alwaysOnTop: next });
}

/** Shortcut actions: window and app ones here, playback and file ones in the player's renderer. */
function runAction(action: ShortcutAction, from: BrowserWindow | null): void {
  // A turned-off service's keys do nothing (the renderer explains for Ctrl+R / Ctrl+H).
  const on = services();
  if (!on.ytMusic && ['ytm-open', 'ytm-search', 'ytm-skip-ad'].includes(action)) return;
  if (!on.navidrome && ['nd-open', 'nd-search'].includes(action)) return;
  switch (action) {
    case 'skin-library': return openLibraryBrowser();
    case 'quick-search': return openQuickSearch();
    case 'toggle-on-top': return toggleAlwaysOnTop();
    case 'ytm-open': return openYtMusicWindow();
    case 'ytm-search': return openYtMusicWindow('search');
    case 'ytm-skip-ad': return skipYtAd();
    case 'nd-open': return openNavidromeWindow();
    case 'nd-search': return openNavidromeWindow('search');
    case 'shortcuts-help': return showShortcutsHelp(from);
    case 'quit': return app.quit();
    default:
      if (win && !win.isDestroyed()) win.webContents.send('menu:action', action);
  }
}

/** A menu item's accelerator hint (the keys themselves are handled by src/main/shortcuts.ts). */
const keys = (action: ShortcutAction): Partial<Electron.MenuItemConstructorOptions> => {
  const accelerator = shortcutFor(action);
  return accelerator ? { accelerator, registerAccelerator: false } : {};
};

let mediaMenu: MediaMenuInfo = { audio: [], audioIndex: 0, subtitles: [], subtitleIndex: -1, hasTrack: false, hasVideo: false };

function registerIpc(): void {
  ipcMain.handle('media:open', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = {
      title: 'Open media',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Media and playlists', extensions: [...MEDIA_EXTENSIONS, ...PLAYLIST_EXTENSIONS] },
        { name: 'Media', extensions: MEDIA_EXTENSIONS },
        { name: 'Playlists', extensions: PLAYLIST_EXTENSIONS },
        { name: 'All files', extensions: ['*'] },
      ],
    };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : tracksFromPaths(res.filePaths);
  });
  ipcMain.handle('media:open-folder', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = { title: 'Add folder', properties: ['openDirectory', 'multiSelections'] };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : tracksFromPaths(res.filePaths);
  });
  ipcMain.handle('playlist:load', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = {
      title: 'Load playlist',
      properties: ['openFile'],
      filters: [{ name: 'Playlists', extensions: PLAYLIST_EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
    };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return res.canceled || !res.filePaths[0] ? null : tracksFromPaths([res.filePaths[0]]);
  });
  ipcMain.handle('playlist:save', async (e, items: unknown) => {
    const parent = sender(e);
    if (!parent || parent !== win || !Array.isArray(items)) return null;
    const list = items
      .slice(0, 100_000)
      .filter((it): it is { url: string; title: string; artist: string; duration: number } =>
        !!it && typeof it === 'object' && typeof it.url === 'string' && typeof it.title === 'string' &&
        typeof it.artist === 'string' && typeof it.duration === 'number');
    const res = await dialog.showSaveDialog(parent, {
      title: 'Save playlist',
      defaultPath: 'Playlist.m3u8',
      filters: [{ name: 'M3U playlist (UTF-8)', extensions: ['m3u8', 'm3u'] }, { name: 'PLS playlist', extensions: ['pls'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const count = await savePlaylist(res.filePath, list);
    return { path: res.filePath, count };
  });

  // ── Track details, subtitles ──
  ipcMain.handle('media:details', async (_e, url: unknown): Promise<TrackDetails> => {
    const path = pathForUrl(url);
    if (!path) return { info: null, ffmpeg: !!ffmpegPath(), sidecars: [] };
    const info = await probe(path);
    const sidecars = findSidecars(path).map((p, id) => ({ id, ...describeSidecar(path, p) }));
    if (info) {
      for (const s of info.streams) if (s.lang && !s.title) s.title = languageName(s.lang);
    }
    return { info, ffmpeg: !!ffmpegPath(), sidecars };
  });
  ipcMain.handle('media:stream-start', async (_e, url: unknown, t: unknown) => {
    const path = pathForUrl(url);
    const info = path ? await probe(path) : null;
    if (!path || !info || typeof t !== 'number' || !Number.isFinite(t)) return 0;
    return streamStart(path, info, t);
  });
  ipcMain.handle('subs:sidecar', async (_e, url: unknown, id: unknown) => {
    const path = pathForUrl(url);
    if (!path || typeof id !== 'number') return null;
    const sub = findSidecars(path)[id];
    return sub ? readSubtitle(sub, path) : null;
  });
  ipcMain.handle('subs:embedded', async (_e, url: unknown, index: unknown) => {
    const path = pathForUrl(url);
    if (!path || typeof index !== 'number') return null;
    return extractSubtitle(path, index);
  });
  ipcMain.handle('subs:pick', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = {
      title: 'Load subtitles',
      properties: ['openFile'],
      filters: [{ name: 'Subtitles', extensions: SUBTITLE_EXTENSIONS }],
    };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return res.canceled || !res.filePaths[0] ? null : readSubtitle(res.filePaths[0], null);
  });
  ipcMain.handle('subs:dropped', async (_e, paths: unknown) => {
    if (!Array.isArray(paths)) return [];
    const out: SubtitleFile[] = [];
    for (const p of paths) {
      if (typeof p !== 'string' || !isSubtitlePath(p)) continue;
      const s = await readSubtitle(p, null);
      if (s) out.push(s);
    }
    return out;
  });
  ipcMain.on('menu:media-info', (e, info: unknown) => {
    if (sender(e) === win && info && typeof info === 'object') mediaMenu = info as MediaMenuInfo;
  });

  // Files dropped on an extra view window: the main window handles them like its own drops.
  ipcMain.on('view:dropped', (e, paths: unknown) => {
    const from = BrowserWindow.fromWebContents(e.sender);
    if (!win || !from || ![...viewWindows.values()].includes(from) || !Array.isArray(paths)) return;
    const list = paths.filter((p): p is string => typeof p === 'string').slice(0, 10000);
    if (list.length) win.webContents.send('drop:paths', list);
  });

  ipcMain.handle('media:dropped', async (_e, paths: unknown) => {
    if (!Array.isArray(paths)) return [];
    return tracksFromPaths(paths.filter((p): p is string => typeof p === 'string'));
  });

  const skinFilters: Electron.FileFilter[] = [
    { name: 'Skins', extensions: [SKIN_EXTENSION, 'wmz', 'wsz', 'wal', 'kjofol', 'vlt', ...ARCHIVE_EXTENSIONS] },
    { name: 'Skinamp skin', extensions: [SKIN_EXTENSION] },
    { name: 'Windows Media Player skin', extensions: ['wmz'] },
    { name: 'Winamp classic skin', extensions: ['wsz'] },
    { name: 'Winamp modern skin', extensions: ['wal'] },
    { name: 'K-Jöfol skin', extensions: ['kjofol', ...ARCHIVE_EXTENSIONS] },
    { name: 'VLC skin', extensions: ['vlt', ...ARCHIVE_EXTENSIONS] },
  ];

  ipcMain.handle('skin:pick', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = { title: 'Load skin', properties: ['openFile'], filters: skinFilters };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || !res.filePaths[0]) return null;
    const skin = await readSkin(res.filePaths[0]);
    if (skin) saveSettings({ lastSkinPath: skin.path });
    return skin;
  });

  ipcMain.handle('skin:pick-import', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = {
      title: 'Import skins into the library',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Skins', extensions: ['wmz', 'wsz', 'wal', 'kjofol', 'vlt', ...ARCHIVE_EXTENSIONS] },
        { name: 'Windows Media Player skin', extensions: ['wmz'] },
        { name: 'Winamp classic skin', extensions: ['wsz'] },
        { name: 'Winamp modern skin', extensions: ['wal'] },
        { name: 'K-Jöfol skin', extensions: ['kjofol', ...ARCHIVE_EXTENSIONS] },
        { name: 'VLC skin', extensions: ['vlt', ...ARCHIVE_EXTENSIONS] },
      ],
    };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled) return [];
    const out: SkinFile[] = [];
    for (const p of res.filePaths) {
      const s = await readSkin(p);
      if (s) out.push(s);
    }
    return out;
  });

  ipcMain.handle('skin:dropped', async (_e, path: unknown) => {
    if (typeof path !== 'string' || !isSkinPath(path)) return null;
    const skin = await readSkin(path);
    if (skin) saveSettings({ lastSkinPath: skin.path });
    return skin;
  });

  // ── Skin library: converted skins live in <userData>/skins as .skinamp files ──
  ipcMain.handle('library:save', async (_e, fileName: unknown, bytes: unknown, remember: unknown) => {
    if (typeof fileName !== 'string' || !(bytes instanceof Uint8Array)) throw new Error('bad library save');
    const path = await saveToLibrary(fileName, bytes);
    if (remember === true) saveSettings({ lastSkinPath: path });
    notifyLibraryChanged();
    return path;
  });
  ipcMain.handle('library:list', () => listLibrary());
  ipcMain.handle('library:load', async (_e, path: unknown) => {
    if (typeof path !== 'string' || !isInLibrary(path)) return null;
    const skin = await readSkin(path);
    if (skin) saveSettings({ lastSkinPath: skin.path });
    return skin;
  });
  ipcMain.handle('library:open-folder', () => shell.openPath(libraryDir()));
  registerLibraryBrowser({
    mainWindow: () => win,
    libraryDir,
    listLibrary,
    isInLibrary,
    saveToLibrary,
    readSkinFile: (p) => (isSkinPath(p) || isSkinArchive(p) ? readSkin(p) : Promise.resolve(null)),
  });
  registerPlayerQuery(() => win);
  registerQuickSearch({ mainWindow: () => win });
  registerYtMusic({ mainWindow: () => win, playerPlaylist });
  registerNavidrome({ mainWindow: () => win });

  // Native html-engine skins are served from memory over skin://.
  ipcMain.handle('skin:mount-html', (e, bytes: unknown) => {
    if (sender(e) !== win || !(bytes instanceof Uint8Array)) throw new Error('bad mount request');
    return mountSkin(bytes);
  });
  ipcMain.on('skin:unmount-html', (_e, url: unknown) => {
    if (typeof url === 'string') unmountSkin(url);
  });

  ipcMain.handle('skin:last', async () => {
    if (cliSkin) return readSkin(resolve(cliSkin));
    const settings = loadSettings();
    if (settings.randomSkin) {
      const skin = await randomSkin(settings.lastSkinPath);
      if (skin === 'default') {
        saveSettings({ lastSkinPath: undefined });
        return null;
      }
      if (skin) {
        saveSettings({ lastSkinPath: skin.path });
        return skin;
      }
    }
    const path = settings.lastSkinPath;
    return path ? readSkin(path) : null;
  });

  ipcMain.handle('services:get', () => services());
  let lastServices = JSON.stringify(services());
  onSettingsChanged((st) => {
    const now = services(st);
    if (JSON.stringify(now) === lastServices) return;
    lastServices = JSON.stringify(now);
    if (win && !win.isDestroyed()) win.webContents.send('services:changed', now);
  });

  ipcMain.handle('skin:forget', () => saveSettings({ lastSkinPath: undefined }));

  ipcMain.handle('media:initial', () => tracksFromPaths(cliMedia.map((p) => resolve(p))));

  const allWindows = () => [win, ...viewWindows.values()].filter((w): w is BrowserWindow => !!w && !w.isDestroyed());

  // Fullscreen video (see 'win:fullscreen'): the main window's bounds to go back to, and the
  // skin's windows hidden meanwhile.
  let restoreBounds: Electron.Rectangle | null = null;
  let hiddenForFullscreen: BrowserWindow[] = [];

  ipcMain.on('win:set-size', (e, w: unknown, h: unknown, target: unknown) => {
    const bw = targetWindow(e, target);
    if (!bw || typeof w !== 'number' || typeof h !== 'number') return;
    // While fullscreen, the skin's own size (it re-lays out when one of its windows opens or
    // closes) is where fullscreen goes back to; applied now it shrank the fullscreen window.
    if (bw === win && restoreBounds) {
      restoreBounds = { ...restoreBounds, width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
      return;
    }
    const [x, y] = bw.getPosition();
    bw.setBounds({ x, y, width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
  });

  // A native skin's own window (skinamp.window.open): position and size at once, shown on the first call.
  ipcMain.on('win:set-bounds', (e, x: unknown, y: unknown, w: unknown, h: unknown, target: unknown) => {
    if (typeof target !== 'string' || !target.startsWith('skinwin:')) return;
    const bw = targetWindow(e, target);
    if (!bw || ![x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v))) return;
    const r = (v: unknown) => Math.round(v as number);
    bw.setBounds({ x: r(x), y: r(y), width: Math.max(1, r(w)), height: Math.max(1, r(h)) });
    if (bw.isVisible()) return;
    // While fullscreen (a window opened from the menu or a key), it shows when fullscreen ends.
    if (restoreBounds) {
      if (!hiddenForFullscreen.includes(bw)) hiddenForFullscreen.push(bw);
    } else bw.showInactive();
  });

  // Closes every window a native skin opened ("skinwin:<mount>:…"), when the skin goes away.
  ipcMain.on('win:close-skin-windows', (e, mount: unknown) => {
    if (sender(e) !== win || typeof mount !== 'string' || !mount) return;
    for (const [name, child] of viewWindows) {
      if (name.startsWith(`skinwin:${mount}:`) && !child.isDestroyed()) child.close();
    }
  });

  ipcMain.handle('win:get-position', (e, target: unknown) => targetWindow(e, target)?.getPosition() ?? [0, 0]);

  ipcMain.on('win:set-position', (e, x: unknown, y: unknown, target: unknown) => {
    const bw = targetWindow(e, target);
    if (!bw || typeof x !== 'number' || typeof y !== 'number') return;
    // setBounds with the current size avoids the window creeping in size on mixed-DPI setups.
    if (bw === win && restoreBounds) {
      restoreBounds = { ...restoreBounds, x: Math.round(x), y: Math.round(y) };
      return;
    }
    const [width, height] = bw.getSize();
    const to = { x: Math.round(x), y: Math.round(y), width, height };
    // X11: a move KWin won't pull back on screen (see x11Move.ts).
    const x11 = process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') === 'x11';
    if (!x11 || !x11Move(bw, to.x, to.y, screen.getDisplayMatching(to).scaleFactor)) bw.setBounds(to);
    if (bw === win) saveWindowPositionSoon();
  });

  ipcMain.on('win:click-through', (e, ignore: unknown, target: unknown) => {
    const bw = targetWindow(e, target);
    if (!bw) return;
    // Linux: the window's shape does the click-through (see inputShape.ts); ignoring the
    // mouse there would leave it unclickable for good under XWayland.
    if (shapeClickThrough) return trackShape(bw);
    // No `forward`: on Windows it installs a mouse hook that never delivered moves to us
    // and left the window unclickable after turning click-through off. The cursor poll
    // below does the job instead.
    bw.setIgnoreMouseEvents(ignore === true);
    if (ignore === true) startPointerProbe(bw, e.sender, typeof target === 'string' ? target : undefined);
    else stopPointerProbe(bw);
  });

  // A skin's window drag: once a fast drag leaves the window the page gets no more mousemoves,
  // so poll the cursor for it until the drag ends (the renderer still gets the mouseup).
  let dragPoll: NodeJS.Timeout | undefined;
  ipcMain.on('win:drag-track', (e, on: unknown) => {
    clearInterval(dragPoll);
    dragPoll = undefined;
    const owner = e.sender;
    if (on !== true || sender(e) !== win) return;
    let last = '';
    const started = Date.now();
    dragPoll = setInterval(() => {
      // A mouseup that never arrives mustn't leave the window following the mouse for good.
      if (owner.isDestroyed() || Date.now() - started > 10 * 60_000) return void clearInterval(dragPoll);
      const c = screen.getCursorScreenPoint();
      const key = `${c.x},${c.y}`;
      if (key === last) return;
      last = key;
      owner.send('win:drag-pointer', c.x, c.y);
    }, 8);
  });

  // Fullscreen video. Native fullscreen is unreliable for frameless transparent windows,
  // so the main window is simply resized to cover a display, then put back. The display is the
  // one under the pointer, where the video was double-clicked (a skin's video window can be on
  // another monitor than the main window). A native skin's own windows belong to the main
  // window, so Windows keeps them above it: they hide meanwhile.
  ipcMain.on('win:fullscreen', (e, on: unknown) => {
    const bw = sender(e);
    if (!bw || bw !== win) return;
    if (on === true && !restoreBounds) {
      restoreBounds = bw.getBounds();
      // From a key (F11) the pointer can be anywhere: then the main window's display.
      const pt = screen.getCursorScreenPoint();
      const inside = (r: Electron.Rectangle) => pt.x >= r.x && pt.y >= r.y && pt.x < r.x + r.width && pt.y < r.y + r.height;
      const overPlayer = [bw, ...viewWindows.values()].some((w) => !w.isDestroyed() && w.isVisible() && inside(w.getBounds()));
      const d = overPlayer ? screen.getDisplayNearestPoint(pt) : screen.getDisplayMatching(restoreBounds);
      hiddenForFullscreen = [...viewWindows]
        .filter(([name, child]) => name.startsWith('skinwin:') && !child.isDestroyed() && child.isVisible())
        .map(([, child]) => child);
      hiddenForFullscreen.forEach((child) => child.hide());
      bw.setBounds(d.bounds);
      bw.moveTop();
      bw.focus();
    } else if (on !== true && restoreBounds) {
      bw.setBounds(restoreBounds);
      restoreBounds = null;
      hiddenForFullscreen.forEach((child) => !child.isDestroyed() && child.showInactive());
      hiddenForFullscreen = [];
    }
  });

  ipcMain.on('win:skip-taskbar', (e, skip: unknown, target: unknown) => {
    targetWindow(e, target)?.setSkipTaskbar(skip === true);
  });
  ipcMain.on('view:arm', (e, target: unknown) => {
    const child = targetWindow(e, target);
    if (child && child !== win) child.webContents.send('view:arm');
  });

  ipcMain.on('win:minimize', (e, target: unknown) => targetWindow(e, target)?.minimize());
  ipcMain.on('win:close', (e, target: unknown) => targetWindow(e, target)?.close());
  ipcMain.on('win:show', (e, target: unknown) => {
    const bw = targetWindow(e, target);
    if (bw && !bw.isVisible()) bw.showInactive();
    if (bw && !target) bw.show();
  });

  ipcMain.on('menu:show', (e, target: unknown) => {
    const bw = targetWindow(e, target);
    const owner = sender(e);
    if (!bw || !owner) return;
    const send = (action: ContextAction) => () => owner.webContents.send('menu:action', action);
    const pick = (kind: 'audio' | 'subtitle', index: number) => () => owner.webContents.send('menu:track', kind, index);
    const m = mediaMenu;
    const like = ytNowPlayingLike();
    const star = ndNowPlayingStar();
    const settings = loadSettings();
    const on = services(settings);
    const hidden = (show: boolean, item: Electron.MenuItemConstructorOptions) => (show ? [item] : []);
    Menu.buildFromTemplate([
      { label: 'Open files…', ...keys('open-files'), click: send('open-files') },
      { label: 'Add folder…', ...keys('open-folder'), click: send('open-folder') },
      { label: 'Quick search…', ...keys('quick-search'), click: () => openQuickSearch() },
      {
        label: 'Playlist',
        submenu: [
          { label: 'Load playlist…', ...keys('load-playlist'), click: send('load-playlist') },
          { label: 'Save playlist…', ...keys('save-playlist'), click: send('save-playlist') },
        ],
      },
      ...hidden(on.ytMusic, {
        label: 'YouTube Music',
        submenu: [
          { label: 'Open YouTube Music…', ...keys('ytm-open'), click: () => openYtMusicWindow() },
          { label: 'Search…', ...keys('ytm-search'), click: () => openYtMusicWindow('search') },
          { label: 'Browse in the skin', ...keys('ytm-browse'), click: send('ytm-browse') },
          { label: 'Start a radio from this song', ...keys('ytm-radio'), enabled: m.hasTrack, click: send('ytm-radio') },
          { label: 'Lyrics…', enabled: !!like.videoId, click: () => openYtMusicWindow('lyrics') },
          {
            label: 'Like this song',
            type: 'checkbox',
            checked: like.liked === true,
            enabled: !!like.videoId,
            ...keys('ytm-like'),
            click: send('ytm-like'),
          },
          { label: 'Skip the ad', ...keys('ytm-skip-ad'), click: () => skipYtAd() },
        ],
      }),
      ...hidden(on.navidrome, {
        label: 'Navidrome',
        submenu: [
          { label: 'Open Navidrome…', ...keys('nd-open'), click: () => openNavidromeWindow() },
          { label: 'Search…', ...keys('nd-search'), click: () => openNavidromeWindow('search') },
          { label: 'Lyrics…', enabled: !!star.id, click: () => openNavidromeWindow('lyrics') },
          { label: 'Save the playlist to the server…', click: send('nd-save-queue') },
          { type: 'separator' },
          {
            label: 'Star this song',
            type: 'checkbox',
            checked: star.starred === true,
            enabled: !!star.id,
            ...keys('ytm-like'),
            click: send('ytm-like'),
          },
          {
            label: 'Rate this song',
            enabled: !!star.id,
            submenu: [0, 1, 2, 3, 4, 5].map((r) => ({
              label: r ? '★'.repeat(r) + '☆'.repeat(5 - r) : 'No rating',
              type: 'radio' as const,
              checked: (star.rating ?? 0) === r,
              click: () => void setNdRating(star.id, r).catch((err) => console.warn('[navidrome] rating', (err as Error).message)),
            })),
          },
        ],
      }),
      {
        label: 'Audio track',
        enabled: m.audio.length > 1,
        submenu: m.audio.map((label, i) => ({ label, type: 'radio' as const, checked: i === m.audioIndex, click: pick('audio', i) })),
      },
      {
        label: 'Subtitles',
        enabled: m.hasTrack,
        submenu: [
          { label: 'Off', type: 'radio' as const, checked: m.subtitleIndex < 0, click: pick('subtitle', -1) },
          ...m.subtitles.map((label, i) => ({ label, type: 'radio' as const, checked: i === m.subtitleIndex, click: pick('subtitle', i) })),
          { type: 'separator' as const },
          { label: 'Load subtitle file…', click: send('load-subtitles') },
        ],
      },
      // Skins without a video area (K-Jöfol, many WMP skins) have no other way to the picture.
      { label: 'Fullscreen video', ...keys('fullscreen'), enabled: m.hasVideo, click: send('fullscreen') },
      // The skin's own video / MilkDrop windows, or the player's plain ones when it has none.
      { label: 'Video window', click: send('toggle-video') },
      { label: 'MilkDrop', click: send('toggle-milkdrop') },
      { type: 'separator' },
      { label: 'Load skin (.skinamp / .wmz / .wsz / .wal / .kjofol / .vlt)…', ...keys('load-skin'), click: send('load-skin') },
      {
        label: 'Skins',
        submenu: (() => {
          const items = listLibrary();
          const entries: Electron.MenuItemConstructorOptions[] = items.length
            ? items.map((s) => ({ label: s.name, click: () => owner.webContents.send('menu:library-skin', s.path) }))
            : [{ label: '(library is empty)', enabled: false }];
          return [
            { label: 'Browse library…', ...keys('skin-library'), click: () => openLibraryBrowser() },
            { type: 'separator' as const },
            ...entries,
            { type: 'separator' as const },
            { label: 'Import WMP / Winamp skins into library…', click: send('import-skins') },
            { label: 'Open library folder', click: () => void shell.openPath(libraryDir()) },
          ];
        })(),
      },
      { label: 'Default skin', click: send('default-skin') },
      { type: 'separator' },
      {
        label: 'Settings',
        submenu: [
          {
            label: 'YouTube Music',
            type: 'checkbox',
            checked: on.ytMusic,
            toolTip: 'Off: no YouTube Music window, nothing sent to YouTube, its menu and keys hidden',
            click: (item) => saveSettings({ ytMusicEnabled: item.checked }),
          },
          {
            label: 'YouTube Music: gapless',
            type: 'checkbox',
            checked: settings.ytGapless !== false,
            enabled: on.ytMusic,
            toolTip: 'Gets the next YouTube Music song ready in a second hidden page, so it starts without a pause (uses more memory)',
            click: (item) => saveSettings({ ytGapless: item.checked }),
          },
          {
            label: 'Navidrome',
            type: 'checkbox',
            checked: on.navidrome,
            toolTip: 'Off: no Navidrome window, nothing sent to the server (the login is kept)',
            click: (item) => saveSettings({ navidromeEnabled: item.checked }),
          },
          { type: 'separator' },
          {
            label: 'Hardware video encoding',
            type: 'checkbox',
            checked: settings.hwEncode !== false,
            toolTip: 'Video that ffmpeg converts is encoded on the graphics card when it can be',
            click: (item) => saveSettings({ hwEncode: item.checked }),
          },
          {
            label: 'A different skin at every start',
            type: 'checkbox',
            checked: settings.randomSkin === true,
            toolTip: 'Picks a skin from the library each time the player starts',
            click: (item) => saveSettings({ randomSkin: item.checked }),
          },
        ],
      },
      {
        label: 'Always on top',
        type: 'checkbox',
        checked: bw.isAlwaysOnTop(),
        ...keys('toggle-on-top'),
        click: () => toggleAlwaysOnTop(),
      },
      { label: 'Minimize', click: () => allWindows().forEach((w) => w.minimize()) },
      { label: 'Keyboard shortcuts…', ...keys('shortcuts-help'), click: () => showShortcutsHelp(bw) },
      { label: 'Quit', ...keys('quit'), click: () => app.quit() },
    ]).popup({ window: bw });
  });

  ipcMain.on('dev:options', (e) => {
    e.returnValue = {
      screenshot: Boolean(screenshotPath),
      logInput: process.env.SKINAMP_LOG === '1',
      autoplay: process.argv.includes('--autoplay'),
      importSkin: process.argv.includes('--import'),
    };
  });
  ipcMain.handle('dev:screenshot', async (e, info: unknown) => {
    const bw = sender(e);
    if (!bw || !screenshotPath) return;
    const img = await bw.webContents.capturePage();
    await writeFile(resolve(screenshotPath), img.toPNG());
    console.log('screenshot written to', resolve(screenshotPath));
    console.log('window bounds', JSON.stringify(bw.getBounds()));
    for (const [name, child] of viewWindows) {
      if (!child.isDestroyed()) console.log(`view window ${name}`, JSON.stringify(child.getBounds()), child.isVisible() ? 'visible' : 'hidden');
    }
    console.log('renderer state', String(info));
    app.quit();
  });
}

app.whenReady().then(() => {
  handleMediaProtocol();
  handleSkinProtocol();
  // The renderer never needs device or notification permissions.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  registerIpc();
  installShortcuts({
    isPlayerWindow: (bw) => bw === win || [...viewWindows.values()].includes(bw),
    run: runAction,
  });
  createWindow();
  if (process.argv.includes('--library')) openLibraryBrowser();
  // (Both do nothing while their service is turned off.)
  if (process.argv.includes('--ytmusic')) openYtMusicWindow();
  if (process.argv.includes('--navidrome')) openNavidromeWindow();
});

// Every window (player, skin views, library, YouTube Music) gets the app icon. A packaged
// Windows build also has it in the .exe; this covers Linux and `electron .` in development.
const appIcon = join(__dirname, '../icon.png');
app.on('browser-window-created', (_e, bw) => {
  if (process.platform !== 'darwin') bw.setIcon(appIcon);
});

// No page may hold up closing its window or quitting ("leave this page?"), whatever it is.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-prevent-unload', (e) => e.preventDefault());
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  stopStream();
  disposeYtMusic();
});
