// Objects that draw live data: the visualizer (<vis>), the equalizer curve (<eqvis>), the
// playlist (<playlisteditor>, or a component / windowholder holding the playlist), and the
// windows Winamp fills with its own components: video and the Media Library.
import { bitmap, bool, cssColor, dispatch, formatTime, num, paint, sk, state, uiHooks } from './ctx';
import { GuiObj, Group } from './gui';
import { containers, type Container } from './windows';
import { moveBlock } from './order';

// ───── visualizer ─────

export class Vis extends GuiObj {
  static override makiClass = 'Vis';
  private canvas: HTMLCanvasElement;
  private g: CanvasRenderingContext2D;
  mode = 1;
  private bars: number[] = [];
  private peaks: number[] = [];
  private wave: number[] = [];
  private subscribed = 0;
  private offs: (() => void)[] = [];
  /** A 1-pixel-wide column of the band colours, bottom to top, that bars are cut from. */
  private strip = document.createElement('canvas');
  private stripKey = '';
  constructor() {
    super();
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
    this.el.appendChild(this.canvas);
    this.g = this.canvas.getContext('2d')!;
  }
  override setXml(key: string, value: string): boolean {
    if (key === 'mode') {
      this.mode = num(value, 1);
      this.a.mode = value;
      return true;
    }
    if (/^(colorband\d+|colorbandpeak|colorallbands|colorosc\d+|colorallosc|coloring|peaks|peakfalloff|falloff|bandwidth|oscstyle|fliph|flipv|realtime|others|gammagroup)$/.test(key)) {
      this.a[key] = value;
      return true;
    }
    return super.setXml(key, value);
  }
  private bandCount(): number {
    const wide = (this.a.bandwidth ?? '').toLowerCase() === 'wide';
    return Math.max(4, Math.min(96, Math.floor(this.W / (wide ? 4 : 2))));
  }
  override draw(): void {
    this.canvas.width = Math.max(1, this.W);
    this.canvas.height = Math.max(1, this.H);
    this.subscribe();
  }
  private subscribe(): void {
    const n = this.bandCount();
    if (this.subscribed === n) return;
    this.subscribed = n;
    this.offs.forEach((off) => off());
    this.offs = [];
    this.offs.push(sk.spectrum(n, (bands) => {
      if (this.mode !== 1) return;
      this.bars = bands;
      this.render();
    }));
    this.offs.push(sk.waveform(Math.max(8, Math.min(512, this.W)), (s) => {
      if (this.mode !== 2) return;
      this.wave = s;
      this.render();
    }));
  }
  private color(prefix: string, i: number, n: number, d: string): string {
    const all = this.a[prefix === 'colorband' ? 'colorallbands' : 'colorallosc'];
    if (all) return cssColor(all, d);
    return cssColor(this.a[`${prefix}${Math.max(1, Math.min(n, i))}`], d);
  }
  /** colorband1 is the bottom of a bar, colorband16 its top. */
  private bandStrip(H: number): HTMLCanvasElement {
    const bands = Array.from({ length: 16 }, (_, i) => this.color('colorband', i + 1, 16, '#3c3'));
    const key = `${H}|${bands.join()}`;
    if (key !== this.stripKey) {
      this.stripKey = key;
      this.strip.width = 1;
      this.strip.height = Math.max(1, H);
      const sg = this.strip.getContext('2d')!;
      // Row y from the bottom (drawn at H - 1 - y) takes band ceil((y + 1) / H * 16).
      for (let y = 0; y < H; y++) {
        sg.fillStyle = bands[Math.ceil(((y + 1) / H) * 16) - 1];
        sg.fillRect(0, H - 1 - y, 1, 1);
      }
    }
    return this.strip;
  }
  private render(): void {
    const { g, W, H } = this;
    g.clearRect(0, 0, W, H);
    if (!this.visible || state()?.playState !== 'playing') return;
    if (this.mode === 1) {
      const n = this.bars.length;
      const bw = W / n;
      const peaksOn = this.a.peaks !== '0';
      const strip = this.bandStrip(H);
      g.imageSmoothingEnabled = false;
      g.fillStyle = cssColor(this.a.colorbandpeak, '#ccc');
      // One drawImage per bar: a fillRect per pixel row (thousands a frame on a big
      // visualizer) swamped the GPU process with software GL, stalling the skin's windows.
      for (let i = 0; i < n; i++) {
        const h = Math.round(Math.min(1, this.bars[i] * 1.1) * H);
        this.peaks[i] = Math.max(h, (this.peaks[i] ?? 0) - 0.6);
        const x = Math.floor(i * bw);
        const w = Math.max(1, Math.floor((i + 1) * bw) - x - (bw >= 3 ? 1 : 0));
        if (h > 0) g.drawImage(strip, 0, H - h, 1, h, x, H - h, w, h);
        if (peaksOn && this.peaks[i] > 1) g.fillRect(x, H - Math.round(this.peaks[i]), w, 1);
      }
    } else if (this.mode === 2) {
      const s = this.wave;
      g.strokeStyle = this.color('colorosc', 1, 5, '#fff');
      g.beginPath();
      for (let i = 0; i < s.length; i++) {
        const x = (i / Math.max(1, s.length - 1)) * W;
        const y = H / 2 - s[i] * (H / 2);
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
      g.stroke();
    }
  }
  protected override click(): void {
    this.m_nextmode();
  }
  m_setmode(m: number) { this.mode = m; this.render(); }
  m_getmode() { return this.mode; }
  m_nextmode() {
    this.mode = (this.mode + 1) % 3;
    this.render();
  }
  m_setrealtime() {}
  m_getrealtime() { return true; }
}

// ───── equalizer curve ─────

export class EqVis extends GuiObj {
  static override makiClass = 'EqVis';
  private canvas: HTMLCanvasElement;
  constructor() {
    super();
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%';
    this.el.appendChild(this.canvas);
  }
  override setXml(key: string, value: string): boolean {
    if (/^(colortop|colormiddle|colorbottom|colorpreamp|colors|preamp)$/.test(key)) {
      this.a[key] = value;
      this.draw();
      return true;
    }
    return super.setXml(key, value);
  }
  override draw(): void {
    const W = Math.max(1, this.W);
    const H = Math.max(1, this.H);
    this.canvas.width = W;
    this.canvas.height = H;
    const g = this.canvas.getContext('2d')!;
    const eq = state()?.eq;
    if (!eq) return;
    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, cssColor(this.a.colortop, '#f33'));
    grad.addColorStop(0.5, cssColor(this.a.colormiddle, '#ff3'));
    grad.addColorStop(1, cssColor(this.a.colorbottom, '#3f3'));
    const yOf = (db: number) => ((14 - db) / 28) * (H - 1);
    if (this.a.preamp !== '0') {
      g.fillStyle = cssColor(this.a.colorpreamp, '#888');
      g.fillRect(0, Math.round(yOf(eq.preamp)), W, 1);
    }
    g.strokeStyle = grad;
    g.beginPath();
    eq.gains.forEach((db, i) => {
      const x = (i / 9) * (W - 1);
      if (i) g.lineTo(x, yOf(db));
      else g.moveTo(x, yOf(db));
    });
    g.stroke();
  }
}

