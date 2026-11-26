// Ctrl+K: a small search box over the player that finds songs in the player's playlist, on
// YouTube Music and on the Navidrome server at once. Enter plays the pick, Shift+Enter queues it (see src/quicksearch/).
import { BrowserWindow, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import type { QuickResult, Track } from '../shared/api';
import { itemToTrack, type YtItem } from '../shared/ytmusic';
import { matchPlaylist } from '../shared/quickSearch';
import { playerPlaylist } from './playerQuery';
import { services } from './settings';
import { innerTube } from './ytmusic/session';
import { ndQuickSearch } from './navidrome';
import { ndSongId } from '../shared/navidrome';

export interface QuickSearchHost {
  mainWindow(): BrowserWindow | null;
}

let win: BrowserWindow | null = null;
let host: QuickSearchHost;

export function openQuickSearch(): void {
  const main = host.mainWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('qs:reset');
    win.show();
    win.focus();
    return;
  }
  // On the display the player is on, a third of the way down.
  const area = screen.getDisplayMatching(main && !main.isDestroyed() ? main.getBounds() : screen.getPrimaryDisplay().bounds).workArea;
  const width = Math.min(640, area.width - 40);
  const height = Math.min(460, area.height - 40);
  win = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height / 4),
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: 'Quick search',
    backgroundColor: '#17171c',
    webPreferences: {
      preload: join(__dirname, '../preload/quicksearchPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenu(null);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win?.show());
  // Like a menu: it goes away once something else has the focus.
  win.on('blur', () => win?.hide());
  win.on('closed', () => (win = null));
  void win.loadFile(join(__dirname, '../quicksearch/index.html'));
}

export function registerQuickSearch(h: QuickSearchHost): void {
  host = h;
  const fromWin = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!win && !win.isDestroyed() && e.sender === win.webContents;
  ipcMain.handle('qs:services', (e) => (fromWin(e) ? services() : null));
  ipcMain.handle('qs:playlist', async (e, query: unknown) => {
    if (!fromWin(e) || typeof query !== 'string' || query.length > 200) return [];
    return matchPlaylist(await playerPlaylist(), query);
  });
  ipcMain.handle('qs:youtube', async (e, query: unknown) => {
    if (!fromWin(e) || typeof query !== 'string' || !query.trim() || query.length > 200 || !services().ytMusic) return [];
    // Unfiltered, like YouTube Music's own search box: songs and music videos, in its order
    // (the Songs filter only has album tracks, which are audio only).
    const page = await innerTube().search(query.trim(), 'all');
    const seen = new Set<string>();
    const items: YtItem[] = page.sections
      .flatMap((s) => s.items)
      .filter((i) => i.videoId && !seen.has(i.videoId) && !!seen.add(i.videoId));
    return items.slice(0, 12).map((it): QuickResult => {
      const track = itemToTrack(it)!;
      const by = it.artists.map((a) => a.name).join(', ') + (it.album ? ` • ${it.album.name}` : '');
      return { source: 'youtube', track, title: it.title, subtitle: it.picture || it.kind === 'video' ? `Video • ${by}` : by, duration: it.duration, thumbnail: it.thumbnail };
    });
  });
  ipcMain.handle('qs:navidrome', async (e, query: unknown) => {
    if (!fromWin(e) || typeof query !== 'string' || !query.trim() || query.length > 200 || !services().navidrome) return [];
    return ndQuickSearch(query.trim());
  });
  // The pick goes to the player; the box closes.
  ipcMain.on('qs:choose', (e, r: unknown, queue: unknown) => {
    if (!fromWin(e) || !r || typeof r !== 'object') return;
    const res = r as QuickResult;
    const main = host.mainWindow();
    win?.hide();
    if (!main || main.isDestroyed()) return;
    if (res.source === 'playlist' && Number.isInteger(res.index)) main.webContents.send('qs:play-entry', res.index, queue === true);
    else if (res.source === 'youtube' && res.track && /^ytm:[\w-]{6,20}$/.test(res.track.url) && services().ytMusic) {
      const t = res.track;
      const clean: Track = { url: t.url, title: String(t.title).slice(0, 300), artist: String(t.artist).slice(0, 300), album: String(t.album).slice(0, 300), duration: Number(t.duration) || 0, fileName: String(t.fileName).slice(0, 300) };
      if (typeof t.art === 'string' && /^https:\/\//.test(t.art)) clean.art = t.art;
      main.webContents.send('qs:play-tracks', [clean], queue === true);
    } else if (res.source === 'navidrome' && res.track && typeof res.track.url === 'string' && ndSongId(res.track.url) && services().navidrome) {
      const t = res.track;
      // Only the server's own song address (and its ?mp3 transcode), as the main process made it.
      const url = /^media:\/\/nd\/[^/?#]+(\?mp3)?$/.test(t.url) ? t.url : '';
      if (!url) return;
      const clean: Track = { url, title: String(t.title).slice(0, 300), artist: String(t.artist).slice(0, 300), album: String(t.album).slice(0, 300), duration: Number(t.duration) || 0, fileName: String(t.fileName).slice(0, 300) };
      if (typeof t.art === 'string' && /^media:\/\/nd-art\/[^/?#]+(\?size=\d+)?$/.test(t.art)) clean.art = t.art;
      main.webContents.send('qs:play-tracks', [clean], queue === true);
    }
  });
  ipcMain.on('qs:close', (e) => fromWin(e) && win?.hide());
}
