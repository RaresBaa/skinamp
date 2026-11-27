// Containers: each <container> is a window holding one of its <layout>s at a time (normal,
// shade…). The main container lives in the skin's own window; the others open their own
// (skinamp.window.open) and move their layout's element into it. Windows snap to each other
// and to the screen edges, and the ones docked to the main window move with it, as in Winamp.
// Visibility, current layout and position are remembered in skinamp.storage.
import type { WalNode } from './config';
import { bool, dispatch, num, setUiScale, sk, uiScale } from './ctx';
import type { Layout } from './gui';

const SNAP = 10;
const STORE_KEY = 'wal:windows';
const SCALE_KEY = 'wal:scale';

interface Saved {
  v?: boolean;
  l?: string;
  x?: number;
  y?: number;
}
let saved: Record<string, Saved> = {};
export function loadSaved(): void {
  try {
    saved = JSON.parse(sk.storage.get(STORE_KEY) ?? '{}') ?? {};
  } catch {
    saved = {};
  }
  const sc = Number(sk.storage.get(SCALE_KEY));
  if (sc === 2) setUiScale(2);
}

/** Double size (Ctrl+D): every window at twice its size, the docked ones kept docked. */
export function setScale(s: number): void {
  const old = uiScale;
  if (s === old || !(s > 0)) return;
  syncMain();
  const m = mainContainer?.pos ?? [window.screenX, window.screenY];
  setUiScale(s);
  for (const c of containers) {
    if (c === mainContainer || !c.pos) continue;
    c.pos = [Math.round(m[0] + ((c.pos[0] - m[0]) * s) / old), Math.round(m[1] + ((c.pos[1] - m[1]) * s) / old)];
  }
  for (const c of containers) c.rescale();
  sk.storage.set(SCALE_KEY, String(s));
  save();
}
let saveTimer = 0;
function save(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const out: Record<string, Saved> = {};
    for (const c of containers) {
      if (c.dynamic) continue;
      out[c.id.toLowerCase()] = { v: c.visible, l: c.cur?.id, x: c.pos?.[0], y: c.pos?.[1] };
    }
    sk.storage.set(STORE_KEY, JSON.stringify(out));
  }, 300);
}

export const containers: Container[] = [];
/** Every document a window of the skin lives in. */
export const docs = new Set<Document>([document]);
const docHooks: ((d: Document) => void)[] = [];
export function onEveryDoc(fn: (d: Document) => void): void {
  docHooks.push(fn);
  docs.forEach(fn);
}

let mainContainer: Container | null = null;
/** Called when a layout appears on screen (its objects' scripts get onResize, as in Winamp). */
let layoutShown: (l: Layout) => void = () => {};
export function setLayoutShownHook(fn: (l: Layout) => void): void {
  layoutShown = fn;
}
/** Called when a layout leaves the screen (window hidden, or switched to another layout). */
let layoutHidden: (l: Layout) => void = () => {};
export function setLayoutHiddenHook(fn: (l: Layout) => void): void {
  layoutHidden = fn;
}

/**
 * Layouts not on screen wait here, still laid out (hidden, off to the side), so scripts can
 * measure their objects.
 */
const parking = document.createElement('div');
parking.style.cssText = 'position:absolute;left:-30000px;top:0;visibility:hidden;pointer-events:none';
document.body.appendChild(parking);
const park = (el: HTMLElement) => parking.appendChild(el);
const canPopup = typeof sk.window.open === 'function';

export class Container {
  id: string;
  name: string;
  layouts: Layout[] = [];
  cur: Layout | null = null;
  visible = false;
  dynamic = false;
  /** Top-left corner on the screen. */
  pos: [number, number] | null = null;
  private popup: Window | null = null;
  private host: HTMLElement | null = null;
  private placed = '';

  constructor(readonly node: WalNode) {
    this.id = node.a.id ?? `container${containers.length}`;
    this.name = node.a.name ?? this.id;
    containers.push(this);
  }

  get isMain(): boolean {
    return this === mainContainer;
  }

  /** The window's name for skinamp.window.open. */
  private winName(): string {
    return `wal-${this.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 22) || 'win'}-${containers.indexOf(this)}`;
  }

  addLayout(l: Layout): void {
    l.container = this;
    this.layouts.push(l);
    park(l.el);
  }

  /** Initial state: the saved one, else the XML's default_visible / first layout. */
  start(): void {
    const s = saved[this.id.toLowerCase()];
    const want = s?.l ? this.layouts.find((l) => l.id.toLowerCase() === s.l!.toLowerCase()) : undefined;
    this.cur = want ?? this.layouts[0] ?? null;
    if (s?.x != null && s?.y != null) this.pos = [s.x, s.y];
    // A dynamic container is a template Winamp instantiates for a component that needs a frame
    // (hold="@all@", name=":componenttitle"); it never opens by itself at startup.
    const vis = this.isMain || (!this.dynamic && (s?.v ?? bool(this.node.a.default_visible, true)));
    if (vis) this.show();
  }