// ───── playlist ─────

/** The playlist's colours: the skin's wasabi.list.* <color>s, else Winamp's defaults. */
function listColors() {
  const c = (id: string, d: string) => cssColor(id, d);
  return {
    fg: c('wasabi.list.text', '#00ff00'),
    bg: c('wasabi.list.background', '#000000'),
    current: c('wasabi.list.text.current', c('pledit.currenttext', '#ffffff')),
    selBg: c('wasabi.list.text.selected.background', c('wasabi.list.item.selected', '#0000c6')),
    selFg: c('wasabi.list.text.selected', '#ffffff'),
  };
}

const views: PlaylistView[] = [];
/** Every playlist the skin shows (for the playlist menus' selection commands). */
export const playlistViews = (): readonly PlaylistView[] => views;

export class PlaylistView extends GuiObj {
  static override makiClass = 'GuiObject';
  private list: HTMLDivElement;
  private selected = new Set<number>();
  private anchor = -1;
  constructor() {
    super();
    views.push(this);
    this.interactive = true;
    this.list = document.createElement('div');
    this.list.className = 'wal-list';
    this.list.style.cssText = 'position:absolute;left:0;top:0;right:0;bottom:0;overflow-y:auto;font:11px Arial,sans-serif;line-height:14px';
    this.el.appendChild(this.list);
    this.el.tabIndex = 0;
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' && this.selected.size) {
        this.removeSelected();
      } else if (e.key === 'Enter' && this.selected.size) {
        sk.player.playIndex(Math.min(...this.selected));
      } else if (e.ctrlKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        this.selectAll();
      } else return;
      e.stopPropagation();
    });
  }

  // ───── selection (also the playlist menus' commands) ─────
  isShown(): boolean {
    return this.el.isConnected && !!this.el.getClientRects().length && this.el.ownerDocument.defaultView?.getComputedStyle(this.el).visibility !== 'hidden';
  }
  private count(): number {
    return state()?.playlist.length ?? 0;
  }
  selectedCount(): number {
    return this.selected.size;
  }
  selectAll(): void {
    this.selected = new Set([...Array(this.count()).keys()]);
    this.update();
  }
  selectNone(): void {
    this.selected.clear();
    this.update();
  }
  invertSelection(): void {
    this.selected = new Set([...Array(this.count()).keys()].filter((i) => !this.selected.has(i)));
    this.update();
  }
  removeSelected(): void {
    if (!this.selected.size) return;
    sk.playlist.remove([...this.selected]);
    this.selected.clear();
  }
  cropSelected(): void {
    if (!this.selected.size) return;
    sk.playlist.remove([...Array(this.count()).keys()].filter((i) => !this.selected.has(i)));
    this.selected.clear();
  }

  /**
   * Dragging selected rows moves them, as in Winamp: the block follows the mouse row by row
   * (the playlist is reordered as it goes).
   */
  private dragRows(from: number): void {
    const doc = this.el.ownerDocument;
    let at = from;
    let moved = false;
    const rowAt = (y: number): number => {
      const rows = [...this.list.children] as HTMLElement[];
      if (!rows.length) return -1;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i].getBoundingClientRect();
        if (y < r.bottom) return i;
      }
      return rows.length - 1;
    };
    const move = (ev: MouseEvent) => {
      const to = rowAt(ev.clientY);
      if (to < 0 || to === at) return;
      const n = this.count();
      const sel = [...this.selected].sort((a, b) => a - b);
      // How far the block can go: not past either end.
      const d = Math.max(-sel[0], Math.min(n - 1 - sel[sel.length - 1], to - at));
      if (!d) return;
      const order = moveBlock(n, this.selected, d);
      this.selected = new Set(sel.map((i) => i + d));
      at += d;
      moved = true;
      sk.playlist.reorder(order);
    };
    const up = () => {
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mouseup', up, true);
      // A click that didn't move anything selects just that row.
      if (!moved) {
        this.selected = new Set([from]);
        this.anchor = from;
        this.update();
      }
    };
    // Captured: the objects under the mouse stop their mouseups from bubbling.
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  }
  override draw(): void {
    this.update();
  }
  update(): void {
    const s = state();
    const col = listColors();
    this.list.style.background = col.bg;
    this.list.textContent = '';
    if (!s) return;
    const doc = this.el.ownerDocument;
    s.playlist.forEach((p, i) => {
      const row = doc.createElement('div');
      row.style.display = 'flex';
      const sel = this.selected.has(i);
      row.style.color = sel ? col.selFg : i === s.index ? col.current : col.fg;
      if (sel) row.style.background = col.selBg;
      const name = doc.createElement('span');
      name.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis';
      name.textContent = `${i + 1}. ${[p.artist, p.title].filter(Boolean).join(' - ') || p.fileName || p.url.split(/[\\/]/).pop()}`;
      const len = doc.createElement('span');
      len.style.paddingLeft = '6px';
      len.textContent = p.duration ? formatTime(p.duration) : '';
      row.append(name, len);
      row.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        this.el.focus();
        // A press on a selected row (without Shift / Ctrl) may start moving the selection.
        if (!e.shiftKey && !e.ctrlKey && this.selected.has(i)) {
          this.dragRows(i);
          return;
        }
        if (e.shiftKey && this.anchor >= 0) {
          this.selected.clear();
          for (let k = Math.min(this.anchor, i); k <= Math.max(this.anchor, i); k++) this.selected.add(k);
        } else if (e.ctrlKey) {
          if (this.selected.has(i)) this.selected.delete(i);
          else this.selected.add(i);
          this.anchor = i;
        } else {
          this.selected = new Set([i]);
          this.anchor = i;
        }
        this.update();
        if (!e.shiftKey && !e.ctrlKey) this.dragRows(i);
      });
      row.addEventListener('dblclick', () => sk.player.playIndex(i));
      this.list.appendChild(row);
    });
  }
}

