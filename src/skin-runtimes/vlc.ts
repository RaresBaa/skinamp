// Runtime for imported VLC skins2 themes (.vlt).
//
// The importer (src/renderer/skins/import/vlt.ts) cuts every bitmap into a PNG and writes
// window.VLT (VltConfig): the theme's <Window> trees, bitmaps, fonts and popup menus. This
// file, bundled, builds the windows and talks to the player only through the skinamp SDK,
// like any hand-written native skin.
//
// VLC opens one OS window per <Window>. A native skin has one window, so the visible windows
// are composed inside it where the theme docks them (or stacked below), and the host window
// follows their combined size, moving when a window docks left of or above the main one. Controls are placed with VLC's anchor rules
// (vlcCore.ts Placement), so resizable layouts reflow as they do in VLC.
import type { PlayerSnapshot } from '../shared/skinProtocolTypes';
import type {} from '../skin-sdk/sdk';
import {
  bitmapFontMetrics, bitmapTextWidth, bool, Bezier, DEFAULT_FONT, evalBool, formatText, layoutLimits, num, parseActions,
  parsePoints, Placement, type BitmapFontMetrics, type Box, type VltBitmap, type VltConfig, type VltFont, type VltNode,
} from './vlcCore';

export type { VltConfig } from './vlcCore';

declare global {
  interface Window {
    VLT: VltConfig;
  }
}

const cfg = window.VLT;
const sk = window.skinamp;
const root = document.createElement('div');
root.style.position = 'relative';
document.body.appendChild(root);

let state: PlayerSnapshot | null = null;
/** Variables the player has no notion of. */
const local = { onTop: false, help: '' };
/** Playlist rows selected in any list (lists share the one playlist). */
const selection = new Set<number>();
/** 0 = top of the list … 1 = bottom; shared by the lists and their scroll sliders. */
let listScroll = 0;

// ───────────── images ─────────────

const images = new Map<string, HTMLImageElement>();
function loadImages(): Promise<void> {
  return Promise.all(
    Object.entries(cfg.bitmaps).map(
      ([id, b]) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = img.onerror = () => resolve();
          img.src = b.url;
          images.set(id, img);
        }),
    ),
  ).then(() => undefined);
}
const bitmap = (id: string | undefined): VltBitmap | undefined => (id && id !== 'none' ? cfg.bitmaps[id] : undefined);
const t0 = performance.now();
/** Frame of an animated bitmap now (loop) or after playing once. */
function frameOf(b: VltBitmap, since: number): number {
  if (b.frames <= 1 || b.fps <= 0) return 0;
  const f = Math.floor(((performance.now() - since) / 1000) * b.fps);
  return b.loop ? f % b.frames : Math.min(f, b.frames - 1);
}
/** Draws frame `frame` of a bitmap into `g` at (x, y, w, h), tiled ("mosaic") or stretched. */
function drawBitmap(g: CanvasRenderingContext2D, id: string | undefined, x: number, y: number, w: number, h: number, mode: 'mosaic' | 'scale' | 'none' = 'none', frame = 0): void {
  const b = bitmap(id);
  const img = id ? images.get(id) : undefined;
  if (!b || !img?.naturalWidth || w <= 0 || h <= 0) return;
  const sy = frame * b.h;
  if (mode === 'scale') return g.drawImage(img, 0, sy, b.w, b.h, x, y, w, h);
  if (mode === 'none') return g.drawImage(img, 0, sy, b.w, b.h, x, y, b.w, b.h);
  for (let ty = 0; ty < h; ty += b.h) {
    for (let tx = 0; tx < w; tx += b.w) {
      const cw = Math.min(b.w, w - tx);
      const ch = Math.min(b.h, h - ty);
      g.drawImage(img, 0, sy, cw, ch, x + tx, y + ty, cw, ch);
    }
  }
}

/** A control's font; `font="a;b"` lists fallbacks (the first the theme could load). */
const fontOf = (id: string | undefined): VltFont => {
  for (const f of (id ?? '').split(';')) {
    const font = cfg.fonts[f.trim()];
    if (font) return font;
  }
  return DEFAULT_FONT;
};

// ───────────── variables ─────────────

const stopped = () => !state || !state.track || state.playState === 'stopped' || state.playState === 'ended';

function boolVar(name: string): boolean {
  const n = name.toLowerCase();
  const s = state;
  switch (n) {
    case 'vlc.isplaying': return s?.playState === 'playing' || s?.playState === 'buffering';
    case 'vlc.isstopped': return stopped();
    case 'vlc.ispaused': return s?.playState === 'paused';
    case 'vlc.isseekable': return !!s && s.duration > 0;
    case 'vlc.ismute': return !!s?.muted;
    case 'vlc.isfullscreen': return !!s?.fullscreen;
    case 'vlc.hasvout': return !!s?.video;
    case 'vlc.hasaudio': return !!s?.track;
    case 'vlc.isontop': return local.onTop;
    case 'playlist.israndom': return !!s?.shuffle;
    case 'playlist.isloop': return !!s?.repeat;
    case 'playlist.isrepeat': return !!s?.repeatOne;
    case 'equalizer.isenabled': return !!s?.eq.enabled;
  }
  const dot = name.lastIndexOf('.');
  const obj = name.slice(0, dot);
  const prop = n.slice(dot + 1);
  if (prop === 'isvisible') return !!windows.find((w) => w.id === obj)?.visible;
  if (prop === 'isactive') return windows.some((w) => w.visible && w.active.id === obj);
  if (prop === 'ismaximized') return !!windows.find((w) => w.id === obj)?.maximized;
  return false; // dvd.isActive, isRecording…
}

const isDb = (v: string) => /^equalizer\.(preamp|band\(\s*\d+\s*\))$/i.test(v);
const dbToValue = (db: number) => Math.max(0, Math.min(1, (db + 14) / 28));
const valueToDb = (v: number) => Math.round((v * 28 - 14) * 10) / 10;

// speed.slider (VLC 2.0+): logarithmic, the middle is normal speed, the ends are our 0.25× and 4×.
const rateToValue = (r: number) => Math.max(0, Math.min(1, 0.5 + Math.log2(Math.max(0.25, Math.min(4, r))) / 4));
const valueToRate = (v: number) => {
  const r = 2 ** ((Math.max(0, Math.min(1, v)) - 0.5) * 4);
  // Snap to normal speed near the middle, otherwise two decimals.
  return Math.abs(r - 1) < 0.04 ? 1 : Math.round(r * 100) / 100;
};

