// The player's own video and MilkDrop windows, for right-click → Video window / MilkDrop in
// skins drawn by this renderer (the built-in skin and WMP skins) that have no such window of
// their own. Native skins get the same from the skin SDK (skinamp.video / skinamp.milkdrop).
// Each is a plain extra window: a title bar to drag, a close button and a canvas.
import type { PlayerCore } from '../core/player';
import type { Milkdrop } from '../skins/html/milkdrop';
import { loadMilkdrop } from '../skins/html/milkdropLoader';
import { drawSubtitle } from '../skins/wmp/elements';
import { ViewHost } from '../skins/wmp/viewHost';

const TITLE_H = 18;

/** The open ones, so a second one goes below the first instead of on top of it. */
const openWindows = new Set<PlayerWindow>();

abstract class PlayerWindow {
  private host: ViewHost | null = null;
  /** Where it was put (screen coordinates; dragging it doesn't update this). */
  private placed: [number, number, number, number] | null = null;
  private opening = false;
  private raf = 0;
  protected canvas: HTMLCanvasElement | null = null;

  constructor(
    protected readonly core: PlayerCore,
    private readonly title: string,
    private readonly size: [number, number],
    private readonly hint: string,
  ) {}

  get isOpen(): boolean {
    return !!this.host;
  }

  async toggle(): Promise<void> {
    if (this.host) return this.close();
    if (this.opening) return;
    this.opening = true;
    try {
      await this.open();
    } finally {
      this.opening = false;
    }
  }

  private async open(): Promise<void> {
    const host = await ViewHost.open(`Skinamp - ${this.title}`);
    if (!host) return;
    this.host = host;
    host.onClosedExternally = () => this.forget();
    const d = host.doc;
    const frame = d.createElement('div');
    frame.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;border:1px solid #555;background:#111;color:#ddd;font:12px system-ui,sans-serif';
    const bar = d.createElement('div');
    bar.style.cssText = `flex:none;height:${TITLE_H}px;display:flex;align-items:center;padding:0 2px 0 8px;background:linear-gradient(#3a3a46,#24242c);user-select:none;cursor:default`;
    const label = d.createElement('span');
    label.textContent = this.title;
    label.style.flex = '1';
    const close = d.createElement('button');
    close.textContent = '×';
    close.title = 'Close';
    close.style.cssText = 'font:inherit;font-size:14px;line-height:1;color:inherit;background:none;border:0;cursor:pointer;padding:0 5px';
    close.onclick = () => this.close();
    bar.append(label, close);
    bar.addEventListener('mousedown', (e) => {
      if (e.target !== close) host.shell.startDrag(e);
    });
    const canvas = d.createElement('canvas');
    canvas.title = this.hint;
    canvas.style.cssText = 'flex:1;min-height:0;width:100%;display:block;background:#000';
    this.canvas = canvas;
    this.attach(canvas);
    frame.append(bar, canvas);
    host.stage.replaceChildren(frame);
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close();
    });
    host.shell.setHitTest(() => true);
    // To the right of the main window, below another of these when one is open there.
    const [mx, my] = await window.api.window.getPosition();
    let x = mx + Math.max(200, window.innerWidth) + 8;
    let y = my;
    for (const o of openWindows) {
      const p = o.placed;
      if (p && p[0] === x && p[1] + p[3] > y) y = p[1] + p[3];
    }
    this.placed = [x, y, this.size[0], this.size[1]];
    openWindows.add(this);
    host.setSize(this.size[0], this.size[1]);
    host.setPosition(x, y);
    host.show();
    const loop = () => {
      this.raf = host.win.requestAnimationFrame(loop);
      const c = this.canvas;
      if (!c) return;
      const dpr = host.win.devicePixelRatio || 1;
      const w = Math.max(1, Math.round(c.clientWidth * dpr));
      const h = Math.max(1, Math.round(c.clientHeight * dpr));
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      this.draw(c.getContext('2d')!, w, h);
    };
    this.raf = host.win.requestAnimationFrame(loop);
  }

  /** Event handlers on the canvas. */
  protected abstract attach(canvas: HTMLCanvasElement): void;
  /** One frame into the canvas (w × h device pixels). */
  protected abstract draw(g: CanvasRenderingContext2D, w: number, h: number): void;
  /** Frees what the window held. */
  protected release(): void {}

  private forget(): void {
    openWindows.delete(this);
    this.placed = null;
    this.host?.win.cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas = null;
    this.release();
    this.host = null;
  }

  close(): void {
    const h = this.host;
    this.forget();
    h?.dispose();
  }
}