/** A component window: Winamp's playlist, video, Media Library or visualizer goes here. */
export function componentKind(a: Record<string, string>): 'pl' | 'video' | 'ml' | 'vis' | null {
  const v = `${a.hold ?? ''};${a.param ?? ''};${a.component ?? ''};${a.id ?? ''}`.toLowerCase();
  if (/guid:pl|playlist|45f3f7c1-a6f3-4ee6-a15e-125e92fc3f8d/.test(v)) return 'pl';
  if (/guid:video|f0816d7b-fffc-4343-80f2-e8199aa15cc3/.test(v)) return 'video';
  if (/guid:ml|guid:library|6b0edf80-c9a5-11d3-9f26-00c04f39ffc6/.test(v)) return 'ml';
  if (/guid:avs|guid:vis|0000000a-000c-0010-ff7b-01014263450c/.test(v)) return 'vis';
  return null;
}

/** <component> / <windowholder>: fills itself with the component it holds. */
export class ComponentHolder extends Group {
  static override makiClass = 'WindowHolder';
  private filled = false;
  private pl: PlaylistView | null = null;
  fill(): void {
    if (this.filled) return;
    this.filled = true;
    // Winamp's components are child windows, above the skin's own drawing whatever the XML order.
    this.el.style.zIndex = '10';
    const kind = componentKind(this.a);
    if (kind) {
      // A component window takes clicks and doesn't move the window.
      this.interactive = true;
      if (!this.ghost) this.el.style.pointerEvents = '';
    }
    if (kind === 'pl') {
      this.pl = new PlaylistView();
      this.pl.setXml('x', '0');
      this.pl.setXml('y', '0');
      this.pl.setXml('w', '0');
      this.pl.setXml('h', '0');
      this.pl.setXml('relatw', '1');
      this.pl.setXml('relath', '1');
      this.add(this.pl);
    } else if (kind === 'video') {
      this.el.dataset.video = '';
      this.el.style.background = '#000';
    } else if (kind === 'vis') {
      // Winamp's visualization window: MilkDrop, rendered by the player into this region.
      this.el.dataset.milkdrop = '';
      this.el.style.background = '#000';
    } else if (kind === 'ml') {
      // YouTube Music, in the skin's list colours.
      const c = listColors();
      sk.library?.mount?.(this.el, { bg: c.bg, fg: c.fg, selBg: c.selBg, selFg: c.selFg, font: '11px Arial, sans-serif' });
    }
  }
  override draw(): void {
    super.draw();
    // A group without a background lets clicks through; a component is a window that takes them
    // (MilkDrop's click for the next preset, the video's double-click for fullscreen).
    if (this.filled && !this.ghost && componentKind(this.a)) this.el.style.pointerEvents = '';
  }
  update(): void {
    this.pl?.update();
  }
  m_getguid() { return this.a.hold ?? this.a.param ?? ''; }
  m_getcomponentname() { return componentKind(this.a) ?? ''; }
  m_setregionfromwnd() {}
  m_setacceptwndtype() {}
  m_onGetWac() { return null; }
}

