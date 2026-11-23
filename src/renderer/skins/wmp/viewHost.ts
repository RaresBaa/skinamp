// An OS window a skin view renders into: the main window, or an extra view window.
// Extra windows are same-origin about:blank windows opened from this renderer, so
// their DOM is driven directly from here and every view shares one player and one
// script world. The main process only positions/sizes them (by frame name).
import { getMainShell, WindowShell } from '../../shell/windowShell';

export class ViewHost {
  private closedByUs = false;
  private disposed = false;
  /** Called when the user/OS closes this window (not when we close it). */
  onClosedExternally?: () => void;

  private constructor(
    readonly win: Window,
    readonly stage: HTMLElement,
    readonly shell: WindowShell,
    /** Frame name for the main process; undefined = main window. */
    readonly target?: string,
  ) {
    if (target) {
      win.addEventListener('pagehide', () => {
        if (!this.closedByUs && !this.disposed) this.onClosedExternally?.();
      });
    }
  }

  get doc(): Document {
    return this.win.document;
  }
  get isMain(): boolean {
    return !this.target;
  }

  static main(stage: HTMLElement): ViewHost {
    return new ViewHost(window, stage, getMainShell());
  }

  /** Opens a new transparent, frameless window for a view. Resolves null if it was refused. */
  static async open(title: string): Promise<ViewHost | null> {
    const name = `view:${Math.random().toString(36).slice(2)}`;
    const w = window.open('about:blank', name);
    if (!w) return null;
    const css = new URL('styles.css', location.href).href;
    const d = w.document;
    d.open();
    d.write(
      `<!doctype html><html><head><meta charset="utf-8"><title></title>` +
        `<link rel="stylesheet" href="${css}"></head><body><div id="stage"></div></body></html>`,
    );
    d.close();
    d.title = title;
    // Drops never navigate; the window's preload turns them into the main window's drops,
    // once its listeners (removed by the write above) are back.
    w.addEventListener('dragover', (e) => e.preventDefault());
    w.addEventListener('drop', (e) => e.preventDefault());
    window.api.window.armDrops(name);
    // Element layout depends on the stylesheet: wait for it (briefly) before rendering.
    const link = d.querySelector('link');
    if (link && !link.sheet) {
      await new Promise<void>((resolve) => {
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => resolve(), { once: true });
        setTimeout(resolve, 1500);
      });
    }
    return new ViewHost(w, d.getElementById('stage')!, new WindowShell(w, name), name);
  }

  setSize(w: number, h: number): void {
    window.api.window.setSize(w, h, this.target);
  }
  setPosition(x: number, y: number): void {
    window.api.window.setPosition(x, y, this.target);
  }
  getPosition(): Promise<[number, number]> {
    return window.api.window.getPosition(this.target);
  }
  show(): void {
    window.api.window.show(this.target);
  }
  minimize(): void {
    window.api.window.minimize(this.target);
  }
  setSkipTaskbar(skip: boolean): void {
    window.api.window.setSkipTaskbar(skip, this.target);
  }

  /** Releases the window: closes extra windows, empties the main one. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.target) {
      this.shell.destroy();
      this.closedByUs = true;
      this.win.close();
    } else {
      this.stage.replaceChildren();
    }
  }
}