/** A slider's variable (0…1). */
function numVar(name: string): number {
  const s = state;
  const n = name.toLowerCase().replace(/\s+/g, '');
  if (n === 'time') return s && s.duration > 0 ? s.position / s.duration : 0;
  if (n === 'volume') return s ? s.volume : 0;
  if (n === 'equalizer.preamp') return dbToValue(s?.eq.preamp ?? 0);
  const band = /^equalizer\.band\((\d+)\)$/.exec(n);
  if (band) return dbToValue(s?.eq.gains[Number(band[1])] ?? 0);
  if (n === 'speed.slider') return rateToValue(s?.rate ?? 1);
  if (n === 'playlist.slider' || n === 'playtree.slider' || n === 'none' || n === '') return 1 - listScroll;
  return 0;
}
function setNumVar(name: string, v: number, final: boolean): void {
  v = Math.max(0, Math.min(1, v));
  const n = name.toLowerCase().replace(/\s+/g, '');
  if (n === 'time') {
    if (final && state && state.duration > 0) sk.player.seek(v * state.duration);
  } else if (n === 'volume') sk.player.setVolume(v);
  else if (n === 'equalizer.preamp') sk.player.setEqPreamp(valueToDb(v));
  else if (/^equalizer\.band\(\d+\)$/.test(n)) {
    const band = Number(/\d+/.exec(n)![0]);
    if (band < 10) sk.player.setEqGain(band, valueToDb(v));
  } else if (n === 'speed.slider') {
    if (typeof sk.player.setRate !== 'function') return unsupported('playback speed');
    sk.player.setRate(valueToRate(v));
  } else if (n === 'playlist.slider' || n === 'playtree.slider' || n === 'none' || n === '') {
    listScroll = 1 - v;
    render();
  }
}

function textVars() {
  const s = state;
  const playing = !!s?.track && !stopped();
  return {
    name: s?.track ? [s.track.artist, s.track.title].filter(Boolean).join(' - ') || s.track.fileName || '' : '',
    // VLC's $F is the file's path; skins never see paths, so its name (the media URL showed
    // as "track/<uuid>").
    path: s?.track ? s.track.fileName || s.track.title : '',
    time: playing || s?.playState === 'paused' ? s!.position : null,
    duration: s?.track && s.duration > 0 ? s.duration : null,
    volume: s?.volume ?? 0,
    help: local.help,
    rate: s?.rate ?? 1,
  };
}

// ───────────── actions ─────────────

const unsupportedSeen = new Set<string>();
function unsupported(what: string): void {
  if (unsupportedSeen.has(what)) return;
  unsupportedSeen.add(what);
  console.info(`[vlc skin] not supported: ${what}`);
}

function run(actions: string | undefined, at?: { x: number; y: number }): void {
  for (const a of parseActions(actions)) {
    const arg = a.arg?.toLowerCase();
    const on = arg === 'true' || arg === '1';
    switch (a.name) {
      case 'vlc.play': sk.player.play(); continue;
      case 'vlc.pause': state?.playState === 'paused' ? sk.player.play() : sk.player.pause(); continue;
      case 'vlc.stop': sk.player.stop(); continue;
      case 'vlc.mute': sk.player.setMuted(!state?.muted); continue;
      case 'vlc.volumeup': sk.player.setVolume(Math.min(1, (state?.volume ?? 0) + 0.05)); continue;
      case 'vlc.volumedown': sk.player.setVolume(Math.max(0, (state?.volume ?? 0) - 0.05)); continue;
      case 'vlc.fullscreen': sk.video.toggleFullscreen(); continue;
      case 'vlc.ontop': local.onTop = !local.onTop; unsupported('always on top (use the player menu)'); render(); continue;
      case 'vlc.minimize': sk.window.minimize(); continue;
      case 'vlc.quit': sk.window.close(); continue;
      case 'playlist.add': case 'dialogs.file': case 'dialogs.filesimple': case 'dialogs.media':
        sk.player.openFiles(); continue;
      case 'dialogs.directory':
        if (typeof sk.playlist.addFolder === 'function') sk.playlist.addFolder();
        else sk.player.openFiles();
        continue;
      case 'playlist.load': case 'playtree.load':
        if (typeof sk.playlist.load === 'function') sk.playlist.load();
        else unsupported('loading playlists');
        continue;
      case 'playlist.save': case 'playtree.save':
        if (typeof sk.playlist.save === 'function') sk.playlist.save();
        else unsupported('saving playlists');
        continue;
      case 'vlc.faster': setRate(1); continue;
      case 'vlc.slower': setRate(-1); continue;
      case 'playlist.next': sk.player.next(); continue;
      case 'playlist.previous': sk.player.previous(); continue;
      case 'playlist.setrandom': sk.player.setShuffle(on); continue;
      case 'playlist.setloop': sk.player.setRepeat(on); continue;
      case 'playlist.setrepeat':
        if (typeof sk.player.setRepeatOne === 'function') sk.player.setRepeatOne(on);
        else if (on) unsupported('repeat one');
        continue;
      case 'playlist.del': case 'playtree.del': deleteSelected(); continue;
      case 'playlist.sort': case 'playtree.sort': sortPlaylist(); continue;
      case 'equalizer.enable': sk.player.setEqEnabled(true); continue;
      case 'equalizer.disable': sk.player.setEqEnabled(false); continue;
      // The player menu holds what these VLC dialogs offer (skins, playlist, settings).
      case 'dialogs.popup': case 'dialogs.audiopopup': case 'dialogs.videopopup': case 'dialogs.miscpopup': case 'dialogs.prefs':
      case 'dialogs.changeskin': case 'dialogs.playlist':
        sk.window.menu(); continue;
    }
    if (a.method.toLowerCase() === 'popup' && cfg.menus[a.object]) {
      showMenu(a.object, at);
      continue;
    }
    const win = windows.find((w) => w.id === a.object);
    if (win) {
      const m = a.method.toLowerCase();
      if (m === 'show') win.visible = true;
      else if (m === 'hide') win.visible = false;
      else if (m === 'setlayout') {
        const lay = win.layouts.find((l) => l.id === a.arg);
        if (lay) win.active = lay;
      } else if (m === 'maximize' || m === 'unmaximize') {
        maximize(win, m === 'maximize');
        continue;
      }
      compose();
      continue;
    }
    unsupported(`${a.object}.${a.method}()`);
  }
}

/** VLC's rate steps for vlc.faster() / vlc.slower(). */
const RATES = [0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4];
function setRate(dir: 1 | -1): void {
  if (typeof sk.player.setRate !== 'function') return unsupported('playback speed');
  const r = state?.rate ?? 1;
  const next = dir > 0 ? RATES.find((x) => x > r + 0.001) : [...RATES].reverse().find((x) => x < r - 0.001);
  if (next) sk.player.setRate(next);
}

function deleteSelected(): void {
  if (!selection.size) return;
  sk.playlist.remove([...selection]);
  selection.clear();
}
function sortPlaylist(): void {
  const list = state?.playlist ?? [];
  const order = list.map((_, i) => i).sort((a, b) => (list[a].title || list[a].url).localeCompare(list[b].title || list[b].url));
  selection.clear();
  sk.playlist.reorder(order);
}

/** A theme <PopupMenu>, drawn as a small HTML menu at the pointer. */
function showMenu(id: string, at?: { x: number; y: number }): void {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'vlt-menu';
  for (const item of cfg.menus[id]) {
    if (item.label === '-') {
      menu.appendChild(document.createElement('hr'));
      continue;
    }
    const row = document.createElement('div');
    row.textContent = item.label;
    row.addEventListener('mouseup', (e) => {
      e.stopPropagation();
      closeMenu();
      run(item.action);
    });
    menu.appendChild(row);
  }
  Object.assign(menu.style, { left: `${at?.x ?? 0}px`, top: `${at?.y ?? 0}px` });
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  if (r.right > innerWidth) menu.style.left = `${Math.max(0, innerWidth - r.width)}px`;
  if (r.bottom > innerHeight) menu.style.top = `${Math.max(0, innerHeight - r.height)}px`;
}
const closeMenu = () => document.querySelectorAll('.vlt-menu').forEach((m) => m.remove());