export function notifyAll(obj: object, event: string, args: unknown[] = []): void {
  dispatch(obj, event, args);
}

// ───── stand-ins for Winamp's own Wasabi elements ─────
// Some skins use <Wasabi:StandardFrame:…>, <Wasabi:Button> or <Wasabi:TitleBar> without defining
// them: Winamp supplied those from its own files, which aren't the skin's to ship (or ours). These
// draw a plain frame / button instead, with the ids skins send parameters to.

/** Content placement of each frame kind (x, y, w, h; w and h relative to the frame). */
const FRAME_CONTENT: Record<string, [number, number, number, number]> = {
  'wasabi:standardframe:status': [4, 18, -8, -34],
  'wasabi:standardframe:nostatus': [4, 18, -8, -22],
  'wasabi:standardframe:modal': [4, 18, -8, -22],
  'wasabi:standardframe:static': [4, 18, -8, -22],
  'wasabi:mainframe:nostatus': [0, 16, 0, -16],
  'wasabi:playlistframe:nostatus': [0, 16, 0, -16],
  'wasabi:medialibraryframe:nostatus': [0, 16, 0, -16],
  'wasabi:visframe:nostatus': [0, 16, 0, -16],
};
export const isFallbackFrame = (tag: string) => tag in FRAME_CONTENT;

