// Objects that draw live data: the visualizer (<vis>), the equalizer curve (<eqvis>), the
// playlist (<playlisteditor>, or a component / windowholder holding the playlist), and the
// windows Winamp fills with its own components: video and the Media Library.
import { cssColor, dispatch, formatTime, num, sk, state } from './ctx';
import { GuiObj, Group } from './gui';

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
  private render(): void {
    const { g, W, H } = this;
    g.clearRect(0, 0, W, H);
    if (!this.visible || state()?.playState !== 'playing') return;
    if (this.mode === 1) {
      const n = this.bars.length;
      const bw = W / n;
      const peaksOn = this.a.peaks !== '0';
      for (let i = 0; i < n; i++) {
        const h = Math.round(Math.min(1, this.bars[i] * 1.1) * H);
        this.peaks[i] = Math.max(h, (this.peaks[i] ?? 0) - 0.6);
        const x = Math.floor(i * bw);
        const w = Math.max(1, Math.floor((i + 1) * bw) - x - (bw >= 3 ? 1 : 0));
        // colorband1 is the bottom of a bar, colorband16 its top.
        for (let y = 0; y < h; y++) {
          g.fillStyle = this.color('colorband', Math.ceil(((y + 1) / H) * 16), 16, '#3c3');
          g.fillRect(x, H - 1 - y, w, 1);
        }
        if (peaksOn && this.peaks[i] > 1) {
          g.fillStyle = cssColor(this.a.colorbandpeak, '#ccc');
          g.fillRect(x, H - Math.round(this.peaks[i]), w, 1);
        }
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

export class PlaylistView extends GuiObj {
  static override makiClass = 'GuiObject';
  private list: HTMLDivElement;
  private selected = new Set<number>();
  private anchor = -1;
  constructor() {
    super();
    this.interactive = true;
    this.list = document.createElement('div');
    this.list.className = 'wal-list';
    this.list.style.cssText = 'position:absolute;left:0;top:0;right:0;bottom:0;overflow-y:auto;font:11px Arial,sans-serif;line-height:14px';
    this.el.appendChild(this.list);
    this.el.tabIndex = 0;
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' && this.selected.size) {
        sk.playlist.remove([...this.selected]);
        this.selected.clear();
      } else if (e.key === 'Enter' && this.selected.size) {
        sk.player.playIndex(Math.min(...this.selected));
      }
    });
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
      name.textContent = `${i + 1}. ${[p.artist, p.title].filter(Boolean).join(' - ') || p.url.split(/[\\/]/).pop()}`;
      const len = doc.createElement('span');
      len.style.paddingLeft = '6px';
      len.textContent = p.duration ? formatTime(p.duration) : '';
      row.append(name, len);
      row.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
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
      // Winamp's visualization (AVS) window: the spectrum, filling it.
      const v = new Vis();
      for (const [k, val] of Object.entries({ x: '0', y: '0', w: '0', h: '0', relatw: '1', relath: '1', colorallbands: '120,200,255', colorbandpeak: '255,255,255' })) v.setXml(k, val);
      this.el.style.background = '#000';
      this.add(v);
    } else if (kind === 'ml') {
      // YouTube Music, in the skin's list colours.
      const c = listColors();
      sk.library?.mount?.(this.el, { bg: c.bg, fg: c.fg, selBg: c.selBg, selFg: c.selFg, font: '11px Arial, sans-serif' });
    }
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