// ───────────── controls ─────────────

type Mouse = { x: number; y: number; e: MouseEvent };

abstract class Ctl {
  rect: Box = { left: 0, top: 0, width: 0, height: 0 };
  shown = false;
  readonly a: Record<string, string>;
  abstract readonly dom: HTMLElement;
  constructor(readonly node: VltNode, readonly placement: Placement) {
    this.a = node.a;
  }
  /** Is the control visible right now (its `visible` expression)? */
  visibleNow(): boolean {
    return evalBool(this.a.visible, boolVar);
  }
  place(r: Box): void {
    this.rect = r;
    Object.assign(this.dom.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  }
  /** Redraws from the current state. */
  abstract update(): void;
  /** Does the control take the mouse at window coordinates (x, y)? */
  hit(x: number, y: number): boolean {
    return x >= this.rect.left && y >= this.rect.top && x < this.rect.left + this.rect.width && y < this.rect.top + this.rect.height;
  }
  tooltip(): string {
    return this.a.tooltiptext ?? '';
  }
  down(_m: Mouse): void {}
  move(_m: Mouse, _pressed: boolean): void {}
  up(_m: Mouse, _inside: boolean): void {}
  dbl(_m: Mouse): void {}
  wheel(_dy: number): void {}
  leave(): void {}
  /** Animated bitmap in use (redrawn on the animation tick). */
  animated(): boolean {
    return false;
  }
}

function makeCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.className = 'vlt-c';
  c.dataset.shape = 'alpha';
  return c;
}
function sizeCanvas(c: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  if (c.width !== w) c.width = Math.max(1, w);
  if (c.height !== h) c.height = Math.max(1, h);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = true;
  g.clearRect(0, 0, c.width, c.height);
  return g;
}
function alphaAt(c: HTMLCanvasElement, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= c.width || y >= c.height) return false;
  return c.getContext('2d', { willReadFrequently: true })!.getImageData(Math.floor(x), Math.floor(y), 1, 1).data[3] > 0;
}

class ImageCtl extends Ctl {
  readonly dom = makeCanvas();
  private shownAt = performance.now();
  private art = '';
  private artImg: HTMLImageElement | null = null;
  update(): void {
    const g = sizeCanvas(this.dom, this.rect.width, this.rect.height);
    const cover = bool(this.a.art) ? state?.track?.cover : undefined;
    if (cover) {
      if (cover !== this.art) {
        this.art = cover;
        this.artImg = new Image();
        this.artImg.onload = () => this.update();
        this.artImg.src = cover;
      }
      const img = this.artImg;
      if (img?.naturalWidth) {
        const k = Math.min(this.rect.width / img.naturalWidth, this.rect.height / img.naturalHeight);
        const w = img.naturalWidth * k;
        const h = img.naturalHeight * k;
        g.drawImage(img, (this.rect.width - w) / 2, (this.rect.height - h) / 2, w, h);
        return;
      }
    }
    const b = bitmap(this.a.image);
    const mode = this.a.resize === 'scale' || this.a.resize === 'scale2' ? 'scale' : 'mosaic';
    drawBitmap(g, this.a.image, 0, 0, this.rect.width, this.rect.height, mode, b ? frameOf(b, this.shownAt) : 0);
  }
  override animated(): boolean {
    const b = bitmap(this.a.image);
    return !!b && b.frames > 1 && b.fps > 0;
  }
  override hit(x: number, y: number): boolean {
    return super.hit(x, y) && alphaAt(this.dom, x - this.rect.left, y - this.rect.top);
  }
  override tooltip(): string {
    return this.a.help ?? '';
  }
  override down(m: Mouse): void {
    const act = (this.a.action ?? 'none').toLowerCase();
    if (act === 'move') sk.window.startDrag(m.e);
    else if (act.startsWith('resize')) startResize(this, act, m);
    else if (act !== 'none') run(this.a.action, m);
  }
  override dbl(m: Mouse): void {
    if (this.a.action2 && this.a.action2 !== 'none') run(this.a.action2, m);
  }

}

/** Button: up / over / down images, runs `action` on release inside. */
class ButtonCtl extends Ctl {
  readonly dom = makeCanvas();
  protected over = false;
  protected pressed = false;
  protected images(): { up?: string; down?: string; over?: string } {
    return { up: this.a.up, down: this.a.down, over: this.a.over };
  }
  update(): void {
    const im = this.images();
    const pick = (id: string | undefined) => (bitmap(id) ? id : undefined);
    const id = this.pressed && this.over ? pick(im.down) ?? pick(im.up) : this.over ? pick(im.over) ?? pick(im.up) : pick(im.up);
    const b = bitmap(id);
    const g = sizeCanvas(this.dom, b?.w ?? 1, b?.h ?? 1);
    drawBitmap(g, id, 0, 0, b?.w ?? 0, b?.h ?? 0, 'none', b ? frameOf(b, t0) : 0);
    this.dom.style.width = `${this.dom.width}px`;
    this.dom.style.height = `${this.dom.height}px`;
  }
  override place(r: Box): void {
    this.rect = r;
    Object.assign(this.dom.style, { left: `${r.left}px`, top: `${r.top}px` });
    const b = bitmap(this.images().up);
    if (b) this.rect = { ...r, width: b.w, height: b.h };
  }
  override hit(x: number, y: number): boolean {
    return super.hit(x, y) && alphaAt(this.dom, x - this.rect.left, y - this.rect.top);
  }
  override move(_m: Mouse): void {
    if (!this.over) {
      this.over = true;
      this.update();
    }
  }
  override leave(): void {
    if (this.over) {
      this.over = false;
      this.update();
    }
  }
  override down(): void {
    this.pressed = true;
    this.update();
  }
  override up(m: Mouse, inside: boolean): void {
    this.pressed = false;
    this.over = inside;
    this.update();
    if (inside) this.click(m);
  }
  protected click(m: Mouse): void {
    run(this.a.action, m);
  }
}

/** Checkbox: two image sets chosen by the `state` expression; action1 when off, action2 when on. */
class CheckboxCtl extends ButtonCtl {
  private on(): boolean {
    return evalBool(this.a.state, boolVar, false);
  }
  protected override images() {
    return this.on() ? { up: this.a.up2, down: this.a.down2, over: this.a.over2 } : { up: this.a.up1, down: this.a.down1, over: this.a.over1 };
  }
  override tooltip(): string {
    return (this.on() ? this.a.tooltiptext2 : this.a.tooltiptext1) ?? '';
  }
  protected override click(m: Mouse): void {
    run(this.on() ? this.a.action2 : this.a.action1, m);
  }
}