export class FallbackFrame extends Group {
  static override makiClass = 'Group';
  readonly title: GuiObj;
  private content: GuiObj | null = null;
  constructor(readonly kind: string, makeTitle: () => GuiObj, makeClose: () => GuiObj) {
    super();
    const s = this.el.style;
    // Solid colours (painting a bitmap background would clear a gradient).
    s.backgroundColor = '#3b4048';
    s.boxShadow = 'inset 0 0 0 1px #5a606b, inset 0 16px 0 0 #2a2e35';
    s.borderRadius = '2px';
    this.title = makeTitle();
    for (const [k, v] of Object.entries({ id: 'window.titlebar.title', x: '0', y: '1', w: '-20', h: '14', relatw: '1' })) this.title.setXml(k, v);
    this.add(this.title);
    const close = makeClose();
    for (const [k, v] of Object.entries({ id: 'close', x: '-15', y: '2', w: '12', h: '12', relatx: '1', action: 'CLOSE', tooltip: 'Close' })) close.setXml(k, v);
    this.add(close);
  }
  setContent(g: GuiObj): void {
    this.content?.parent?.remove(this.content);
    this.content = g;
    const [x, y, w, h] = FRAME_CONTENT[this.kind] ?? [0, 16, 0, -16];
    for (const [k, v] of Object.entries({ x, y, w, h, relatw: 1, relath: 1 })) g.setXml(k, String(v));
    this.add(g);
  }
  shade(layout: string): void {
    this.title.setXml('dblclickaction', `SWITCH;${layout}`);
  }
}

/**
 * <Wasabi:TitleBox title="…" content="groupid">: a group under a caption. Winamp draws its frame
 * from the default skin's wasabi.titlebox bitmaps; here a thin outline and the caption.
 */
export class TitleBox extends Group {
  static override makiClass = 'Group';
  private content: GuiObj | null = null;
  constructor(readonly caption: GuiObj) {
    super();
    this.el.style.boxShadow = 'inset 0 0 0 1px rgba(128,128,128,.45)';
    this.el.style.borderRadius = '2px';
    for (const [k, v] of Object.entries({ x: '6', y: '1', w: '-12', h: '14', relatw: '1' })) caption.setXml(k, v);
    this.add(caption);
  }
  setContent(g: GuiObj): void {
    this.content?.parent?.remove(this.content);
    this.content = g;
    for (const [k, v] of Object.entries({ x: '3', y: '16', w: '-6', h: '-19', relatw: '1', relath: '1' })) g.setXml(k, v);
    this.add(g);
  }
}

/** A text button drawn without images (<Wasabi:Button text="…" action="…">). */
export function styleTextButton(o: GuiObj, label: string): void {
  const s = o.el.style;
  s.backgroundColor = '#4a4f58';
  s.border = '1px solid #22252a';
  s.borderRadius = '3px';
  s.color = '#e8e8e8';
  s.font = '11px Arial, sans-serif';
  s.display = 'flex';
  s.alignItems = 'center';
  s.justifyContent = 'center';
  s.whiteSpace = 'nowrap';
  s.overflow = 'hidden';
  o.el.textContent = label;
}

