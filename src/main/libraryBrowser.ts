// The skin library browser: a normal (framed) window listing the library's skins with
// their previews. Picking one asks the main window to load it, through the same path as
// the context menu's Skins submenu.
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import type { LibraryEntry, SkinFile } from '../shared/api';
import { MANIFEST_FILE, SKIN_EXTENSION, validateManifest } from '../shared/skinFormat';
import { loadSettings, onSettingsChanged } from './settings';

export interface LibraryHost {
  mainWindow(): BrowserWindow | null;
  libraryDir(): string;
  listLibrary(): { name: string; path: string }[];
  isInLibrary(path: string): boolean;
  /** Reads a skin file if its extension is one the player imports (a .skinamp too). */
  readSkinFile(path: string): Promise<SkinFile | null>;
  /** Writes a .skinamp package into the library; returns its path. */
  saveToLibrary(fileName: string, bytes: Uint8Array): Promise<string>;
}

const PREVIEW_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const MAX_PREVIEW = 4 * 1024 * 1024;

/** Reads only skin.json and the preview out of a package. Cached by path + size + mtime. */
const cache = new Map<string, { key: string; entry: LibraryEntry }>();
async function describe(name: string, path: string): Promise<LibraryEntry> {
  let key = '';
  try {
    const st = statSync(path);
    key = `${st.size}:${st.mtimeMs}`;
  } catch {
    /* gone: described as broken below */
  }
  const hit = cache.get(path);
  if (hit && hit.key === key) return hit.entry;
  const entry: LibraryEntry = { name, path, kind: 'native', broken: true };
  try {
    const bytes = new Uint8Array(await readFile(path));
    const m = validateManifest(JSON.parse(strFromU8(unzipSync(bytes, { filter: (f) => f.name === MANIFEST_FILE })[MANIFEST_FILE])));
    Object.assign(entry, {
      name: m.name || name,
      broken: false,
      kind: ({ wmz: 'wmp', wsz: 'winamp', wal: 'winamp', kjofol: 'kjofol', vlt: 'vlc' } as const)[m.source?.type ?? ''] ?? 'native',
      author: m.author,
      description: m.description,
    });
    const ext = m.preview?.split('.').pop()?.toLowerCase() ?? '';
    if (m.preview && PREVIEW_TYPES[ext]) {
      const img = unzipSync(bytes, { filter: (f) => f.name === m.preview && f.originalSize <= MAX_PREVIEW })[m.preview];
      if (img) entry.preview = `data:${PREVIEW_TYPES[ext]};base64,${Buffer.from(img).toString('base64')}`;
    }
  } catch {
    /* not a readable package: still listed, so it can be deleted */
  }
  cache.set(path, { key, entry });
  return entry;
}

let browser: BrowserWindow | null = null;

export function openLibraryBrowser(): void {
  if (browser && !browser.isDestroyed()) {
    if (browser.isMinimized()) browser.restore();
    browser.focus();
    return;
  }
  browser = new BrowserWindow({
    width: 760,
    height: 560,
    minWidth: 420,
    minHeight: 320,
    title: 'Skin Library',
    backgroundColor: '#16171c',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/libraryPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  browser.setMenu(null);
  browser.webContents.on('will-navigate', (e) => e.preventDefault());
  browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  browser.once('ready-to-show', () => browser?.show());
  browser.on('closed', () => (browser = null));
  void browser.loadFile(join(__dirname, '../library/index.html'));
}

export function notifyLibraryChanged(): void {
  if (browser && !browser.isDestroyed()) browser.webContents.send('libwin:changed');
}

export function registerLibraryBrowser(host: LibraryHost): void {
  const fromBrowser = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    !!browser && !browser.isDestroyed() && e.sender === browser.webContents;

  let lastSkin = loadSettings().lastSkinPath;
  onSettingsChanged((s) => {
    if (s.lastSkinPath === lastSkin) return;
    lastSkin = s.lastSkinPath;
    notifyLibraryChanged();
  });

  ipcMain.handle('libwin:list', async (e) => {
    if (!fromBrowser(e)) return null;
    const items = host.listLibrary();
    const live = new Set(items.map((i) => i.path));
    for (const p of cache.keys()) if (!live.has(p)) cache.delete(p);
    return { entries: await Promise.all(items.map((i) => describe(i.name, i.path))), current: loadSettings().lastSkinPath ?? null };
  });

  ipcMain.on('libwin:apply', (e, path: unknown) => {
    const main = host.mainWindow();
    if (!fromBrowser(e) || !main) return;
    if (path === null) main.webContents.send('menu:action', 'default-skin');
    else if (typeof path === 'string' && host.isInLibrary(path)) main.webContents.send('menu:library-skin', path);
  });

  ipcMain.handle('libwin:remove', async (e, path: unknown) => {
    if (!fromBrowser(e) || typeof path !== 'string' || !host.isInLibrary(path) || !browser) return false;
    const name = cache.get(path)?.entry.name ?? path;
    const { response } = await dialog.showMessageBox(browser, {
      type: 'question',
      buttons: ['Move to Recycle Bin', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Remove "${name}" from the library?`,
      detail: 'The .skinamp file goes to the Recycle Bin / Trash. The original skin file is not touched.',
    });
    if (response !== 0) return false;
    try {
      await shell.trashItem(path);
    } catch (err) {
      await dialog.showMessageBox(browser, { type: 'error', message: 'Could not remove the skin', detail: String(err) });
      return false;
    }
    cache.delete(path);
    notifyLibraryChanged();
    return true;
  });

  ipcMain.on('libwin:import', (e) => {
    const main = host.mainWindow();
    if (fromBrowser(e) && main) main.webContents.send('menu:action', 'import-skins');
  });

  // Files dropped on the window: .skinamp packages are copied in as they are, everything else
  // goes to the player, which converts it like the import dialog does.
  ipcMain.on('libwin:drop', async (e, paths: unknown) => {
    const main = host.mainWindow();
    if (!fromBrowser(e) || !main || !Array.isArray(paths)) return;
    const convert: SkinFile[] = [];
    const bad: string[] = [];
    let copied = 0;
    for (const p of paths.slice(0, 500)) {
      if (typeof p !== 'string') continue;
      const file = await host.readSkinFile(p);
      if (!file) {
        bad.push(p);
        continue;
      }
      if (extname(p).toLowerCase() !== `.${SKIN_EXTENSION}`) {
        convert.push(file);
        continue;
      }
      try {
        validateManifest(JSON.parse(strFromU8(unzipSync(file.bytes, { filter: (f) => f.name === MANIFEST_FILE })[MANIFEST_FILE])));
        await host.saveToLibrary(file.name, file.bytes);
        copied++;
      } catch {
        bad.push(p);
      }
    }
    if (copied) notifyLibraryChanged();
    if (convert.length && !main.isDestroyed()) main.webContents.send('skin:import-files', convert);
    if (bad.length && browser && !browser.isDestroyed()) {
      await dialog.showMessageBox(browser, {
        type: 'warning',
        message: bad.length === 1 ? 'That file is not a skin the player can import' : `${bad.length} files are not skins the player can import`,
        detail: `${bad.slice(0, 10).join('\n')}\n\nSkins: .skinamp, .wmz, .wsz, .wal, .vlt, .kjofol (or a K-Jöfol .zip or .tar.gz / .tar.bz2).`,
      });
    }
  });

  ipcMain.on('libwin:open-folder', (e) => {
    if (fromBrowser(e)) void shell.openPath(host.libraryDir());
  });
}