/** Slider: a cursor image moving along a Bézier path, over an optional frame-strip background. */
class SliderCtl extends Ctl {
  readonly dom = makeCanvas(); // background
  readonly cursor = makeCanvas();
  private curve: Bezier;
  private designW: number;
  private designH: number;
  private dragValue: number | null = null;
  private over = false;
  private bg?: Record<string, string>;
  /** Set for the scroll slider inside a Playlist. */
  variable: string;
  constructor(node: VltNode, placement: Placement, designW: number, designH: number) {
    super(node, placement);
    this.curve = new Bezier(parsePoints(this.a.points));
    this.designW = Math.max(1, designW);
    this.designH = Math.max(1, designH);
    this.bg = node.c?.find((c) => c.tag === 'SLIDERBACKGROUND')?.a;
    this.variable = this.a.value ?? 'none';
  }
  private scale(): [number, number] {
    return [this.rect.width / this.designW, this.rect.height / this.designH];
  }
  value(): number {
    return this.dragValue ?? numVar(this.variable);
  }
  /** VLC sliders go from the first control point (0) to the last (1). */
  private pointAt(v: number): [number, number] {
    const [sx, sy] = this.scale();
    const [x, y] = this.curve.at(v);
    return [this.rect.left + x * sx, this.rect.top + y * sy];
  }
  update(): void {
    const v = this.value();
    if (this.bg) {
      const id = this.bg.image;
      const b = bitmap(id);
      const nh = Math.max(1, num(this.bg.nbhoriz, 1));
      const nv = Math.max(1, num(this.bg.nbvert, 1));
      const ph = num(this.bg.padhoriz);
      const pv = num(this.bg.padvert);
      const fw = b ? Math.floor((b.w + ph) / nh - ph) : 0;
      const fh = b ? Math.floor((b.h + pv) / nv - pv) : 0;
      const g = sizeCanvas(this.dom, Math.max(this.rect.width, fw), Math.max(this.rect.height, fh));
      const img = images.get(id);
      if (b && img?.naturalWidth) {
        const k = Math.round(v * (nh * nv - 1));
        g.drawImage(img, (k % nh) * (fw + ph), Math.floor(k / nh) * (fh + pv), fw, fh, 0, 0, fw, fh);
      }
      this.dom.style.width = `${this.dom.width}px`;
      this.dom.style.height = `${this.dom.height}px`;
    } else sizeCanvas(this.dom, 1, 1);

    const id = this.dragValue !== null ? this.a.down : this.over ? this.a.over : this.a.up;
    const cid = bitmap(id) ? id : this.a.up;
    const c = bitmap(cid);
    const g = sizeCanvas(this.cursor, c?.w ?? 1, c?.h ?? 1);
    const enabled = this.variable.toLowerCase() !== 'time' || (state?.duration ?? 0) > 0;
    this.cursor.style.display = c && enabled ? '' : 'none';
    if (!c) return;
    drawBitmap(g, cid, 0, 0, c.w, c.h);
    const [x, y] = this.pointAt(v);
    Object.assign(this.cursor.style, { left: `${Math.round(x - c.w / 2)}px`, top: `${Math.round(y - c.h / 2)}px`, width: `${c.w}px`, height: `${c.h}px` });
  }
  override place(r: Box): void {
    this.rect = r;
    Object.assign(this.dom.style, { left: `${r.left}px`, top: `${r.top}px` });
  }
  private cursorHit(x: number, y: number): boolean {
    if (this.cursor.style.display === 'none') return false;
    const l = parseFloat(this.cursor.style.left);
    const t = parseFloat(this.cursor.style.top);
    return alphaAt(this.cursor, x - l, y - t);
  }
  private nearest(x: number, y: number) {
    const [sx, sy] = this.scale();
    return this.curve.nearest(x - this.rect.left, y - this.rect.top, sx, sy);
  }
  override hit(x: number, y: number): boolean {
    if (this.cursorHit(x, y)) return true;
    return this.nearest(x, y).dist <= Math.max(2, num(this.a.thickness, 10) / 2);
  }
  override down(m: Mouse): void {
    this.dragValue = this.nearest(m.x, m.y).t;
    setNumVar(this.variable, this.dragValue, false);
    this.update();
  }
  override move(m: Mouse, pressed: boolean): void {
    if (pressed && this.dragValue !== null) {
      this.dragValue = this.nearest(m.x, m.y).t;
      setNumVar(this.variable, this.dragValue, false);
      this.update();
    } else if (!this.over) {
      this.over = true;
      this.update();
    }
  }
  override up(): void {
    if (this.dragValue !== null) setNumVar(this.variable, this.dragValue, true);
    this.dragValue = null;
    this.update();
  }
  override leave(): void {
    if (this.over && this.dragValue === null) {
      this.over = false;
      this.update();
    }
  }
  override wheel(dy: number): void {
    setNumVar(this.variable, this.value() + (dy < 0 ? 0.05 : -0.05), true);
  }
  override tooltip(): string {
    return formatText(this.a.tooltiptext ?? '', textVars());
  }
}

/** RadialSlider: a frame strip ("sequence") chosen by value; dragging turns it around its centre. */
class RadialCtl extends Ctl {
  readonly dom = makeCanvas();
  private drag: number | null = null;
  private frames(): number {
    return Math.max(1, num(this.a.nbimages, 1));
  }
  private frameH(): number {
    const b = bitmap(this.a.sequence);
    return b ? Math.floor((b.h * b.frames) / this.frames()) : 0;
  }
  update(): void {
    const b = bitmap(this.a.sequence);
    const img = images.get(this.a.sequence ?? '');
    const h = this.frameH();
    const g = sizeCanvas(this.dom, b?.w ?? 1, h || 1);
    this.dom.style.width = `${this.dom.width}px`;
    this.dom.style.height = `${this.dom.height}px`;
    if (!b || !img?.naturalWidth) return;
    const k = Math.round((this.drag ?? numVar(this.a.value ?? 'none')) * (this.frames() - 1));
    g.drawImage(img, 0, k * h, b.w, h, 0, 0, b.w, h);
  }
  override place(r: Box): void {
    const b = bitmap(this.a.sequence);
    this.rect = { ...r, width: b?.w ?? r.width, height: this.frameH() || r.height };
    Object.assign(this.dom.style, { left: `${r.left}px`, top: `${r.top}px` });
  }
  override hit(x: number, y: number): boolean {
    return super.hit(x, y) && alphaAt(this.dom, x - this.rect.left, y - this.rect.top);
  }
  /** Angle clockwise from straight down, in degrees, mapped onto min…max angle. */
  private valueAt(m: Mouse): number {
    const cx = this.rect.left + this.rect.width / 2;
    const cy = this.rect.top + this.rect.height / 2;
    const deg = ((Math.atan2(-(m.x - cx), m.y - cy) * 180) / Math.PI + 360) % 360;
    const min = num(this.a.minangle, 0);
    const max = num(this.a.maxangle, 360);
    return Math.max(0, Math.min(1, (deg - min) / (max - min || 1)));
  }
  override down(m: Mouse): void {
    this.drag = this.valueAt(m);
    setNumVar(this.a.value ?? 'none', this.drag, false);
    this.update();
  }
  override move(m: Mouse, pressed: boolean): void {
    if (!pressed || this.drag === null) return;
    this.drag = this.valueAt(m);
    setNumVar(this.a.value ?? 'none', this.drag, false);
    this.update();
  }
  override up(): void {
    if (this.drag !== null) setNumVar(this.a.value ?? 'none', this.drag, true);
    this.drag = null;
    this.update();
  }
  override wheel(dy: number): void {
    setNumVar(this.a.value ?? 'none', numVar(this.a.value ?? 'none') + (dy < 0 ? 0.05 : -0.05), true);
  }
  override tooltip(): string {
    return formatText(this.a.tooltiptext ?? '', textVars());
  }
}