/** <ColorThemes:List>: the skin's colour themes; a click picks one. */
export class ColorThemeList extends GuiObj {
  static override makiClass = 'GuiObject';
  private list: HTMLDivElement;
  constructor(private names: () => string[], private current: () => number, private select: (i: number) => void) {
    super();
    this.interactive = true;
    this.list = document.createElement('div');
    this.list.className = 'wal-list';
    this.list.style.cssText = 'position:absolute;left:0;top:0;right:0;bottom:0;overflow-y:auto;font:11px Arial,sans-serif;line-height:15px';
    this.el.appendChild(this.list);
  }
  override draw(): void {
    const col = listColors();
    const doc = this.el.ownerDocument;
    this.list.style.background = col.bg;
    this.list.textContent = '';
    const cur = this.current();
    this.names().forEach((n, i) => {
      const row = doc.createElement('div');
      row.textContent = n;
      row.style.color = i === cur ? col.selFg : col.fg;
      if (i === cur) row.style.background = col.selBg;
      row.addEventListener('click', () => {
        this.select(i);
        setTimeout(() => this.draw(), 50);
      });
      this.list.appendChild(row);
    });
  }
}

// ───── component bucket (the thinger) ─────
// <componentbucket>: a row (or column) of items that scrolls. With wndtype="…", the items are the
// skin's groupdefs of that windowtype (Winamp Modern's config drawer). Without it, it is Winamp's
// thinger: one icon per component window the skin has (playlist, Media Library, video,
// visualization, equalizer), using the skin's winamp.thinger.<name> pictures where it has them.

/** Thinger entries: the component, the container ids it lives in, its picture names, its label. */
const THINGER: { ids: RegExp; pics: string[]; label: string; short: string }[] = [
  { ids: /^(pl|playlist|pledit)$/i, pics: ['pledit', 'playlist', 'pl'], label: 'Playlist Editor', short: 'PL' },
  { ids: /^(ml|library|medialibrary)$/i, pics: ['mlib', 'ml', 'medialibrary', 'library'], label: 'Media Library', short: 'ML' },
  { ids: /^(video|vid)$/i, pics: ['video', 'vid'], label: 'Video', short: 'VID' },
  { ids: /^(avs|vis|visualization)$/i, pics: ['vis', 'avs'], label: 'Visualization', short: 'VIS' },
  { ids: /^(eq|equalizer)$/i, pics: ['eq', 'equalizer'], label: 'Equalizer', short: 'EQ' },
];

/** Thinger icons: the skin's picture (normal / .hilited / .selected), else a drawn label. */
class ThingerIcon extends GuiObj {
  static override makiClass = 'GuiObject';
  private over = false;
  constructor(private c: Container, private pic: string | null, private short: string, readonly label: string) {
    super();
    this.interactive = true;
    if (!pic) {
      const s = this.el.style;
      Object.assign(s, { display: 'flex', alignItems: 'center', justifyContent: 'center', font: 'bold 10px Arial, sans-serif', borderRadius: '3px' });
      this.el.textContent = short;
    }
    this.el.addEventListener('mouseenter', () => {
      this.over = true;
      setHint(label);
      this.draw();
    });
    this.el.addEventListener('mouseleave', () => {
      this.over = false;
      setHint('');
      this.draw();
    });
  }
  override naturalSize(): [number, number] {
    const b = this.pic ? bitmap(this.pic) : undefined;
    return b ? [b.w, b.h] : [32, 28];
  }
  override draw(): void {
    const on = this.c.visible;
    if (this.pic) {
      const name = on && bitmap(`${this.pic}.selected`) ? `${this.pic}.selected` : this.over && bitmap(`${this.pic}.hilited`) ? `${this.pic}.hilited` : this.pic;
      paint(this.el, bitmap(name), this.W, this.H);
      return;
    }
    const s = this.el.style;
    s.background = on ? 'rgba(120,170,255,.45)' : this.over ? 'rgba(255,255,255,.22)' : 'rgba(255,255,255,.1)';
    s.color = '#e8e8e8';
    s.boxShadow = 'inset 0 0 0 1px rgba(255,255,255,.25)';
  }
  protected override click(): void {
    this.c.toggle();
    setTimeout(() => this.draw(), 50);
  }
}

