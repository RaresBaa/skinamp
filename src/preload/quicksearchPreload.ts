// Preload for the Ctrl+K quick search window: search and "play this", nothing else.
import { contextBridge, ipcRenderer } from 'electron';
import type { QuickSearchApi } from '../shared/api';

const api: QuickSearchApi = {
  services: () => ipcRenderer.invoke('qs:services'),
  playlist: (query) => ipcRenderer.invoke('qs:playlist', query),
  youtube: (query) => ipcRenderer.invoke('qs:youtube', query),
  navidrome: (query) => ipcRenderer.invoke('qs:navidrome', query),
  choose: (r, queue) => ipcRenderer.send('qs:choose', r, queue),
  close: () => ipcRenderer.send('qs:close'),
  onReset: (cb) => {
    ipcRenderer.on('qs:reset', () => cb());
  },
};

contextBridge.exposeInMainWorld('qs', api);
