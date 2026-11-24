// Winamp drew its visualization window from its own files when a skin had none (Winamp 3's
// default skin, MMD3…). Here that is a plain window of the player's: a title bar to drag, a
// close button, and a [data-milkdrop] region filling the rest (see SKIN_FORMAT.md, MilkDrop).
import { sk } from './ctx';

const NAME = 'wal-milkdrop';
const W = 360;
const H = 290;
const TITLE_H = 16;
let win: Window | null = null;

export const fallbackVisOpen = (): boolean => !!win && !win.closed;

export function toggleFallbackVis(): void {
  if (fallbackVisOpen()) {
    sk.window.closeWindow(NAME);
    win = null;
    return;
  }
  const at = { x: window.screenX + window.outerWidth, y: window.screenY, width: W, height: H };
  const w = sk.window.open(NAME, at, 'MilkDrop');
  if (!w) return;
  win = w;
  const d = w.document;
  d.body.replaceChildren();
  d.body.style.cssText = 'margin:0;overflow:hidden;background:#000;font:11px Arial,sans-serif;color:#ccc';
  const frame = d.createElement('div');
  frame.style.cssText = `position:absolute;inset:0;border:1px solid #555;box-sizing:border-box;background:#111`;
  const bar = d.createElement('div');
  bar.dataset.drag = '';
  bar.textContent = 'MilkDrop';
  bar.style.cssText = `position:absolute;left:0;right:0;top:0;height:${TITLE_H}px;line-height:${TITLE_H}px;padding-left:6px;background:linear-gradient(#3a3a46,#24242c);user-select:none`;
  const close = d.createElement('div');
  close.dataset.noDrag = '';
  close.textContent = '×';
  close.title = 'Close (Ctrl+Shift+K)';
  close.style.cssText = `position:absolute;right:2px;top:1px;width:14px;height:14px;line-height:13px;text-align:center;cursor:default;color:#ddd`;
  close.addEventListener('click', () => toggleFallbackVis());
  const region = d.createElement('div');
  region.dataset.milkdrop = '';
  region.dataset.noDrag = '';
  region.title = 'Click: next preset, Shift+click: previous';
  region.style.cssText = `position:absolute;left:1px;right:1px;top:${TITLE_H}px;bottom:1px;background:#000`;
  frame.append(bar, close, region);
  d.body.appendChild(frame);
  // Ctrl+Shift+K in this window closes it too.
  d.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      toggleFallbackVis();
    }
  });
  w.addEventListener('pagehide', () => {
    if (win === w) win = null;
  });
}