/** Text with $-variables; scrolls when it does not fit (scrolling="auto"). */
class TextCtl extends Ctl {
  readonly dom = document.createElement('div');
  private span = document.createElement('span');
  private last = '';
  /** A <BitmapFont>: the text is drawn from its glyph image (VLC ignores `color` then). */
  private bmp?: { img: HTMLImageElement; m: BitmapFontMetrics };
  constructor(node: VltNode, placement: Placement) {
    super(node, placement);
    const f = fontOf(this.a.font);
    this.dom.className = 'vlt-c vlt-text';
    this.dom.appendChild(this.span);
    Object.assign(this.dom.style, { font: `${f.size}px ${f.family}`, color: this.a.color ?? '#000000', height: `${lineHeight(f)}px` });
    if (f.bitmap) {
      const img = new Image();
      img.onload = () => {
        this.last = '';
        if (this.shown) this.update();
      };
      img.src = f.bitmap.url;
      this.bmp = { img, m: bitmapFontMetrics(f.bitmap.kind) };
      Object.assign(this.span.style, { display: 'inline-block', lineHeight: '0', verticalAlign: 'top' });
    }
  }
  private setText(text: string): void {
    if (!this.bmp) {
      this.span.textContent = text;
      return;
    }
    const { img, m } = this.bmp;
    const c = document.createElement('canvas');
    c.width = Math.max(1, bitmapTextWidth(text, m));
    c.height = m.height;
    c.style.imageRendering = 'pixelated';
    const g = c.getContext('2d')!;
    let x = 0;
    for (const ch of text) {
      const at = m.glyphs.get(ch);
      if (at && img.naturalWidth && at[0] + m.glyphW <= img.naturalWidth && at[1] + m.height <= img.naturalHeight) {
        g.drawImage(img, at[0], at[1], m.glyphW, m.height, x, 0, m.glyphW, m.height);
      }
      x += at ? m.advance : m.skip;
    }
    this.span.replaceChildren(c);
  }
  update(): void {
    const text = formatText(this.a.text ?? '', textVars());
    if (text === this.last && this.dom.isConnected) return;
    this.last = text;
    this.setText(text);
    this.span.getAnimations().forEach((a) => a.cancel());
    const box = this.rect.width;
    const w = this.span.offsetWidth;
    const scroll = (this.a.scrolling ?? 'auto').toLowerCase() !== 'none' && w > box && box > 0;
    const align = (this.a.alignment ?? 'left').toLowerCase();
    this.span.style.marginLeft = scroll || align === 'left' ? '0' : align === 'right' ? `${box - w}px` : `${(box - w) / 2}px`;
    if (scroll) {
      // Scrolls the text out to the left and back in, like VLC's text ticker.
      this.setText(`${text}   ${text}   `);
      const period = this.span.offsetWidth / 2;
      this.span.animate([{ transform: 'translateX(0)' }, { transform: `translateX(-${period}px)` }], { duration: period * 40, iterations: Infinity });
    }
  }
  override place(r: Box): void {
    super.place({ ...r, height: lineHeight(fontOf(this.a.font)) });
    this.last = '';
  }
  /** Text lies on top of title bars: let the mouse reach what is under it (VLC only hits its glyphs). */
  override hit(): boolean {
    return false;
  }
  override tooltip(): string {
    return this.a.help ?? '';
  }
}
const lineHeight = (f: VltFont) => (f.bitmap ? bitmapFontMetrics(f.bitmap.kind).height : Math.ceil(f.size * 1.25));

/** One row of a Playlist / Playtree: an album node of the tree, or a playlist entry. */
type ListRow = { node: string; label: string; first: number; last: number; open: boolean } | { item: number; depth: number };
/** Album nodes the user closed (by name; they stay closed while the playlist changes). */
const closedNodes = new Set<string>();

/**
 * Playlist / Playtree: rows of the player's playlist. A Playtree (unless `flat`) shows it as a
 * tree, the way VLC does: runs of two or more tracks from the same album become a node, drawn
 * with openimage / closedimage and opened or closed by a click; tracks are drawn with itemimage,
 * indented under their node.
 */
class ListCtl extends Ctl {
  readonly dom = document.createElement('div');
  private anchor = -1;
  constructor(node: VltNode, placement: Placement) {
    super(node, placement);
    const f = fontOf(this.a.font);
    this.dom.className = 'vlt-c vlt-list';
    Object.assign(this.dom.style, { font: `${f.size}px ${f.family}`, color: this.a.fgcolor ?? '#000000' });
    const bg = bitmap(this.a.bgimage);
    if (bg) Object.assign(this.dom.style, { backgroundImage: `url("${bg.url}")`, backgroundRepeat: 'repeat' });
  }
  private get isTree(): boolean {
    return this.node.tag === 'PLAYTREE' && !bool(this.a.flat);
  }
  private rows(): ListRow[] {
    const list = state?.playlist ?? [];
    if (!this.isTree) return list.map((_, i) => ({ item: i, depth: 0 }));
    const out: ListRow[] = [];
    for (let i = 0; i < list.length; ) {
      const album = list[i].album?.trim();
      let j = i + 1;
      while (album && j < list.length && list[j].album?.trim() === album) j++;
      if (!album || j - i < 2) {
        out.push({ item: i, depth: 0 });
        i++;
        continue;
      }
      const artists = new Set(list.slice(i, j).map((t) => t.artist).filter(Boolean));
      const label = artists.size === 1 ? `${[...artists][0]} - ${album}` : album;
      const open = !closedNodes.has(label);
      out.push({ node: label, label, first: i, last: j - 1, open });
      if (open) for (let k = i; k < j; k++) out.push({ item: k, depth: 1 });
      i = j;
    }
    return out;
  }
  private rowH(): number {
    const icons = ['itemimage', 'openimage', 'closedimage'].map((k) => (this.isTree ? bitmap(this.a[k])?.h ?? 0 : 0));
    return Math.max(lineHeight(fontOf(this.a.font)), ...icons);
  }
  private firstRow(n: number): number {
    const visible = Math.floor(this.rect.height / this.rowH());
    return Math.round(listScroll * Math.max(0, n - visible));
  }
  private iconEl(b: VltBitmap | undefined, fallback: string, indent: number): HTMLElement {
    const ic = document.createElement('span');
    const w = b?.w ?? 12;
    Object.assign(ic.style, { display: 'inline-block', width: `${w}px`, verticalAlign: 'middle', marginRight: '3px', marginLeft: `${indent}px` });
    if (b) Object.assign(ic.style, { height: `${b.h}px`, backgroundImage: `url("${b.url}")`, backgroundRepeat: 'no-repeat' });
    else ic.textContent = fallback;
    return ic;
  }
  update(): void {
    const list = state?.playlist ?? [];
    const all = this.rows();
    const h = this.rowH();
    const first = this.firstRow(all.length);
    const count = Math.min(all.length - first, Math.ceil(this.rect.height / h));
    const rows: HTMLElement[] = [];
    const hasBg = !!bitmap(this.a.bgimage);
    const item = this.isTree ? bitmap(this.a.itemimage) : undefined;
    const indent = item?.w ?? bitmap(this.a.openimage)?.w ?? 12;
    for (let k = 0; k < count; k++) {
      const r = all[first + k];
      const row = document.createElement('div');
      row.style.height = row.style.lineHeight = `${h}px`;
      if ('node' in r) {
        row.textContent = r.label;
        row.prepend(this.iconEl(bitmap(this.a[r.open ? 'openimage' : 'closedimage']), r.open ? '▾' : '▸', 0));
        if (!hasBg) row.style.background = ((first + k) % 2 ? this.a.bgcolor2 : this.a.bgcolor1) ?? '#FFFFFF';
      } else {
        const i = r.item;
        const it = list[i];
        const name = [it.artist, it.title].filter(Boolean).join(' - ') || it.fileName || it.url.split(/[\\/]/).pop();
        row.textContent = this.isTree ? `${r.depth ? it.title || name : name}` : `${i + 1}. ${name}`;
        if (item || r.depth) row.prepend(this.iconEl(item, '', r.depth * indent));
        if (i === state?.index) row.style.color = this.a.playcolor ?? '#FF0000';
        if (selection.has(i)) row.style.background = this.a.selcolor ?? '#0000FF';
        else if (!hasBg) row.style.background = ((first + k) % 2 ? this.a.bgcolor2 : this.a.bgcolor1) ?? '#FFFFFF';
      }
      rows.push(row);
    }
    this.dom.replaceChildren(...rows);
    if (!hasBg && !count) this.dom.style.background = this.a.bgcolor1 ?? '#FFFFFF';
  }
  private rowAt(m: Mouse): ListRow | undefined {
    const all = this.rows();
    return all[this.firstRow(all.length) + Math.floor((m.y - this.rect.top) / this.rowH())];
  }
  override down(m: Mouse): void {
    const r = this.rowAt(m);
    if (r && 'node' in r) {
      // A click on an album opens or closes it.
      if (r.open) closedNodes.add(r.node);
      else closedNodes.delete(r.node);
      return render();
    }
    const i = r ? r.item : -1;
    if (i < 0) {
      selection.clear();
    } else if (m.e.shiftKey && this.anchor >= 0) {
      selection.clear();
      for (let k = Math.min(this.anchor, i); k <= Math.max(this.anchor, i); k++) selection.add(k);
    } else if (m.e.ctrlKey) {
      if (!selection.delete(i)) selection.add(i);
      this.anchor = i;
    } else {
      selection.clear();
      selection.add(i);
      this.anchor = i;
    }
    render();
  }
  override dbl(m: Mouse): void {
    const r = this.rowAt(m);
    // An album plays from its first track (its two clicks opened and closed it again).
    if (r) sk.player.playIndex('node' in r ? r.first : r.item);
  }
  override wheel(dy: number): void {
    const n = this.rows().length;
    const visible = Math.floor(this.rect.height / this.rowH());
    if (n <= visible) return;
    listScroll = Math.max(0, Math.min(1, listScroll + (Math.sign(dy) * 3) / (n - visible)));
    render();
  }
  override tooltip(): string {
    return this.a.help ?? '';
  }
}

