import { ipcRenderer, webUtils } from 'electron';

// Preload for extra skin view windows (playlist, EQ… opened by WMP skins). These windows are
// filled and driven by the main window's renderer, so they need no API of their own: this only
// turns file drops into paths (which takes this isolated world) and hands them to the main
// process, which passes them to the main window's drop handling.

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

// The renderer fills the window with document.open/write, which removes every event listener
// (ours too), then asks for them back through the main process ('view:arm'). Adding the same
// functions twice is a no-op.
function arm(): void {
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('drop', onDrop);
}
arm();
ipcRenderer.on('view:arm', arm);