  show(): void {
    if (!this.cur) this.cur = this.layouts[0] ?? null;
    if (!this.cur) return;
    const wasVisible = this.visible;
    this.visible = true;
    this.mount();
    if (!wasVisible) dispatch(this, 'onshowlayout', [this.cur]);
    save();
  }

  hide(): void {
    if (!this.visible) return;
    if (this.isMain) {
      sk.window.close();
      return;
    }
    this.visible = false;
    const l = this.cur;
    this.unmount();
    if (l) {
      dispatch(this, 'onhidelayout', [l]);
      layoutHidden(l);
    }
    save();
  }

  toggle(): void {
    if (this.visible) this.hide();
    else this.show();
  }

  switchTo(id: string): void {
    const next = this.layouts.find((l) => l.id.toLowerCase() === String(id).toLowerCase());
    if (!next || next === this.cur) return;
    const old = this.cur;
    dispatch(this, 'onbeforeswitchtolayout', [old, next]);
    if (old) park(old.el);
    if (old && this.visible) layoutHidden(old);
    this.cur = next;
    if (this.visible) this.mount();
    dispatch(this, 'onswitchtolayout', [next]);
    save();
  }

  /** Puts the current layout in its window (opening it if needed) and sizes the window. */
  private mount(): void {
    const l = this.cur!;
    const was = l.el.parentElement;
    this.mountIn(l);
    if (l.el.parentElement !== was) layoutShown(l);
  }

  private mountIn(l: Layout): void {
    applyScale(l);
    if (this.isMain || !canPopup) {
      this.host = document.body;
      if (l.el.parentElement !== document.body) {
        for (const o of this.layouts) if (o !== l) park(o.el);
        document.body.appendChild(l.el);
      }
      if (this.isMain) {
        sk.window.setSize(...scaled(l));
        this.pos = [window.screenX, window.screenY];
      } else {
        // No separate windows (other hosts, the test harness): drawn where they would be.
        this.pos ??= defaultPos(this, l);
        this.place();
      }
      return;
    }
    this.pos ??= defaultPos(this, l);
    if (!this.popup || this.popup.closed) {
      const [x, y] = this.pos;
      const [width, height] = scaled(l);
      // ":componenttitle" is a placeholder Winamp fills with the hosted component's name.
      const win = sk.window.open(this.winName(), { x, y, width, height }, `${window.WAL.name} - ${this.name.startsWith(':') ? this.id : this.name}`);
      if (!win) {
        this.visible = false;
        return;
      }
      this.popup = win;
      this.placed = `${x},${y},${width},${height}`;
      const d = win.document;
      d.body.style.margin = '0';
      docs.add(d);
      docHooks.forEach((fn) => fn(d));
      this.watchFocus(win);
      win.addEventListener('pagehide', () => {
        if (this.popup !== win) return;
        this.popup = null;
        docs.delete(d);
        for (const o of this.layouts) park(o.el);
        if (this.visible) {
          this.visible = false;
          save();
        }
      });
    }
    const body = this.popup.document.body;
    this.host = body;
    for (const o of this.layouts) if (o !== l) park(o.el);
    if (l.el.parentElement !== body) body.appendChild(l.el);
    this.place();
  }

  private unmount(): void {
    for (const l of this.layouts) park(l.el);
    if (this.popup && !this.popup.closed) sk.window.closeWindow(this.winName());
    this.popup = null;
    this.host = null;
  }

  /** The current layout changed size: resize its window. */
  layoutResized(l: Layout): void {
    if (l !== this.cur || !this.visible || !this.host) return;
    if (this.isMain) sk.window.setSize(...scaled(l));
    else this.place();
  }

  /** The scale changed: redraw the layout at it and resize the window. */
  rescale(): void {
    for (const l of this.layouts) applyScale(l);
    const l = this.cur;
    if (!l || !this.visible || !this.host) return;
    if (this.isMain) sk.window.setSize(...scaled(l));
    this.place();
  }