/** Video: the player shows the picture under this region (data-video). */
class VideoCtl extends Ctl {
  readonly dom = document.createElement('div');
  constructor(node: VltNode, placement: Placement) {
    super(node, placement);
    this.dom.className = 'vlt-c';
    this.dom.dataset.video = '';
    this.dom.style.background = 'transparent';
  }
  update(): void {}
  override dbl(): void {
    sk.video.toggleFullscreen();
  }
}

// ───────────── layouts and windows ─────────────

/** A Panel or a control, with its children for panels. */
interface LNode {
  placement: Placement;
  panel?: LNode[];
  ctl?: Ctl;
}

class Layout {
  readonly id: string;
  readonly limits: ReturnType<typeof layoutLimits>;
  width: number;
  height: number;
  readonly tree: LNode[] = [];
  readonly controls: Ctl[] = [];
  readonly dom = document.createElement('div');
  constructor(readonly node: VltNode) {
    this.id = node.a.id ?? '';
    this.limits = layoutLimits(node.a);
    this.width = this.limits.width;
    this.height = this.limits.height;
    this.dom.className = 'vlt-panel';
    const design: Box = { left: 0, top: 0, width: this.width, height: this.height };
    this.build(node.c ?? [], this.tree, design, 0, 0);
  }

  private build(nodes: VltNode[], out: LNode[], box: Box, ox: number, oy: number): void {
    for (const n of nodes) {
      const a = n.a;
      if (n.tag === 'GROUP') {
        this.build(n.c ?? [], out, box, ox + num(a.x), oy + num(a.y));
        continue;
      }
      if (n.tag === 'ANCHOR') continue;
      const x = ox + num(a.x);
      const y = oy + num(a.y);
      let w = num(a.width, -1);
      let h = num(a.height, -1);
      const img = bitmap(a.image ?? a.up ?? a.up1 ?? a.sequence);
      let curve: Bezier | undefined;
      if (n.tag === 'SLIDER') {
        curve = new Bezier(parsePoints(a.points));
        if (w < 0) w = curve.width;
        if (h < 0) h = curve.height;
      }
      if (w < 0) w = img?.w ?? 0;
      if (h < 0) h = n.tag === 'TEXT' ? lineHeight(fontOf(a.font)) : (img?.h ?? 0);
      const placement = Placement.make(a.lefttop, a.rightbottom, x, y, w, h, box, bool(a.xkeepratio), bool(a.ykeepratio));
      if (n.tag === 'PANEL') {
        const children: LNode[] = [];
        this.build(n.c ?? [], children, placement.resolve(box), 0, 0);
        out.push({ placement, panel: children });
        continue;
      }
      let ctl: Ctl | undefined;
      switch (n.tag) {
        case 'IMAGE': ctl = new ImageCtl(n, placement); break;
        case 'BUTTON': ctl = new ButtonCtl(n, placement); break;
        case 'CHECKBOX': ctl = new CheckboxCtl(n, placement); break;
        case 'SLIDER': ctl = new SliderCtl(n, placement, w, h); break;
        case 'RADIALSLIDER': ctl = new RadialCtl(n, placement); break;
        case 'TEXT': ctl = new TextCtl(n, placement); break;
        case 'VIDEO': ctl = new VideoCtl(n, placement); break;
        case 'PLAYLIST': case 'PLAYTREE': ctl = new ListCtl(n, placement); break;
      }
      if (!ctl) continue;
      out.push({ placement, ctl });
      this.controls.push(ctl);
      this.dom.appendChild(ctl.dom);
      if (ctl instanceof SliderCtl) this.dom.appendChild(ctl.cursor);
      // A list's own scroll slider: placed like the list's siblings (VLC's skin parser gives it the
      // enclosing panel's offset, not the list's; default.vlt puts it right of its 469 px list at x 487).
      if (ctl instanceof ListCtl) {
        const sl = n.c?.find((c) => c.tag === 'SLIDER');
        if (sl) this.build([{ ...sl, a: { ...sl.a, value: sl.a.value ?? 'playlist.slider' } }], out, box, ox, oy);
      }
    }
  }

  /** Places every control for the current size. */
  relayout(): void {
    const walk = (nodes: LNode[], box: Box) => {
      for (const n of nodes) {
        const r = n.placement.resolve(box);
        if (n.panel) walk(n.panel, r);
        else n.ctl!.place(r);
      }
    };
    walk(this.tree, { left: 0, top: 0, width: this.width, height: this.height });
    Object.assign(this.dom.style, { width: `${this.width}px`, height: `${this.height}px` });
  }
}

