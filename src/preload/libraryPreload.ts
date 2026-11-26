// Preload for the skin library browser window: a handful of library actions, nothing else.
import { contextBridge, ipcRenderer, webUtils } from 'electron';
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

// Skin files dropped on the window go into the library (handled here, in the isolated world,
// so the page never gets to name paths itself).
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const paths = Array.from(e.dataTransfer?.files ?? [])
    .map((f) => webUtils.getPathForFile(f))
    .filter(Boolean);
  if (paths.length) ipcRenderer.send('libwin:drop', paths);
});

contextBridge.exposeInMainWorld('library', api);