/** The picture of the playing track (local video, YouTube Music video), letterboxed. */
export class PlayerVideoWindow extends PlayerWindow {
  constructor(core: PlayerCore) {
    super(core, 'Video', [480, 290], 'Double-click: fullscreen');
  }

  protected attach(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('dblclick', () => this.core.requestFullscreen(true));
  }

  protected draw(g: CanvasRenderingContext2D, w: number, h: number): void {
    const m = this.core.media;
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    if (!m.videoWidth || !m.videoHeight) return;
    const s = Math.min(w / m.videoWidth, h / m.videoHeight);
    const dw = m.videoWidth * s;
    const dh = m.videoHeight * s;
    g.drawImage(m, (w - dw) / 2, (h - dh) / 2, dw, dh);
    // The picture is copied, so the <video>'s own subtitle rendering isn't: draw them here.
    const sub = this.core.subtitleText;
    if (sub) drawSubtitle(g, sub, w, h);
  }
}

/** MilkDrop presets (Butterchurn) driven by the playing audio. Click: next, Shift+click: back. */
export class PlayerMilkdropWindow extends PlayerWindow {
  private md: Milkdrop | null = null;
  private state: 'none' | 'loading' | 'failed' = 'none';
  private wave = new Uint8Array(0);
  private offTrack: (() => void) | null = null;
  /** Frames keep coming until then even when nothing plays (a preset blending in). */
  private until = 0;
  private drawnSize = '';

  constructor(core: PlayerCore) {
    super(core, 'MilkDrop', [400, 320], 'Click: next preset, Shift+click: previous');
  }

  protected attach(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('click', (e) => {
      if (e.shiftKey) this.md?.previous();
      else this.md?.next();
      this.until = performance.now() + 2000;
    });
    this.offTrack = this.core.on('track', () => {
      const t = this.core.current;
      if (t) this.md?.title(t.title || t.fileName || '');
    });
  }

  protected draw(g: CanvasRenderingContext2D, w: number, h: number): void {
    if (!this.md) {
      g.fillStyle = '#000';
      g.fillRect(0, 0, w, h);
      if (this.state === 'failed') {
        g.fillStyle = '#aaa';
        g.font = `${Math.round(12 * (w / Math.max(1, this.canvas?.clientWidth ?? w)))}px system-ui,sans-serif`;
        g.textAlign = 'center';
        g.fillText('MilkDrop needs WebGL 2, which is not available here', w / 2, h / 2);
      }
      if (this.state === 'none') this.load(w, h);
      return;
    }
    const core = this.core;
    // Nothing plays: the picture stands still (its last frame) instead of animating to silence.
    const size = `${w}x${h}`;
    if (!core.isPlaying && this.drawnSize === size && performance.now() > this.until) return;
    this.drawnSize = size;
    if (this.wave.length !== core.analyserBins * 2) this.wave = new Uint8Array(core.analyserBins * 2);
    const bmp = this.md.frame(core.waveform(this.wave) ? this.wave : null);
    if (bmp.width !== w || bmp.height !== h) this.md.resize(w, h);
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close();
  }

  private load(w: number, h: number): void {
    this.state = 'loading';
    loadMilkdrop().then(
      (mod) => {
        if (this.state !== 'loading' || !this.isOpen) return void (this.state = 'none');
        try {
          this.md = mod.createMilkdrop(w, h);
          this.state = 'none';
          const t = this.core.current;
          if (t) this.md.title(t.title || t.fileName || '');
        } catch (err) {
          console.warn('[milkdrop] no WebGL 2', err);
          this.state = 'failed';
        }
      },
      (err) => {
        console.warn('[milkdrop] failed to load', err);
        this.state = 'failed';
      },
    );
  }

  protected override release(): void {
    this.md?.dispose();
    this.md = null;
    this.drawnSize = '';
    if (this.state === 'loading') this.state = 'none';
    this.offTrack?.();
    this.offTrack = null;
  }
}