class Win {
  readonly id: string;
  visible: boolean;
  readonly layouts: Layout[];
  active: Layout;
  readonly dom = document.createElement('div');
  left = 0;
  top = 0;
  /** Theme position (screen pixels), when the theme gives one. */
  readonly pos: { x: number; y: number } | null;
  /** Size and host position to restore, while maximized. */
  maximized: { w: number; h: number; x: number; y: number } | null = null;
  constructor(node: VltNode) {
    this.id = node.a.id ?? '';
    const placed = node.a.x !== undefined || node.a.y !== undefined;
    const centred = node.a.position !== undefined && node.a.position !== '-1';
    this.pos = placed && !centred ? { x: num(node.a.x), y: num(node.a.y) } : null;
    this.visible = bool(node.a.visible, true);
    this.layouts = (node.c ?? []).filter((c) => c.tag === 'LAYOUT').map((l) => new Layout(l));
    this.active = this.layouts[0];
    this.dom.className = 'vlt-win';
    root.appendChild(this.dom);
  }
}

const windows: Win[] = cfg.windows.map((w) => new Win(w));

/** Where the anchor (first visible) window sat inside the host window at the last compose. */
let anchorAt = { x: 0, y: 0 };

/**
 * Arranges the visible windows inside the one host window and sizes it to fit. The first is the
 * anchor; another goes where the theme puts it relative to the anchor (themes dock playlists and
 * equalizers at the main window's edges) when that overlaps nothing, otherwise below everything
 * placed so far. When something sits left of or above the anchor, the host window grows that way
 * and moves, so the anchor stays where it is on screen (`move: false` leaves that to the caller).
 */
function compose(opts: { move?: boolean } = {}): void {
  const shown = windows.filter((w) => w.visible && w.active);
  // Keep the player reachable when a theme hides everything.
  if (!shown.length && windows[0]) {
    windows[0].visible = true;
    return compose(opts);
  }
  const placed: Box[] = [];
  const overlaps = (r: Box) => placed.some((p) => r.left < p.left + p.width && p.left < r.left + r.width && r.top < p.top + p.height && p.top < r.top + r.height);
  const anchor = shown[0];
  let bottom = 0;
  for (const win of shown) {
    const lay = win.active;
    let r: Box = { left: 0, top: bottom, width: lay.width, height: lay.height };
    if (win !== anchor && win.pos && anchor.pos && !anchor.maximized && !win.maximized) {
      const themed = { ...r, left: win.pos.x - anchor.pos.x, top: win.pos.y - anchor.pos.y };
      if (!overlaps(themed)) r = themed;
    }
    placed.push(r);
    bottom = Math.max(bottom, r.top + r.height);
  }
  // Shift everything so the top-left-most window starts at (0, 0).
  const minX = Math.min(0, ...placed.map((r) => r.left));
  const minY = Math.min(0, ...placed.map((r) => r.top));
  let w = 0;
  let h = 0;
  shown.forEach((win, i) => {
    win.left = placed[i].left - minX;
    win.top = placed[i].top - minY;
    w = Math.max(w, win.left + placed[i].width);
    h = Math.max(h, win.top + placed[i].height);
  });
  for (const win of windows) {
    win.dom.replaceChildren();
    if (!shown.includes(win)) {
      win.dom.style.display = 'none';
      continue;
    }
    const lay = win.active;
    win.dom.style.display = '';
    win.dom.appendChild(lay.dom);
    Object.assign(win.dom.style, { left: `${win.left}px`, top: `${win.top}px`, width: `${lay.width}px`, height: `${lay.height}px` });
    lay.relayout();
  }
  w = Math.max(1, w);
  h = Math.max(1, h);
  Object.assign(root.style, { width: `${w}px`, height: `${h}px` });
  const at = { x: -minX, y: -minY };
  if (opts.move !== false && (at.x !== anchorAt.x || at.y !== anchorAt.y) && typeof sk.window.moveBy === 'function') {
    sk.window.moveBy(anchorAt.x - at.x, anchorAt.y - at.y);
  }
  anchorAt = at;
  sk.window.setSize(w, h);
  render();
  saveWindows();
}

// Which layout each window shows and whether it is open, kept between runs as VLC does (themes
// often start on a small layout: chaos's 14-pixel bars).
const WINDOWS_KEY = 'vlt.windows';
let windowsRestored = false;
let windowsSaved = '';
function restoreWindows(): void {
  windowsRestored = true;
  try {
    const saved = JSON.parse(sk.storage.get(WINDOWS_KEY) ?? '{}') as Record<string, { layout?: string; visible?: boolean }>;
    for (const w of windows) {
      const s = saved[w.id];
      if (!s) continue;
      const lay = w.layouts.find((l) => l.id === s.layout);
      if (lay) w.active = lay;
      if (typeof s.visible === 'boolean') w.visible = s.visible;
    }
  } catch {
    /* nothing saved, or not readable: the theme's own start */
  }
}
function saveWindows(): void {
  if (!windowsRestored) return;
  const v = JSON.stringify(Object.fromEntries(windows.map((w) => [w.id, { layout: w.active?.id, visible: w.visible }])));
  if (v === windowsSaved) return;
  windowsSaved = v;
  sk.storage.set(WINDOWS_KEY, v);
}

/**
 * <win>.maximize(): the window's layout grows to the screen's work area (within its size limits)
 * and the host window moves so it starts at the work area's corner; unmaximize() puts both back.
 */
function maximize(win: Win, on: boolean): void {
  const lay = win.active;
  if (on && !win.maximized) {
    if (typeof sk.window.moveTo !== 'function') return unsupported('maximize');
    win.maximized = { w: lay.width, h: lay.height, x: window.screenX, y: window.screenY };
    const scr = window.screen as Screen & { availLeft?: number; availTop?: number };
    const { minW, maxW, minH, maxH } = lay.limits;
    lay.width = Math.max(minW, Math.min(maxW, scr.availWidth));
    lay.height = Math.max(minH, Math.min(maxH, scr.availHeight));
    compose({ move: false });
    sk.window.moveTo((scr.availLeft ?? 0) - win.left, (scr.availTop ?? 0) - win.top);
  } else if (!on && win.maximized) {
    const m = win.maximized;
    win.maximized = null;
    lay.width = m.w;
    lay.height = m.h;
    compose({ move: false });
    sk.window.moveTo(m.x, m.y);
  }
  render();
}

// ───────────── resizing (Image action="resizeS / resizeE / resizeSE") ─────────────

function startResize(ctl: ImageCtl, act: string, m: Mouse): void {
  const win = windows.find((w) => w.visible && w.active.controls.includes(ctl));
  if (!win) return;
  const lay = win.active;
  const { minW, maxW, minH, maxH } = lay.limits;
  const sx = m.e.screenX;
  const sy = m.e.screenY;
  const w0 = lay.width;
  const h0 = lay.height;
  const horiz = act === 'resizee' || act === 'resizese';
  const vert = act === 'resizes' || act === 'resizese';
  const moveFn = (e: MouseEvent) => {
    const w = horiz ? Math.max(minW, Math.min(maxW, w0 + e.screenX - sx)) : w0;
    const h = vert ? Math.max(minH, Math.min(maxH, h0 + e.screenY - sy)) : h0;
    if (w === lay.width && h === lay.height) return;
    lay.width = w;
    lay.height = h;
    compose();
  };
  const upFn = () => {
    document.removeEventListener('mousemove', moveFn, true);
    document.removeEventListener('mouseup', upFn, true);
  };
  document.addEventListener('mousemove', moveFn, true);
  document.addEventListener('mouseup', upFn, true);
}

