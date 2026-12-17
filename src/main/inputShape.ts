import type { BrowserWindow, Rectangle } from 'electron';

/**
 * Linux: click-through by window shape instead of setIgnoreMouseEvents.
 *
 * Under XWayland, X11 clients only see the pointer while it's over an X11 window, so a window
 * that ignores the mouse never learns the cursor came back and stays unclickable. Instead the
 * X11 shape is kept to the painted pixels and clicks elsewhere fall through. The shape is rebuilt
 * from captured frames a few times a second, so an outline change is clipped for at most that long.
 */
export const shapeClickThrough = process.platform === 'linux';

const REFRESH_MS = 200;

interface Tracker {
  timer: NodeJS.Timeout;
  key: string;
  busy: boolean;
}
const trackers = new Map<BrowserWindow, Tracker>();

/** Starts keeping `bw`'s shape to its painted pixels (no-op if already tracked). */
export function trackShape(bw: BrowserWindow): void {
  if (trackers.has(bw) || bw.isDestroyed()) return;
  const t: Tracker = { key: '', busy: false, timer: setInterval(() => void refresh(bw, t), REFRESH_MS) };
  trackers.set(bw, t);
  bw.once('closed', () => {
    clearInterval(t.timer);
    trackers.delete(bw);
  });
  void refresh(bw, t);
}

async function refresh(bw: BrowserWindow, t: Tracker): Promise<void> {
  if (t.busy || bw.isDestroyed() || !bw.isVisible() || bw.isMinimized()) return;
  t.busy = true;
  try {
    const img = await bw.webContents.capturePage();
    if (bw.isDestroyed() || img.isEmpty()) return;
    const { width, height } = img.getSize();
    const [cw, ch] = bw.getContentSize();
    const rects = paintedRects(img.toBitmap(), width, height, cw / width, ch / height);
    // An empty list would make the window rectangular again, so keep the previous shape.
    if (!rects.length) return;
    const key = rects.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join(';');
    if (key === t.key) return;
    t.key = key;
    bw.setShape(rects);
  } catch {
    // Window closing mid-capture; the next tick (if any) retries.
  } finally {
    t.busy = false;
  }
}

/**
 * Rectangles covering the pixels with any alpha in a BGRA bitmap, in window coordinates
 * (sx/sy scale device pixels to DIPs). Runs of painted pixels per row, merged with the run
 * directly above when it spans the same columns.
 */
export function paintedRects(bmp: Uint8Array, w: number, h: number, sx = 1, sy = 1): Rectangle[] {
  const done: { x0: number; x1: number; y0: number; y1: number }[] = [];
  let open = new Map<string, { x0: number; x1: number; y0: number; y1: number }>();
  for (let y = 0; y < h; y++) {
    const next = new Map<string, { x0: number; x1: number; y0: number; y1: number }>();
    const row = y * w * 4;
    let x = 0;
    while (x < w) {
      while (x < w && bmp[row + x * 4 + 3] === 0) x++;
      if (x >= w) break;
      const x0 = x;
      while (x < w && bmp[row + x * 4 + 3] !== 0) x++;
      const k = `${x0},${x}`;
      const prev = open.get(k);
      if (prev) {
        prev.y1 = y + 1;
        open.delete(k);
        next.set(k, prev);
      } else next.set(k, { x0, x1: x, y0: y, y1: y + 1 });
    }
    done.push(...open.values());
    open = next;
  }
  done.push(...open.values());
  return done.map((r) => {
    const x = Math.floor(r.x0 * sx);
    const y = Math.floor(r.y0 * sy);
    return { x, y, width: Math.ceil(r.x1 * sx) - x, height: Math.ceil(r.y1 * sy) - y };
  });
}
