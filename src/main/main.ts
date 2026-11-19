import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, screen, session, shell } from 'electron';
import { readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { ContextAction, SkinFile } from '../shared/api';
import { SKIN_EXTENSION } from '../shared/skinFormat';
import { handleMediaProtocol, MEDIA_EXTENSIONS, mediaScheme } from './mediaProtocol';
import { handleSkinProtocol, mountSkin, registerSkinScheme, unmountSkin } from './skinProtocol';
import { loadSettings, saveSettings } from './settings';
import { tracksFromPaths } from './tracks';

const argValue = (name: string) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);

const screenshotPath = argValue('screenshot');
const cliSkin = argValue('skin');
const cliMedia = process.argv.slice(1).filter((a) => !a.startsWith('-') && MEDIA_EXTENSIONS.includes(extname(a).slice(1).toLowerCase()));

// Must happen before 'ready', in a single call.
protocol.registerSchemesAsPrivileged([mediaScheme(), registerSkinScheme()]);

let win: BrowserWindow | null = null;

const isSkinPath = (p: string) => ['.wmz', `.${SKIN_EXTENSION}`].includes(extname(p).toLowerCase());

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
    return { name: basename(path, extname(path)), path, bytes: new Uint8Array(bytes) };
  } catch (err) {
    console.error('could not read skin', path, err);
    return null;
  }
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

  win.on('moved', () => {
    if (win) saveSettings({ windowPosition: win.getPosition() as [number, number] });
  });

  if (screenshotPath || process.env.SKINAMP_LOG === '1') {
    // Smoke-test / debug mode: surface renderer logs in the terminal.
    win.webContents.on('console-message', (e) => console.log(`[renderer:${e.level}] ${e.message}`));
  }

  // No navigation away from the app, whatever a skin script tries.
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  // Extra skin views (playlist, EQ, video panels…) are blank same-origin windows the
  // renderer opens and fills itself, so all views share one player and one script world.
  // Nothing else may open a window.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== 'about:blank' || !frameName.startsWith('view:')) return { action: 'deny' };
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
  win.on('closed', () => {
    win = null;
    app.quit();
  });

  win.loadFile(join(__dirname, '../renderer/index.html'));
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

function registerIpc(): void {
  ipcMain.handle('media:open', async (e) => {
    const parent = sender(e);
    const opts: Electron.OpenDialogOptions = {
      title: 'Open media',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Media', extensions: MEDIA_EXTENSIONS }, { name: 'All files', extensions: ['*'] }],
    };
    const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : tracksFromPaths(res.filePaths);
  });

  ipcMain.handle('media:dropped', async (_e, paths: unknown) => {
    if (!Array.isArray(paths)) return [];
    return tracksFromPaths(paths.filter((p): p is string => typeof p === 'string'));
  });

  const skinFilters: Electron.FileFilter[] = [
    { name: 'Skins', extensions: [SKIN_EXTENSION, 'wmz'] },
    { name: 'Skinamp skin', extensions: [SKIN_EXTENSION] },
    { name: 'Windows Media Player skin', extensions: ['wmz'] },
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
      filters: [{ name: 'Windows Media Player skin', extensions: ['wmz'] }],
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
    const path = loadSettings().lastSkinPath;
    return path ? readSkin(path) : null;
  });

  ipcMain.handle('skin:forget', () => saveSettings({ lastSkinPath: undefined }));

  ipcMain.handle('media:initial', () => tracksFromPaths(cliMedia.map((p) => resolve(p))));

  const allWindows = () => [win, ...viewWindows.values()].filter((w): w is BrowserWindow => !!w && !w.isDestroyed());

  ipcMain.on('win:set-size', (e, w: unknown, h: unknown, target: unknown) => {
    const bw = targetWindow(e, target);
    if (!bw || typeof w !== 'number' || typeof h !== 'number') return;
    const [x, y] = bw.getPosition();
    bw.setBounds({ x, y, width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });
  });

  ipcMain.handle('win:get-position', (e, target: unknown) => targetWindow(e, target)?.getPosition() ?? [0, 0]);

  ipcMain.on('win:set-position', (e, x: unknown, y: unknown, target: unknown) => {
    const bw = targetWindow(e, target);
    if (!bw || typeof x !== 'number' || typeof y !== 'number') return;
    // setBounds with the current size avoids the window creeping in size on mixed-DPI setups.
    const [width, height] = bw.getSize();
    bw.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
  });

  ipcMain.on('win:click-through', (e, ignore: unknown, target: unknown) => {
    const bw = targetWindow(e, target);
    if (!bw) return;
    // No `forward`: on Windows it installs a mouse hook that never delivered moves to us
    // and left the window unclickable after turning click-through off. The cursor poll
    // below does the job instead.
    bw.setIgnoreMouseEvents(ignore === true);
    if (ignore === true) startPointerProbe(bw, e.sender, typeof target === 'string' ? target : undefined);
    else stopPointerProbe(bw);
  });

  ipcMain.on('win:skip-taskbar', (e, skip: unknown, target: unknown) => {
    targetWindow(e, target)?.setSkipTaskbar(skip === true);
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
    Menu.buildFromTemplate([
      { label: 'Open files…', click: send('open-files') },
      { type: 'separator' },
      { label: 'Load skin (.skinamp / .wmz)…', click: send('load-skin') },
      {
        label: 'Skins',
        submenu: (() => {
          const items = listLibrary();
          const entries: Electron.MenuItemConstructorOptions[] = items.length
            ? items.map((s) => ({ label: s.name, click: () => owner.webContents.send('menu:library-skin', s.path) }))
            : [{ label: '(library is empty)', enabled: false }];
          return [
            ...entries,
            { type: 'separator' as const },
            { label: 'Import WMP skins into library…', click: send('import-skins') },
            { label: 'Open library folder', click: () => void shell.openPath(libraryDir()) },
          ];
        })(),
      },
      { label: 'Default skin', click: send('default-skin') },
      { type: 'separator' },
      {
        label: 'Always on top',
        type: 'checkbox',
        checked: bw.isAlwaysOnTop(),
        click: () => {
          const next = !bw.isAlwaysOnTop();
          allWindows().forEach((w) => w.setAlwaysOnTop(next));
          saveSettings({ alwaysOnTop: next });
        },
      },
      { label: 'Minimize', click: () => allWindows().forEach((w) => w.minimize()) },
      { label: 'Quit', click: () => app.quit() },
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
  createWindow();
});

app.on('window-all-closed', () => app.quit());
