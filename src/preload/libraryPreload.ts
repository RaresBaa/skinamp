// Preload for the skin library browser window: a handful of library actions, nothing else.
import { contextBridge, ipcRenderer } from 'electron';
import type { LibraryBrowserApi } from '../shared/api';

const api: LibraryBrowserApi = {
  list: () => ipcRenderer.invoke('libwin:list'),
  apply: (path) => ipcRenderer.send('libwin:apply', path),
  remove: (path) => ipcRenderer.invoke('libwin:remove', path),
  importSkins: () => ipcRenderer.send('libwin:import'),
  openFolder: () => ipcRenderer.send('libwin:open-folder'),
  onChanged: (cb) => {
    ipcRenderer.on('libwin:changed', () => cb());
  },
};

contextBridge.exposeInMainWorld('library', api);
