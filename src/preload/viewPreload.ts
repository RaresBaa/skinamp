import { ipcRenderer, webUtils } from 'electron';

// Preload for extra skin view windows. The main window's renderer drives them, so they need no
// API: this only turns file drops into paths (which needs the isolated world) for the main window.

function onDragOver(e: DragEvent): void {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
}

function onDrop(e: DragEvent): void {
  e.preventDefault();
  const paths = Array.from(e.dataTransfer?.files ?? [])
    .map((f) => webUtils.getPathForFile(f))
    .filter(Boolean);
  if (paths.length) ipcRenderer.send('view:dropped', paths);
}

// The renderer's document.open/write removes every listener, so it re-arms them via 'view:arm'.
// Adding the same functions twice is a no-op.
function arm(): void {
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('drop', onDrop);
}
arm();
ipcRenderer.on('view:arm', arm);
