// Per-window behaviour shared by every skin: dragging by the skin body, letting clicks
// fall through the transparent parts of a non-rectangular window, and the context menu.
// One WindowShell exists per OS window (the main window, plus one per extra skin view).

export type HitTest = (x: number, y: number) => boolean;

/** Set from devtools (or the SKINAMP_LOG run) to trace click-through decisions. */
let debugInput = false;
export function setInputDebug(on: boolean): void {
  debugInput = on;
  // Debug runs: the skin sweep (tests/sweep) asks each window where it takes clicks.
  if (on) (window as unknown as { skinampHitTest: (target: string | null, x: number, y: number) => boolean | null }).skinampHitTest = (target, x, y) => shells.get(target)?.hitTestAt(x, y) ?? null;
}

export class WindowShell {
  private hitTest: HitTest = () => true;
  private ignoring = false;
  private captured = 0;
  private lastX = -1;
  private lastY = -1;
  private offs: (() => void)[] = [];
  /** Called with the final window position after the user drags it. */
  onMoved?: (x: number, y: number) => void;
  /**
   * Content that hit-tests itself (a native skin's iframe) sets this: it receives probed
   * pointer positions and answers through reportSolid().
   */
  externalProbe?: (x: number, y: number) => void;

  /** `target` is the view-window name, or undefined for the main window. */
  constructor(readonly win: Window, readonly target?: string) {
    shells.set(target ?? null, this);
    const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
      win.addEventListener(type, fn as EventListener);
      this.offs.push(() => win.removeEventListener(type, fn as EventListener));
    };
    // While solid, normal mousemoves decide when to become click-through. While
    // click-through the page gets no events at all; the main process polls the cursor
    // and calls probe() instead. (Don't react to mouseleave: turning click-through on
    // itself makes Chromium report a leave, which used to flip it straight back off.)
    on('mousemove', (e) => {
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.update();
    });
    on('contextmenu', (e) => {
      e.preventDefault();
      window.api.showContextMenu(this.target);
    });
  }

  /** Whether a press at (x, y) would reach the skin rather than fall through the window. */
  hitTestAt(x: number, y: number): boolean {
    return this.hitTest(x, y);
  }

  setHitTest(fn: HitTest): void {
    this.hitTest = fn;
    this.update();
  }

  /** Pointer position polled by the main process while this window is click-through. */
  probe(x: number, y: number): void {
    if (debugInput) {
      const el = this.win.document.elementFromPoint(x, y);
      console.debug('[shell] probe', x, y, 'ignoring', this.ignoring, 'hit', this.hitTest(x, y), 'at', el ? `${el.tagName}.${el.className}` : 'nothing');
    }
    if (!this.ignoring) return;
    this.lastX = x;
    this.lastY = y;
    if (this.externalProbe) this.externalProbe(x, y);
    else this.update();
  }

  private setIgnore(ignore: boolean): void {
    if (debugInput) console.debug('[shell] click-through', ignore, this.target ?? 'main');
    this.ignoring = ignore;
    window.api.window.setClickThrough(ignore, this.target);
  }

  private update(): void {
    if (this.lastX < 0) return;
    const solid = this.captured > 0 || this.hitTest(this.lastX, this.lastY);
    if (solid === !this.ignoring) return;
    this.setIgnore(!solid);
  }

  /**
   * For content that tracks the pointer itself (a native skin's iframe receives the mouse
   * events, so this window's mousemove never fires): apply its verdict right away.
   */
  reportSolid(solid: boolean): void {
    if (this.captured) return;
    if (solid === !this.ignoring) return;
    this.setIgnore(!solid);
  }

  /** Keeps the window solid (e.g. while dragging or resizing). Returns a release function. */
  capture(): () => void {
    this.captured++;
    if (this.ignoring) this.setIgnore(false);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.captured--;
    };
  }

  /** Call from a mousedown handler on any "background" part of a skin. */
  startDrag(e: MouseEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const release = this.capture();
    const offX = e.clientX;
    const offY = e.clientY;
    let pending: [number, number] | null = null;
    let last: [number, number] | null = null;
    let raf = 0;
    const win = this.win;

    const move = (ev: MouseEvent) => {
      pending = [ev.screenX - offX, ev.screenY - offY];
      if (!raf) {
        raf = win.requestAnimationFrame(() => {
          raf = 0;
          if (pending) {
            window.api.window.setPosition(pending[0], pending[1], this.target);
            last = pending;
          }
          pending = null;
        });
      }
    };
    const up = () => {
      release();
      win.removeEventListener('mousemove', move);
      win.removeEventListener('mouseup', up);
      const final = pending ?? last;
      if (final) {
        window.api.window.setPosition(final[0], final[1], this.target);
        this.onMoved?.(final[0], final[1]);
      }
    };
    win.addEventListener('mousemove', move);
    win.addEventListener('mouseup', up);
  }

  destroy(): void {
    this.offs.forEach((off) => off());
    this.offs = [];
    if (shells.get(this.target ?? null) === this) shells.delete(this.target ?? null);
  }
}

/** Shells by window name (null = main window), for routing probed pointer positions. */
const shells = new Map<string | null, WindowShell>();
let mainShell: WindowShell | undefined;

export function initWindowShell(): WindowShell {
  if (!mainShell) {
    mainShell = new WindowShell(window);
    window.api.onPointer((target, x, y) => shells.get(target)?.probe(x, y));
  }
  return mainShell;
}

export function getMainShell(): WindowShell {
  return initWindowShell();
}

/** Main-window helpers used by the built-in skin. */
export function setHitTest(fn: HitTest): void {
  getMainShell().setHitTest(fn);
}
export function startWindowDrag(e: MouseEvent): void {
  getMainShell().startDrag(e);
}

/** Default hit test: anything that isn't the empty page counts as solid. */
export function elementHitTest(root: Element): HitTest {
  return (x, y) => {
    const doc = root.ownerDocument;
    const el = doc.elementFromPoint(x, y);
    return !!el && el !== doc.body && el !== doc.documentElement && root.contains(el) && el !== root;
  };
}