  /** Whether this window has the focus (objects with activealpha / inactivealpha change). */
  active = false;
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    for (const l of this.layouts) l.setActive(on);
  }
  /** Follows the focus of the window this container lives in. */
  watchFocus(win: Window): void {
    win.addEventListener('focus', () => this.setActive(true));
    win.addEventListener('blur', () => this.setActive(false));
    this.setActive(win.document.hasFocus());
  }

  /** Moves / resizes this container's window to `pos` and the layout's size. */
  place(): void {
    const l = this.cur;
    if (!l || !this.pos || !this.visible) return;
    const [x, y] = this.pos;
    if (this.isMain) {
      const key = `${x},${y}`;
      if (key !== this.placed) {
        this.placed = key;
        sk.window.moveTo(x, y);
      }
      return;
    }
    if (!canPopup) {
      const m = mainContainer?.pos ?? [0, 0];
      l.el.style.left = `${x - m[0]}px`;
      l.el.style.top = `${y - m[1]}px`;
      return;
    }
    if (!this.popup) return;
    const [w, h] = scaled(l);
    const key = `${x},${y},${w},${h}`;
    if (key === this.placed) return;
    this.placed = key;
    sk.window.setBounds(this.winName(), x, y, w, h);
  }

  screenPos(): [number, number] {
    if (this.isMain) return [window.screenX, window.screenY];
    return this.pos ?? [0, 0];
  }

  moveLayoutTo(_l: Layout, x: number, y: number): void {
    this.pos = [Math.round(x), Math.round(y)];
    this.place();
    save();
  }

  /** The window's size on the screen (double size included). */
  size(): [number, number] {
    return this.cur ? scaled(this.cur) : [0, 0];
  }

  /** Drags the window (the main one brings the windows docked to it along). */
  startMove(e: MouseEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    syncMain();
    const group = this.isMain ? dockedTo(this) : new Set<Container>([this]);
    const start = new Map<Container, [number, number]>();
    for (const g of group) if (g.pos) start.set(g, [...g.pos]);
    const [ax, ay] = this.pos ?? this.screenPos();
    const view = e.view ?? window;
    sk.window.startDrag(e, (x, y) => {
      const [dx, dy] = snap(group, start, Math.round(x - ax), Math.round(y - ay), view.screen);
      for (const [g, [sx, sy]] of start) {
        g.pos = [sx + dx, sy + dy];
        g.place();
      }
    });
    const doc = (e.target as Node | null)?.ownerDocument ?? document;
    const up = () => {
      doc.removeEventListener('mouseup', up, true);
      for (const g of group) if (g.cur) dispatch(g.cur, 'onmove');
      save();
    };
    doc.addEventListener('mouseup', up, true);
  }

  /** Resizes the layout from a resize="…" handle. */
  startResize(e: MouseEvent, dir: string): void {
    const l = this.cur;
    if (!l || e.button !== 0) return;
    e.preventDefault();
    const d = dir.toLowerCase();
    const sx = e.screenX;
    const sy = e.screenY;
    const w0 = l.W;
    const h0 = l.H;
    const [x0, y0] = this.pos ?? this.screenPos();
    const doc = (e.target as Node | null)?.ownerDocument ?? document;
    const move = (ev: MouseEvent) => {
      // Layout units: the window is drawn at uiScale.
      const dx = (ev.screenX - sx) / uiScale;
      const dy = (ev.screenY - sy) / uiScale;
      let w = w0;
      let h = h0;
      let x = x0;
      let y = y0;
      if (d.includes('right')) w = w0 + dx;
      if (d.includes('left')) {
        w = w0 - dx;
        x = x0 + dx;
      }
      if (d.includes('bottom')) h = h0 + dy;
      if (d.includes('top')) {
        h = h0 - dy;
        y = y0 + dy;
      }
      const minW = num(l.a.minimum_w, 20);
      const minH = num(l.a.minimum_h, 14);
      if (w < minW) {
        if (d.includes('left')) x -= minW - w;
        w = minW;
      }
      if (h < minH) {
        if (d.includes('top')) y -= minH - h;
        h = minH;
      }
      l.w = w;
      l.h = h;
      l.relayout();
      // The window's corner moves in screen pixels.
      x = Math.round(x0 + (x - x0) * uiScale);
      y = Math.round(y0 + (y - y0) * uiScale);
      if (x !== this.screenPos()[0] || y !== this.screenPos()[1]) {
        this.pos = [x, y];
        this.place();
      }
    };
    const up = () => {
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mouseup', up, true);
      dispatch(l, 'onuserresize', [l.L, l.T, l.W, l.H]);
      save();
    };
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  }

  // ───── MAKI: Container ─────
  m_show() { this.show(); }
  m_hide() { this.hide(); }
  m_close() { this.hide(); }
  m_toggle() { this.toggle(); }
  m_isvisible() { return this.visible; }
  m_switchtolayout(id: string) { this.switchTo(id); }
  m_getlayout(id: string) { return this.layouts.find((l) => l.id.toLowerCase() === String(id).toLowerCase()) ?? null; }
  m_getcurlayout() { return this.cur; }
  m_getnumlayouts() { return this.layouts.length; }
  m_enumlayout(i: number) { return this.layouts[i] ?? null; }
  m_getid() { return this.id; }
  m_getname() { return this.name; }
  m_setname(n: string) { this.name = String(n); }
  m_getguid() { return ''; }
  m_isdynamic() { return this.dynamic; }
  m_getclassname() { return 'Container'; }
  m_onswitchtolayout() {}
  m_onbeforeswitchtolayout() {}
  m_onhidelayout() {}
  m_onshowlayout() {}
}