function setHint(text: string): void {
  uiHooks.bucketHint = text;
  for (const t of hintTexts) t();
}
/** Texts showing display="componentbucket" register here. */
export const hintTexts = new Set<() => void>();

export const buckets: ComponentBucket[] = [];

export class ComponentBucket extends Group {
  static override makiClass = 'ComponentBucket';
  private scroll = 0;
  private inner: HTMLDivElement;
  private items: GuiObj[] = [];
  private filled = false;
  constructor(private makeGroup: (id: string) => Group | null) {
    super();
    buckets.push(this);
    this.el.style.overflow = 'hidden';
    this.inner = document.createElement('div');
    this.inner.style.cssText = 'position:absolute;left:0;top:0';
    this.el.appendChild(this.inner);
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.scrollBy(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });
  }
  override setXml(key: string, value: string): boolean {
    if (/^(wndtype|vertical|spacing|leftmargin|rightmargin)$/.test(key)) {
      this.a[key] = value;
      return true;
    }
    return super.setXml(key, value);
  }
  private vertical(): boolean {
    return bool(this.a.vertical);
  }
  /** Builds the items, once the skin's groupdefs are all known. */
  fill(groupdefsOfType: (type: string) => string[]): void {
    if (this.filled) return;
    this.filled = true;
    const type = this.a.wndtype;
    if (type) {
      for (const id of groupdefsOfType(type)) {
        const g = this.makeGroup(id);
        if (g) this.items.push(g);
      }
    } else {
      for (const t of THINGER) {
        const c = containers.find((k) => t.ids.test(k.id));
        if (!c || !c.layouts.length) continue;
        const pic = t.pics.map((n) => `winamp.thinger.${n}`).find((n) => bitmap(n)) ?? null;
        this.items.push(new ThingerIcon(c, pic, t.short, t.label));
      }
    }
    for (const it of this.items) {
      it.parent = this;
      this.inner.appendChild(it.el);
      it.relayout();
      it.live = true;
    }
    this.arrange();
  }
  /** Places the items one after another, from the scroll position. */
  private arrange(): void {
    const v = this.vertical();
    const gap = num(this.a.spacing, 2);
    let at = num(this.a.leftmargin, 0);
    for (const it of this.items) {
      it.relayout();
      const [w, h] = [it.W, it.H];
      const x = v ? 0 : at;
      const y = v ? at : Math.max(0, Math.round((this.H - h) / 2));
      it.el.style.left = `${x}px`;
      it.el.style.top = `${y}px`;
      at += (v ? h : w) + gap;
    }
    this.inner.style.transform = this.vertical() ? `translateY(${-this.scroll}px)` : `translateX(${-this.scroll}px)`;
  }
  private extent(): number {
    const v = this.vertical();
    const gap = num(this.a.spacing, 2);
    return num(this.a.leftmargin, 0) + num(this.a.rightmargin, 0) + this.items.reduce((s, it) => s + (v ? it.H : it.W) + gap, 0) - gap;
  }
  private maxScroll(): number {
    return Math.max(0, this.extent() - (this.vertical() ? this.H : this.W));
  }
  setScroll(px: number): void {
    this.scroll = Math.max(0, Math.min(this.maxScroll(), Math.round(px)));
    this.arrange();
  }
  /** Scrolls by items (n < 0: back). */
  scrollBy(n: number): void {
    const step = this.items.length ? (this.vertical() ? this.items[0].H : this.items[0].W) + num(this.a.spacing, 2) : 0;
    this.setScroll(this.scroll + n * step);
  }
  scrollPage(n: number): void {
    this.setScroll(this.scroll + n * (this.vertical() ? this.H : this.W));
  }
  protected override onResized(): void {
    this.arrange();
  }
  m_getmaxwidth() { return this.vertical() ? this.W : this.extent(); }
  m_getmaxheight() { return this.vertical() ? this.extent() : this.H; }
  m_getscroll() { return this.scroll; }
  m_setscroll(x: number) { this.setScroll(Number(x) || 0); }
  m_getnumchildren() { return this.items.length; }
  m_enumchildren(i: number) { return this.items[i] ?? null; }
}