// ───────────── rendering and input ─────────────

function visibleControls(): { ctl: Ctl; win: Win }[] {
  const out: { ctl: Ctl; win: Win }[] = [];
  for (const win of windows) if (win.visible && win.active) for (const ctl of win.active.controls) if (ctl.shown) out.push({ ctl, win });
  return out;
}

function render(): void {
  for (const win of windows) {
    if (!win.visible || !win.active) continue;
    for (const ctl of win.active.controls) {
      const vis = ctl.visibleNow();
      ctl.shown = vis;
      ctl.dom.style.display = vis ? '' : 'none';
      if (ctl instanceof SliderCtl) ctl.cursor.style.display = vis ? '' : 'none';
      if (vis) ctl.update();
    }
    cutVideoHole(win.active);
  }
}

/**
 * VLC shows video in a window of its own above the skin, so the theme's images under (or over)
 * the video control never cover the picture; many themes put a backdrop or a "no video" image
 * there. Our <video> sits under the skin instead: while a picture plays, every other control
 * gets a hole where the video goes. (Clicks are tested on the window root, so they don't change.)
 */
function cutVideoHole(lay: Layout): void {
  const video = state?.video && !state.fullscreen ? lay.controls.find((c) => c instanceof VideoCtl && c.shown) : undefined;
  const v = video?.rect;
  for (const ctl of lay.controls) {
    let clip = '';
    if (v && ctl !== video) {
      const r = ctl.rect;
      const x1 = Math.max(v.left, r.left) - r.left;
      const y1 = Math.max(v.top, r.top) - r.top;
      const x2 = Math.min(v.left + v.width, r.left + r.width) - r.left;
      const y2 = Math.min(v.top + v.height, r.top + r.height) - r.top;
      if (x2 > x1 && y2 > y1) {
        clip = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1}px ${y1}px, ${x2}px ${y1}px, ${x2}px ${y2}px, ${x1}px ${y2}px, ${x1}px ${y1}px)`;
      }
    }
    if (ctl.dom.style.clipPath !== clip) ctl.dom.style.clipPath = clip;
  }
}

/** The topmost control under window coordinates (x, y). */
function controlAt(x: number, y: number): { ctl: Ctl; win: Win } | undefined {
  const list = visibleControls();
  for (let i = list.length - 1; i >= 0; i--) {
    const { ctl, win } = list[i];
    if (ctl.hit(x - win.left, y - win.top)) return list[i];
  }
  return undefined;
}

let hover: { ctl: Ctl; win: Win } | undefined;
let pressed: { ctl: Ctl; win: Win } | undefined;
const mouse = (e: MouseEvent, win: Win): Mouse => {
  const r = root.getBoundingClientRect();
  return { x: e.clientX - r.left - win.left, y: e.clientY - r.top - win.top, e };
};

document.addEventListener('mousedown', (e) => {
  if ((e.target as Element).closest?.('.vlt-menu')) return;
  closeMenu();
  if (e.button !== 0) return;
  const r = root.getBoundingClientRect();
  const hitCtl = controlAt(e.clientX - r.left, e.clientY - r.top);
  if (!hitCtl) return;
  e.preventDefault();
  pressed = hitCtl;
  hitCtl.ctl.down(mouse(e, hitCtl.win));
});
document.addEventListener('mousemove', (e) => {
  if (pressed) {
    const m = mouse(e, pressed.win);
    pressed.ctl.move(m, true);
    return;
  }
  const r = root.getBoundingClientRect();
  const h = controlAt(e.clientX - r.left, e.clientY - r.top);
  if (h?.ctl !== hover?.ctl) {
    hover?.ctl.leave();
    hover = h;
    const tip = h?.ctl.tooltip() ?? '';
    root.title = tip;
    if (local.help !== tip) {
      local.help = tip;
      render();
    }
  }
  if (h) h.ctl.move(mouse(e, h.win), false);
});
document.addEventListener('mouseup', (e) => {
  if (!pressed) return;
  const p = pressed;
  pressed = undefined;
  const m = mouse(e, p.win);
  p.ctl.up(m, p.ctl.hit(m.x, m.y));
});
document.addEventListener('mouseleave', () => {
  hover?.ctl.leave();
  hover = undefined;
});
document.addEventListener('dblclick', (e) => {
  const r = root.getBoundingClientRect();
  const h = controlAt(e.clientX - r.left, e.clientY - r.top);
  if (h) h.ctl.dbl(mouse(e, h.win));
});
document.addEventListener(
  'wheel',
  (e) => {
    const r = root.getBoundingClientRect();
    const h = controlAt(e.clientX - r.left, e.clientY - r.top);
    if (h) {
      e.preventDefault();
      h.ctl.wheel(e.deltaY);
    }
  },
  { passive: false },
);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Delete') deleteSelected();
  else if (e.key === 'Escape') closeMenu();
});
// The theme's right-click is the player menu (VLC shows its own popup there too). The SDK
// opens it already: asking a second time made Windows close the menu as it opened.

// ───────────── start ─────────────

let lastPlaylist = '';
/** The skin's storage is readable from the first state on. */
let firstState: () => void = () => {};
const gotState = new Promise<void>((resolve) => (firstState = resolve));
sk.on('state', (s) => {
  state = s;
  firstState();
  // Selections refer to positions: forget them when the playlist changes.
  const key = s.playlist.map((t) => t.url).join('\n');
  if (key !== lastPlaylist) {
    lastPlaylist = key;
    selection.clear();
  }
  render();
});

// Animated bitmaps (nbframes / fps) are redrawn on a shared tick.
setInterval(() => {
  for (const { ctl } of visibleControls()) if (ctl.animated()) ctl.update();
}, 50);

void Promise.all([loadImages(), gotState]).then(() => {
  restoreWindows();
  compose();
  if (cfg.about) console.info(`[vlc skin] ${cfg.about.replace(/\n/g, ' · ')}`);
});

// Debug runs (tests/sweep): the play / pause / stop buttons, with a point each that hits them.
(window as unknown as { __skinampControlsExtra: () => { action: string; window: string; x: number; y: number }[] }).__skinampControlsExtra = () => {
  const out: { action: string; window: string; x: number; y: number }[] = [];
  const r = root.getBoundingClientRect();
  for (const { ctl, win } of visibleControls()) {
    // A checkbox does both of its actions at the same spot (play / pause is often one checkbox).
    const actions = (ctl instanceof CheckboxCtl ? [ctl.a.action1, ctl.a.action2] : [ctl.a.action])
      .map((a) => /vlc\.(play|pause|stop)\(\)/i.exec(a ?? '')?.[1].toLowerCase())
      .filter((a): a is string => !!a);
    if (!actions.length) continue;
    const { left, top, width, height } = ctl.rect;
    // The middle when it's the topmost control there, else the first point on a coarse grid
    // where it is (Airflow opens with its FILE menu over the play button: none then).
    let p: [number, number] | null = null;
    for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]]) {
      const x = left + width * fx;
      const y = top + height * fy;
      if (controlAt(win.left + x, win.top + y)?.ctl === ctl) {
        p = [x, y];
        break;
      }
    }
    if (p) for (const action of actions) out.push({ action, window: '', x: r.left + win.left + p[0], y: r.top + win.top + p[1] });
  }
  return out;
};