export function setMain(c: Container | null): void {
  mainContainer = c;
  c?.watchFocus(window);
}

const scaled = (l: Layout): [number, number] => [Math.round(l.W * uiScale), Math.round(l.H * uiScale)];
function applyScale(l: Layout): void {
  l.el.style.transformOrigin = '0 0';
  l.el.style.transform = uiScale === 1 ? '' : `scale(${uiScale})`;
}

function syncMain(): void {
  if (mainContainer) mainContainer.pos = [window.screenX, window.screenY];
}

type R = { l: number; t: number; r: number; b: number };
const rectOf = (c: Container, at = c.pos): R | null => {
  if (!at || !c.visible || !c.cur) return null;
  const [w, h] = c.size();
  return { l: at[0], t: at[1], r: at[0] + w, b: at[1] + h };
};
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
const touching = (a: R, b: R) =>
  ((Math.abs(a.r - b.l) <= 1 || Math.abs(b.r - a.l) <= 1) && overlaps(a.t, a.b, b.t, b.b)) ||
  ((Math.abs(a.b - b.t) <= 1 || Math.abs(b.b - a.t) <= 1) && overlaps(a.l, a.r, b.l, b.r));

function dockedTo(from: Container): Set<Container> {
  const group = new Set<Container>([from]);
  const todo = [from];
  while (todo.length) {
    const a = rectOf(todo.pop()!);
    if (!a) continue;
    for (const c of containers) {
      if (group.has(c)) continue;
      const b = rectOf(c);
      if (b && touching(a, b)) {
        group.add(c);
        todo.push(c);
      }
    }
  }
  return group;
}

function snap(group: Set<Container>, start: Map<Container, [number, number]>, dx: number, dy: number, scr: Screen): [number, number] {
  const others = containers.filter((c) => !group.has(c)).map((c) => rectOf(c)).filter((r): r is R => !!r);
  const s = scr as Screen & { availLeft?: number; availTop?: number };
  const area: R = { l: s.availLeft ?? 0, t: s.availTop ?? 0, r: (s.availLeft ?? 0) + s.availWidth, b: (s.availTop ?? 0) + s.availHeight };
  let bx = SNAP + 1;
  let by = SNAP + 1;
  let cx = 0;
  let cy = 0;
  const tryX = (d: number) => {
    if (Math.abs(d) < Math.abs(bx)) (bx = d), (cx = d);
  };
  const tryY = (d: number) => {
    if (Math.abs(d) < Math.abs(by)) (by = d), (cy = d);
  };
  for (const c of group) {
    const st = start.get(c);
    if (!st) continue;
    const r = rectOf(c, [st[0] + dx, st[1] + dy]);
    if (!r) continue;
    for (const o of others) {
      if (overlaps(r.t, r.b, o.t - SNAP, o.b + SNAP)) [o.r - r.l, o.l - r.r, o.l - r.l, o.r - r.r].forEach(tryX);
      if (overlaps(r.l, r.r, o.l - SNAP, o.r + SNAP)) [o.b - r.t, o.t - r.b, o.t - r.t, o.b - r.b].forEach(tryY);
    }
    [area.l - r.l, area.r - r.r].forEach(tryX);
    [area.t - r.t, area.b - r.b].forEach(tryY);
  }
  return [dx + cx, dy + cy];
}

/** Where a window opens the first time: its default_x / default_y, else under the main window. */
function defaultPos(c: Container, l: Layout): [number, number] {
  syncMain();
  const m = mainContainer?.pos ?? [window.screenX, window.screenY];
  const [mw, mh] = mainContainer?.size() ?? [275, 116];
  const dx = c.node.a.default_x;
  const dy = c.node.a.default_y;
  if (dx != null && dy != null && (num(dx) !== 0 || num(dy) !== 0)) return [m[0] + num(dx), m[1] + num(dy)];
  // Below the lowest window docked under the main one.
  let y = m[1] + mh;
  for (const o of containers) {
    const r = o !== c ? rectOf(o) : null;
    if (r && r.l === m[0] && r.t === y) y = r.b;
  }
  void l;
  void mw;
  return [m[0], y];
}
