// Questions the main process asks the player's renderer, which owns the playlist.
import { ipcMain, type BrowserWindow } from 'electron';
import type { Track } from '../shared/api';

let nextId = 0;
const pending = new Map<number, (tracks: Track[]) => void>();
let mainWindow: () => BrowserWindow | null = () => null;

export function registerPlayerQuery(main: () => BrowserWindow | null): void {
  mainWindow = main;
  ipcMain.on('player:playlist', (e, id: unknown, tracks: unknown) => {
    const done = typeof id === 'number' ? pending.get(id) : undefined;
    if (!done || e.sender !== mainWindow()?.webContents) return;
    pending.delete(id as number);
    done(Array.isArray(tracks) ? (tracks as Track[]).slice(0, 20000) : []);
  });
}

/** The player's playlist as it is now ([] when there's no player, or it doesn't answer in time). */
export function playerPlaylist(): Promise<Track[]> {
  const w = mainWindow();
  if (!w || w.isDestroyed()) return Promise.resolve([]);
  const id = ++nextId;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    w.webContents.send('player:playlist-request', id);
    setTimeout(() => {
      if (pending.delete(id)) resolve([]);
    }, 3000);
  });
}
