// Runtime for imported Winamp 2 classic skins (.wsz).
//
// The .wsz importer (src/renderer/skins/import/wsz.ts) turns the skin's BMPs into PNGs
// and writes an html-engine .skinamp package: index.html, config.js (window.WSZ, see
// WszConfig) and this file, bundled. It runs inside the native skin sandbox and talks to
// the player only through the skinamp SDK, like any hand-written native skin.
//
// The classic windows (main, equalizer, playlist, and a video window framed with gen.bmp
// that opens while a video plays) are separate windows, as in Winamp, through
// skinamp.window.open (see "windows" below); the EQ / PL buttons show or hide them. Hosts
// without it get them stacked in one window. Sprite coordinates follow the classic skin
// layout (as documented by Webamp, MIT).
import type { PlayerSnapshot, SnapshotTrack } from '../shared/skinProtocolTypes';
import type {} from '../skin-sdk/sdk';
import { BUILTIN_PRESETS, parseEqf, type EqPreset } from './winampEq';

export type RGB = [number, number, number];

export interface WszConfig {
  name: string;
  /** Sprite sheet name (lower-case, no extension, e.g. "cbuttons") → { url, w, h }. */
  images: Record<string, { url: string; w: number; h: number }>;
  /** 24 visualizer colours (viscolor.txt). */
  viscolor: RGB[];
  /** Playlist colours and font (pledit.txt). */
  pledit: { normal: string; current: string; normalBg: string; selectedBg: string; font: string };
  /** region.txt polygons per section ("normal", "windowshade", "equalizer"…), as point lists. */
  region: Record<string, [number, number][][]>;
  /** Skin cursors (normal.cur, posbar.cur…) as PNGs with their hot spots, by lower-case name. */
  cursors?: Record<string, { url: string; x: number; y: number }>;
}

declare global {
  interface Window {
    WSZ: WszConfig;
  }
}

const cfg = window.WSZ;
const sk = window.skinamp;
const W = 275;
const MAIN_H = 116;
const SHADE_H = 14;
const EQ_H = 116;
const PL_H = 232;
const VID_H = 232;
/** The Media Library window (YouTube Music, Alt+L): a gen.bmp window, as in Winamp 5. */
const ML_W = 400;
const ML_H = 319;
/** 1, or 2 in double size (Ctrl+D). */
let scale = 1;

const has = (name: string) => !!cfg.images[name];
const sheet = (name: string) => cfg.images[name];

// ───────────── DOM helpers ─────────────

/** Every document the skin's windows live in: the main one, plus one per separate window. */
const docs = new Set<Document>([document]);
const docListeners: [string, EventListener, boolean][] = [];
/** A listener on every window's document, including windows opened later. */
function onDocs<K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, capture = false): void {
  docListeners.push([type, fn as EventListener, capture]);
  docs.forEach((d) => d.addEventListener(type, fn as EventListener, capture));
}
/** The document an event happened in (each window has its own, see "windows" below). */
const docOf = (e: Event): Document => (e.target as Node | null)?.ownerDocument ?? document;

function el(parent: HTMLElement, x: number, y: number, w: number, h: number, cls = ''): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  Object.assign(d.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  parent.appendChild(d);
  return d;
}

function setSprite(d: HTMLElement, name: string, sx: number, sy: number): void {
  const s = sheet(name);
  if (!s) {
    d.style.backgroundImage = '';
    return;
  }
  d.style.backgroundImage = `url("${s.url}")`;
  d.style.backgroundPosition = `${-sx}px ${-sy}px`;
}

function canvas(parent: HTMLElement, x: number, y: number, w: number, h: number): CanvasRenderingContext2D {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  Object.assign(c.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
  parent.appendChild(c);
  const g = c.getContext('2d')!;
  g.imageSmoothingEnabled = false;
  return g;
}

/** Calls fn while the mouse is held after a mousedown, with the position relative to `target`. */
function drag(target: HTMLElement, e: MouseEvent, fn: (x: number, y: number) => void, done?: () => void): void {
  // Only the left button drags: a right-click opens the menu and leaves sliders alone.
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const doc = docOf(e);
  const at = (ev: MouseEvent) => {
    const r = target.getBoundingClientRect();
    fn((ev.clientX - r.left) / scale, (ev.clientY - r.top) / scale);
  };
  at(e);
  const up = () => {
    doc.removeEventListener('mousemove', at);
    doc.removeEventListener('mouseup', up);
    done?.();
  };
  doc.addEventListener('mousemove', at);
  doc.addEventListener('mouseup', up);
}

/** Gives an element one of the skin's cursors (normal.cur, posbar.cur…), if it has it. */
function cursor(d: HTMLElement, name: string): void {
  const c = cfg.cursors?.[name];
  if (c) d.style.cursor = `url("${c.url}") ${c.x} ${c.y}, auto`;
}

/** A sprite button: `up` and `down` source positions on `name`. */
function button(
  parent: HTMLElement,
  name: string,
  x: number, y: number, w: number, h: number,
  up: [number, number] | null,
  down: [number, number] | null,
  onClick: () => void,
  title = '',
): HTMLDivElement {
  const b = el(parent, x, y, w, h, 'btn');
  b.title = title;
  b.dataset.noDrag = '';
  const paint = (pressed: boolean) => {
    const p = pressed ? down : up;
    if (p) setSprite(b, name, p[0], p[1]);
    else b.style.backgroundImage = '';
  };
  paint(false);
  b.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = docOf(e);
    paint(true);
    const release = (ev: MouseEvent) => {
      doc.removeEventListener('mouseup', release);
      paint(false);
      if (b.contains(ev.target as Node)) onClick();
    };
    doc.addEventListener('mouseup', release);
  });
  return b;
}

/** A two-state sprite button: off/on × up/down. Returns a setter for the state. */
function toggle(
  parent: HTMLElement,
  name: string,
  x: number, y: number, w: number, h: number,
  sprites: { off: [number, number]; offDown: [number, number]; on: [number, number]; onDown: [number, number] },
  onClick: () => void,
  title = '',
): (on: boolean) => void {
  let on = false;
  let pressed = false;
  const b = el(parent, x, y, w, h, 'btn');
  b.title = title;
  // Or a mousedown on it starts a window drag (most of the main window is a drag handle).
  b.dataset.noDrag = '';
  const paint = () => {
    const p = on ? (pressed ? sprites.onDown : sprites.on) : pressed ? sprites.offDown : sprites.off;
    setSprite(b, name, p[0], p[1]);
  };
  paint();
  b.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = docOf(e);
    pressed = true;
    paint();
    const release = (ev: MouseEvent) => {
      doc.removeEventListener('mouseup', release);
      pressed = false;
      paint();
      if (b.contains(ev.target as Node)) onClick();
    };
    doc.addEventListener('mouseup', release);
  });
  return (v: boolean) => {
    on = v;
    paint();
  };
}

// ───────────── bitmap fonts ─────────────

const images = new Map<string, HTMLImageElement>();
function loadImages(): Promise<void> {
  return Promise.all(
    Object.entries(cfg.images).map(
      ([name, s]) =>
        new Promise<void>((resolve) => {
          const img = new Image();
          img.onload = img.onerror = () => resolve();
          img.src = s.url;
          images.set(name, img);
        }),
    ),
  ).then(() => undefined);
}
const imagesReady = loadImages();

// text.bmp: 5×6 glyphs in rows of 31.
const FONT_ROWS = [
  'abcdefghijklmnopqrstuvwxyz"@   ',
  '0123456789….:()-\'!_+\\/[]^&%,=$#',
  'åöä?*',
];
const GLYPHS = new Map<string, [number, number]>();
FONT_ROWS.forEach((row, r) => [...row].forEach((ch, c) => ch !== ' ' && !GLYPHS.has(ch) && GLYPHS.set(ch, [c * 5, r * 6])));
GLYPHS.set(' ', [30 * 5, 0]);
const glyph = (ch: string): [number, number] => {
  const lower = ch.toLowerCase();
  if (GLYPHS.has(lower)) return GLYPHS.get(lower)!;
  const plain = lower.normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (GLYPHS.has(plain)) return GLYPHS.get(plain)!;
  if (ch === '<' || ch === '{') return GLYPHS.get('(')!;
  if (ch === '>' || ch === '}') return GLYPHS.get(')')!;
  if (ch === '~') return GLYPHS.get('-')!;
  if (ch === '`') return GLYPHS.get("'")!;
  if (ch === ';') return GLYPHS.get(':')!;
  return GLYPHS.get(' ')!;
};

function drawText(g: CanvasRenderingContext2D, text: string, x: number, y: number): void {
  const img = images.get('text');
  if (!img?.naturalWidth) return;
  let cx = x;
  for (const ch of text) {
    const [sx, sy] = glyph(ch);
    g.drawImage(img, sx, sy, 5, 6, cx, y, 5, 6);
    cx += 5;
  }
}

const mmss = (sec: number) => {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
};

// ───────────── layout ─────────────

const app = document.createElement('div');
app.id = 'app';
document.body.appendChild(app);

const mainWin = el(app, 0, 0, W, MAIN_H, 'win');
const eqWin = el(app, 0, MAIN_H, W, EQ_H, 'win');
const plWin = el(app, 0, MAIN_H + EQ_H, W, PL_H, 'win');
const vidWin = el(app, 0, 0, W, VID_H, 'win');
const mlWin = el(app, 0, 0, ML_W, ML_H, 'win');
const mdWin = el(app, 0, 0, W, VID_H, 'win');
app.style.transformOrigin = '0 0';

let state: PlayerSnapshot | null = null;
let shaded = false;
let eqOpen = has('eqmain');
let plOpen = has('pledit');
let vidOpen = false;
let mlOpen = false;
/** The MilkDrop window (Ctrl+Shift+K), as Winamp's visualization plug-in window. */
let mdOpen = false;
/** The playlist's own window shade: a 14-pixel bar with the current track. */
let plShaded = false;
/** Playlist size: 275 + 25·n wide, 116 + 29·n tall (dragged from its bottom-right corner). */
let plW = W;
let plH = PL_H;
/** Called after every relayout (the playlist re-lays itself out to its size). */
const layoutHooks: (() => void)[] = [];
const listeners: (() => void)[] = [];
const onState = (fn: () => void) => listeners.push(fn);

function clipTo(win: HTMLElement, section: string): void {
  const polys = cfg.region[section];
  if (!polys?.length) {
    win.style.clipPath = '';
    return;
  }
  const d = polys.map((p) => 'M' + p.map(([x, y]) => `${x} ${y}`).join(' L') + ' Z').join(' ');
  // Winamp adds the polygons together (WINDING): overlapping ones (often two rectangles a pixel
  // apart, for cut corners) must not cancel each other out, as they do with evenodd.
  win.style.clipPath = `path(nonzero, "${d}")`;
}

// ───────────── windows ─────────────
// In the player (skinamp.window.open) every classic window is a window of its own, as in
// Winamp: dragged by its title bar, snapping to the other windows and the screen edges
// (10 px), and the windows docked to the main window (touching it, or one that does) move
// with it. A window that grows or shrinks (shade, playlist resize) pushes the ones docked
// below / right of it along. Without skinamp.window.open (other hosts, the test harness) the
// windows are stacked in the one skin window instead.

type WinId = 'eq' | 'pl' | 'vid' | 'ml' | 'md';
type AnyWin = 'main' | WinId;
const WIN_IDS: WinId[] = ['eq', 'pl', 'vid', 'ml', 'md'];
const ALL_WINS: AnyWin[] = ['main', ...WIN_IDS];
const WIN_TITLES: Record<WinId, string> = { eq: 'Equalizer', pl: 'Playlist', vid: 'Video', ml: 'Media Library', md: 'MilkDrop' };
const SNAP = 10;
let separate = typeof sk.window.open === 'function';
const winEls = (): Record<AnyWin, HTMLElement> => ({ main: mainWin, eq: eqWin, pl: plWin, vid: vidWin, ml: mlWin, md: mdWin });
/** The open separate windows, and the #app element each one's window sits in. */
const popups: Partial<Record<WinId, { win: Window; app: HTMLElement }>> = {};
/** Top-left corners in screen pixels. Closed windows keep theirs, for when they reopen. */
const pos: Partial<Record<AnyWin, [number, number]>> = {};
/** Sizes at the last relayout (to see which windows grew), and the bounds last sent. */
const lastSize: Partial<Record<AnyWin, [number, number]>> = {};
const lastBounds: Partial<Record<WinId, string>> = {};
/** What closing a window from outside (Alt+F4) does: each window's section sets its own. */
const onClosed: Partial<Record<WinId, () => void>> = {};

const isOpen = (id: AnyWin): boolean => (id === 'main' ? true : id === 'eq' ? eqOpen : id === 'pl' ? plOpen : id === 'ml' ? mlOpen : id === 'md' ? mdOpen : vidOpen);
/** Size in screen pixels (double size included). */
function sizeOf(id: AnyWin): [number, number] {
  const [w, h] =
    id === 'main' ? [W, shaded ? SHADE_H : MAIN_H] : id === 'eq' ? [W, EQ_H] : id === 'pl' ? [plW, plShaded ? SHADE_H : plH] : id === 'ml' ? [ML_W, ML_H] : [W, VID_H]; // vid, md
  return [w * scale, h * scale];
}
type Rect = { l: number; t: number; r: number; b: number };
const rectOf = (id: AnyWin, at = pos[id], size = sizeOf(id)): Rect | null =>
  at ? { l: at[0], t: at[1], r: at[0] + size[0], b: at[1] + size[1] } : null;
const overlaps = (a0: number, a1: number, b0: number, b1: number) => a0 < b1 && b0 < a1;
/** Do two windows touch along an edge (docked)? */
const touching = (a: Rect, b: Rect) =>
  ((Math.abs(a.r - b.l) <= 1 || Math.abs(b.r - a.l) <= 1) && overlaps(a.t, a.b, b.t, b.b)) ||
  ((Math.abs(a.b - b.t) <= 1 || Math.abs(b.b - a.t) <= 1) && overlaps(a.l, a.r, b.l, b.r));

/**
 * The main window's real position (the player may have placed it). The other windows' own
 * screenX / screenY lag behind moves made from here, so `pos` stays the record for those.
 */
function syncPositions(): void {
  pos.main = [window.screenX, window.screenY];
}

/** Windows docked to `from`, through each other: they move with the main window. */
function dockedTo(from: AnyWin): Set<AnyWin> {
  const group = new Set<AnyWin>([from]);
  const todo: AnyWin[] = [from];
  while (todo.length) {
    const a = rectOf(todo.pop()!);
    if (!a) continue;
    for (const id of ALL_WINS) {
      if (group.has(id)) continue;
      // Closed windows that were docked come along too, so they reopen where they belong.
      const b = rectOf(id);
      if (b && touching(a, b)) {
        group.add(id);
        todo.push(id);
      }
    }
  }
  return group;
}

/** Nudges a move of `group` by (dx, dy) so an edge lands on another window's or the screen's. */
function snap(group: Set<AnyWin>, start: Map<AnyWin, [number, number]>, dx: number, dy: number, scr: Screen): [number, number] {
  const others = ALL_WINS.filter((id) => !group.has(id) && isOpen(id)).map((id) => rectOf(id)!).filter(Boolean);
  const s = scr as Screen & { availLeft?: number; availTop?: number };
  const area: Rect = { l: s.availLeft ?? 0, t: s.availTop ?? 0, r: (s.availLeft ?? 0) + s.availWidth, b: (s.availTop ?? 0) + s.availHeight };
  let bx = SNAP;
  let by = SNAP;
  let cx = 0;
  let cy = 0;
  const tryX = (d: number) => {
    if (Math.abs(d) < Math.abs(bx)) (bx = d), (cx = d);
  };
  const tryY = (d: number) => {
    if (Math.abs(d) < Math.abs(by)) (by = d), (cy = d);
  };
  for (const id of group) {
    if (!isOpen(id)) continue;
    const st = start.get(id)!;
    const r = rectOf(id, [st[0] + dx, st[1] + dy])!;
    for (const o of others) {
      if (overlaps(r.t, r.b, o.t - SNAP, o.b + SNAP)) [o.r - r.l, o.l - r.r, o.l - r.l, o.r - r.r].forEach(tryX);
      if (overlaps(r.l, r.r, o.l - SNAP, o.r + SNAP)) [o.b - r.t, o.t - r.b, o.t - r.t, o.b - r.b].forEach(tryY);
    }
    [area.l - r.l, area.r - r.r].forEach(tryX);
    [area.t - r.t, area.b - r.b].forEach(tryY);
  }
  return [dx + cx, dy + cy];
}

/** Drags a window by its title bar: the main window brings its docked windows along. */
function startWindowDrag(e: MouseEvent, id: AnyWin): void {
  syncPositions();
  const group = id === 'main' ? dockedTo('main') : new Set<AnyWin>([id]);
  const start = new Map<AnyWin, [number, number]>();
  for (const g of group) if (pos[g]) start.set(g, [...pos[g]!]);
  const [ax, ay] = pos[id]!;
  // The screen the dragged window is on now (it can cross to another monitor during the drag).
  const view = e.view ?? window;
  sk.window.startDrag(e, (x, y) => {
    const [dx, dy] = snap(group, start, Math.round(x - ax), Math.round(y - ay), view.screen);
    for (const [g, [sx, sy]] of start) pos[g] = [sx + dx, sy + dy];
    placeWindows();
  });
  const doc = docOf(e);
  const up = () => {
    doc.removeEventListener('mouseup', up);
    saveLayout();
  };
  doc.addEventListener('mouseup', up);
}
onDocs(
  'mousedown',
  (e) => {
    const t = e.target as Element | null;
    if (!separate || e.button !== 0 || !t?.closest?.('[data-drag]') || t.closest('[data-no-drag], button, input, select, textarea, a')) return;
    const which = ALL_WINS.find((id) => winEls()[id].contains(t));
    if (!which) return;
    // Ours, not the SDK's plain window drag.
    e.stopPropagation();
    closeOptions();
    startWindowDrag(e, which);
  },
  true,
);

/** Where a window opens the first time: under the main window (and the EQ), video to its right. */
function defaultPos(id: WinId): [number, number] {
  const m = pos.main ?? [window.screenX, window.screenY];
  const below = (above: AnyWin): [number, number] => {
    const r = rectOf(above)!;
    return [r.l, r.b];
  };
  if (id === 'eq') return below('main');
  if (id === 'pl') return pos.eq && eqOpen ? below('eq') : below('main');
  if (id === 'ml' && vidOpen && pos.vid) return below('vid');
  if (id === 'md' && vidOpen && pos.vid) return below('vid');
  return [m[0] + W * scale, m[1]];
}

/** Moves the main window and the open windows to `pos` (only what changed). */
function placeWindows(): void {
  const m = pos.main;
  if (m) {
    const key = `${m[0]},${m[1]}`;
    if (mainPlaced !== key) {
      mainPlaced = key;
      sk.window.moveTo(m[0], m[1]);
    }
  }
  for (const id of WIN_IDS) {
    const p = popups[id];
    const at = pos[id];
    if (!p || !at) continue;
    const [w, h] = sizeOf(id);
    const key = `${at[0]},${at[1]},${w},${h}`;
    if (lastBounds[id] === key) continue;
    lastBounds[id] = key;
    sk.window.setBounds(`winamp-${id}`, at[0], at[1], w, h);
  }
}
let mainPlaced = '';

/** Opens (or returns) a window's own window, with the window's element moved into it. */
function popupFor(id: WinId): { win: Window; app: HTMLElement } | null {
  const have = popups[id];
  if (have && !have.win.closed) return have;
  pos[id] ??= defaultPos(id);
  const [x, y] = pos[id]!;
  const [width, height] = sizeOf(id);
  const win = sk.window.open(`winamp-${id}`, { x, y, width, height }, `${cfg.name} - ${WIN_TITLES[id]}`);
  if (!win) return null;
  const d = win.document;
  const app = d.createElement('div');
  app.id = 'app';
  app.style.transformOrigin = '0 0';
  d.body.appendChild(app);
  docs.add(d);
  for (const [type, fn, capture] of docListeners) d.addEventListener(type, fn, capture);
  const entry = { win, app };
  popups[id] = entry;
  lastBounds[id] = `${x},${y},${width},${height}`;
  // Closed from outside (Alt+F4): as if its own close button was pressed.
  win.addEventListener('pagehide', () => {
    if (popups[id] !== entry) return;
    dropPopup(id);
    onClosed[id]?.();
    relayout();
  });
  return entry;
}
/** Takes a window's element back into the main document and forgets its window. */
function dropPopup(id: WinId): void {
  const p = popups[id];
  if (!p) return;
  delete popups[id];
  delete lastBounds[id];
  docs.delete(p.win.document);
  const el = winEls()[id];
  el.style.display = 'none';
  app.appendChild(el);
}

/** Lays the windows out as separate windows. False when the player refused one (then stack them). */
function layoutSeparate(mainH: number): boolean {
  app.style.width = `${W}px`;
  app.style.height = `${mainH}px`;
  app.style.transform = scale === 1 ? '' : `scale(${scale})`;
  sk.window.setSize(W * scale, mainH * scale);
  if (!layoutLoaded) return true; // the positions arrive with the first state
  pos.main ??= [window.screenX, window.screenY];
  // Windows that grew or shrank push the ones docked below / right of them.
  for (const id of ALL_WINS) {
    const now = sizeOf(id);
    const old = lastSize[id];
    lastSize[id] = now;
    if (!old || !isOpen(id) || (old[0] === now[0] && old[1] === now[1])) continue;
    pushDocked(id, old, now);
  }
  const els = winEls();
  for (const id of WIN_IDS) {
    const el = els[id];
    if (!isOpen(id)) {
      const p = popups[id];
      if (p) {
        dropPopup(id);
        sk.window.closeWindow(`winamp-${id}`);
      }
      continue;
    }
    const p = popupFor(id);
    if (!p) return false;
    if (el.parentElement !== p.app) p.app.appendChild(el);
    el.style.top = '0px';
    const [w, h] = sizeOf(id);
    p.app.style.width = `${w / scale}px`;
    p.app.style.height = `${h / scale}px`;
    p.app.style.transform = scale === 1 ? '' : `scale(${scale})`;
  }
  placeWindows();
  return true;
}

/** `id` changed size from `old` to `now`: the windows docked to its bottom / right edge follow. */
function pushDocked(id: AnyWin, old: [number, number], now: [number, number]): void {
  const at = pos[id];
  if (!at) return;
  const was = rectOf(id, at, old)!;
  const follow = (dxy: number, axis: 'x' | 'y') => {
    if (!dxy) return;
    const moved = new Set<AnyWin>([id]);
    const edges: Rect[] = [was];
    while (edges.length) {
      const e = edges.pop()!;
      for (const o of ALL_WINS) {
        if (moved.has(o)) continue;
        const r = rectOf(o);
        if (!r) continue;
        const docked = axis === 'y' ? Math.abs(r.t - e.b) <= 1 && overlaps(r.l, r.r, e.l, e.r) : Math.abs(r.l - e.r) <= 1 && overlaps(r.t, r.b, e.t, e.b);
        if (!docked) continue;
        moved.add(o);
        edges.push(r);
      }
    }
    moved.delete(id);
    for (const o of moved) {
      const p = pos[o]!;
      pos[o] = axis === 'y' ? [p[0], p[1] + dxy] : [p[0] + dxy, p[1]];
    }
  };
  follow(now[1] - old[1], 'y');
  follow(now[0] - old[0], 'x');
}

function relayout(): void {
  const mainH = shaded ? SHADE_H : MAIN_H;
  mainWin.style.height = `${mainH}px`;
  mainFull.style.display = shaded ? 'none' : '';
  mainShade.style.display = shaded ? '' : 'none';
  clipTo(mainWin, shaded ? 'windowshade' : 'normal');
  eqWin.style.display = eqOpen ? '' : 'none';
  plWin.style.display = plOpen ? '' : 'none';
  plWin.style.width = `${plW}px`;
  plWin.style.height = `${plShaded ? SHADE_H : plH}px`;
  vidWin.style.display = vidOpen ? '' : 'none';
  mlWin.style.display = mlOpen ? '' : 'none';
  mdWin.style.display = mdOpen ? '' : 'none';
  if (separate && !layoutSeparate(mainH)) {
    // The player wouldn't open a window: stack them in this one from now on.
    separate = false;
    for (const id of WIN_IDS) {
      if (popups[id]) {
        dropPopup(id);
        sk.window.closeWindow(`winamp-${id}`);
      }
      winEls()[id].style.display = isOpen(id) ? '' : 'none';
    }
  }
  if (!separate) {
    let y = mainH;
    eqWin.style.top = `${y}px`;
    if (eqOpen) y += EQ_H;
    plWin.style.top = `${y}px`;
    if (plOpen) y += plShaded ? SHADE_H : plH;
    vidWin.style.top = `${y}px`;
    if (vidOpen) y += VID_H;
    mlWin.style.top = `${y}px`;
    if (mlOpen) y += ML_H;
    mdWin.style.top = `${y}px`;
    if (mdOpen) y += VID_H;
    const width = Math.max(W, plOpen ? plW : W, mlOpen ? ML_W : W);
    app.style.width = `${width}px`;
    app.style.height = `${y}px`;
    app.style.transform = scale === 1 ? '' : `scale(${scale})`;
    sk.window.setSize(width * scale, y * scale);
  }
  setEqButton(eqOpen);
  setPlButton(plOpen);
  setDoubleButton(scale > 1);
  layoutHooks.forEach((fn) => fn());
  saveLayout();
}

// Which windows are open, shaded, their sizes and places (relative to the main window),
// double size and the visualizer are kept between runs (skinamp.storage), as Winamp does.
// Restored with the first player state, which is when the storage has arrived; nothing is
// saved before that.
const LAYOUT_KEY = 'layout';
let layoutLoaded = false;
let layoutSaved = '';
function saveLayout(): void {
  if (!layoutLoaded || typeof sk.storage?.set !== 'function') return;
  const at: Record<string, [number, number]> = {};
  const m = pos.main;
  if (m) for (const id of WIN_IDS) if (pos[id]) at[id] = [pos[id]![0] - m[0], pos[id]![1] - m[1]];
  const s = JSON.stringify({ eq: eqOpen, pl: plOpen, ml: mlOpen, md: mdOpen, shade: shaded, plShade: plShaded, double: scale > 1, plW, plH, vis: visMode, at });
  if (s === layoutSaved) return;
  layoutSaved = s;
  sk.storage.set(LAYOUT_KEY, s);
}
function restoreLayout(): void {
  layoutLoaded = true;
  let s: Record<string, unknown> | null = null;
  try {
    s = JSON.parse(sk.storage?.get?.(LAYOUT_KEY) ?? 'null') as Record<string, unknown> | null;
  } catch {
    s = null;
  }
  pos.main = [window.screenX, window.screenY];
  if (s && typeof s === 'object') {
    layoutSaved = JSON.stringify(s);
    const flag = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
    eqOpen = has('eqmain') && flag(s.eq, eqOpen);
    plOpen = has('pledit') && flag(s.pl, plOpen);
    mlOpen = flag(s.ml, mlOpen);
    mdOpen = flag(s.md, mdOpen);
    shaded = flag(s.shade, shaded);
    plShaded = flag(s.plShade, plShaded);
    scale = flag(s.double, false) ? 2 : 1;
    const steps = (v: unknown, base: number, step: number, max: number) =>
      typeof v === 'number' && Number.isFinite(v) ? base + step * Math.max(0, Math.min(max, Math.round((v - base) / step))) : base;
    plW = steps(s.plW, W, 25, 60);
    plH = steps(s.plH, 116, 29, 44);
    if (s.vis === 'spectrum' || s.vis === 'scope' || s.vis === 'off') visMode = s.vis;
    const at = s.at as Record<string, unknown> | undefined;
    for (const id of WIN_IDS) {
      const v = at?.[id];
      if (Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 20_000)) {
        pos[id] = [pos.main[0] + Math.round(v[0]), pos.main[1] + Math.round(v[1])];
      }
    }
  }
  // Sizes as restored: nothing has grown yet.
  for (const id of ALL_WINS) lastSize[id] = sizeOf(id);
  relayout();
}

function setDouble(on: boolean): void {
  const before = scale;
  scale = on ? 2 : 1;
  if (separate && layoutLoaded && scale !== before) {
    // Everything doubles (or halves) around the main window's corner, so docked windows stay docked.
    syncPositions();
    const m = pos.main!;
    const f = scale / before;
    for (const id of WIN_IDS) {
      const p = pos[id];
      if (p) pos[id] = [Math.round(m[0] + (p[0] - m[0]) * f), Math.round(m[1] + (p[1] - m[1]) * f)];
    }
    for (const id of ALL_WINS) lastSize[id] = sizeOf(id);
  }
  relayout();
}

// ═════════════ main window ═════════════

const mainFull = el(mainWin, 0, 0, W, MAIN_H, 'layer');
setSprite(mainFull, 'main', 0, 0);
mainFull.dataset.drag = '';
cursor(mainFull, 'normal');

// Title bar (double-click: window shade).
const title = el(mainFull, 0, 0, W, 14);
setSprite(title, 'titlebar', 27, 0);
title.dataset.drag = '';
cursor(title, 'titlebar');
title.addEventListener('dblclick', () => {
  shaded = true;
  relayout();
});
cursor(button(mainFull, 'titlebar', 6, 3, 9, 9, [0, 0], [0, 9], () => sk.window.menu(), 'Menu'), 'mainmenu');
cursor(button(mainFull, 'titlebar', 244, 3, 9, 9, [9, 0], [9, 9], () => sk.window.minimize(), 'Minimize'), 'min');
cursor(button(mainFull, 'titlebar', 254, 3, 9, 9, [0, 18], [9, 18], () => {
  shaded = true;
  relayout();
}, 'Window shade'), 'winbut');
cursor(button(mainFull, 'titlebar', 264, 3, 9, 9, [18, 0], [18, 9], () => sk.window.close(), 'Close'), 'close');

// Clutter bar: O (options), A (always on top), I (file info), D (double size), V (visualization).
// A pressed or active button shows its "selected" sprite, from the strip under the bar.
const clutter = el(mainFull, 10, 22, 8, 43);
setSprite(clutter, 'titlebar', 304, 0);
const clutterButton = (top: number, h: number, sx: number, title: string, onClick: () => void) => {
  const b = el(clutter, 0, top, 8, h, 'btn');
  b.title = title;
  b.dataset.noDrag = '';
  let active = false;
  let pressed = false;
  const paint = () => {
    if (active || pressed) setSprite(b, 'titlebar', sx, 44 + top);
    else b.style.backgroundImage = '';
  };
  b.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = docOf(e);
    pressed = true;
    paint();
    const release = (ev: MouseEvent) => {
      doc.removeEventListener('mouseup', release);
      pressed = false;
      paint();
      if (b.contains(ev.target as Node)) onClick();
    };
    doc.addEventListener('mouseup', release);
  });
  return (on: boolean) => {
    active = on;
    paint();
  };
};
clutterButton(3, 8, 304, 'Options', () => toggleOptions());
clutterButton(11, 7, 312, 'Always on top (in the player menu)', () => sk.window.menu());
clutterButton(18, 7, 320, 'File info', () => {
  const t = state?.track;
  flash(t ? `${t.artist ? `${t.artist} - ` : ''}${t.title}${t.album ? ` (${t.album})` : ''}` : 'No file');
});
const setDoubleButton = clutterButton(25, 8, 328, 'Double size (Ctrl+D)', () => setDouble(scale === 1));
clutterButton(33, 7, 336, 'Visualization mode', () => cycleVis());

// The Options menu (the clutter bar's O, and the playlist's Misc ▸ Options): Winamp's
// display and window toggles with their keys; "Player menu" has skins, always on top and the rest.
let optionsMenu: HTMLDivElement | null = null;
/** Set by the equalizer (when the skin has one): EQ Auto's state, for the Options menu. */
let eqAuto: { on: () => boolean; set: (on: boolean) => void } | null = null;
/** Shows or hides the video window (Alt+V); set by the video window's section. */
let toggleVid: () => void = () => {};
const closeOptions = () => {
  optionsMenu?.remove();
  optionsMenu = null;
};
function toggleOptions(): void {
  if (optionsMenu) return closeOptions();
  const s = state;
  const items: [string, string, boolean | null, () => void][] = [
    [remaining ? 'Time remaining' : 'Time elapsed', 'click time', null, () => {
      remaining = !remaining;
      paintTime();
    }],
    ['Double size', 'Ctrl+D', scale > 1, () => setDouble(scale === 1)],
    ['Repeat', 'R', !!s?.repeat, () => sk.player.setRepeat(!s?.repeat)],
    ['Shuffle', 'S', !!s?.shuffle, () => sk.player.setShuffle(!s?.shuffle)],
    ['Equalizer', 'Alt+G', eqOpen, () => toggleWindow('eq')],
    ['Playlist editor', 'Alt+E', plOpen, () => toggleWindow('pl')],
    ['Video window', 'Alt+V', vidOpen, () => toggleVid()],
    ['Media Library', 'Alt+L', mlOpen, () => toggleMl()],
    ['MilkDrop', 'Ctrl+Shift+K', mdOpen, () => toggleMd()],
    [`Visualization: ${visMode === 'spectrum' ? 'spectrum' : visMode === 'scope' ? 'scope' : 'off'}`, 'click vis', null, () => cycleVis()],
    ...(eqAuto ? [['EQ Auto presets', 'EQ AUTO', eqAuto.on(), () => eqAuto?.set(!eqAuto.on())] as (typeof items)[number]] : []),
    ['Player menu…', 'right-click', null, () => sk.window.menu()],
  ];
  const ROW = 10;
  const m = el(mainFull, 18, 14, 160, items.length * ROW + 4, 'menu');
  optionsMenu = m;
  m.dataset.noDrag = '';
  Object.assign(m.style, {
    background: cfg.pledit.normalBg, border: `1px solid ${cfg.pledit.normal}`, boxSizing: 'border-box',
    font: '9px Arial, sans-serif', color: cfg.pledit.normal, zIndex: '50',
  });
  m.addEventListener('mousedown', (e) => e.stopPropagation());
  items.forEach(([label, key, checked, run], k) => {
    const row = el(m, 0, 1 + k * ROW, 158, ROW);
    Object.assign(row.style, { lineHeight: `${ROW}px`, padding: '0 4px 0 10px', boxSizing: 'border-box', whiteSpace: 'nowrap', cursor: 'default' });
    const tick = document.createElement('span');
    tick.textContent = checked ? '✓' : '';
    Object.assign(tick.style, { position: 'absolute', left: '2px' });
    const k2 = document.createElement('span');
    k2.textContent = key;
    Object.assign(k2.style, { float: 'right', opacity: '0.7' });
    row.append(tick, k2, label);
    row.addEventListener('mouseenter', () => Object.assign(row.style, { background: cfg.pledit.selectedBg, color: cfg.pledit.current }));
    row.addEventListener('mouseleave', () => Object.assign(row.style, { background: '', color: '' }));
    row.addEventListener('mouseup', () => {
      closeOptions();
      run();
    });
  });
}
onDocs('mousedown', (e) => {
  if (optionsMenu && !optionsMenu.contains(e.target as Node)) closeOptions();
});
function toggleWindow(which: 'eq' | 'pl'): void {
  if (which === 'eq' && has('eqmain')) eqOpen = !eqOpen;
  if (which === 'pl' && has('pledit')) plOpen = !plOpen;
  relayout();
}

// Play state indicator.
const playInd = el(mainFull, 26, 28, 9, 9);
onState(() => {
  const ps = state?.playState;
  setSprite(playInd, 'playpaus', ps === 'playing' || ps === 'buffering' ? 0 : ps === 'paused' ? 9 : 18, 0);
});

// Time display: click to switch between elapsed and remaining.
let remaining = false;
const numSheet = has('nums_ex') ? 'nums_ex' : 'numbers';
const minus = el(mainFull, 36, 26, 9, 13);
const digits = [48, 60, 78, 90].map((x) => el(mainFull, x, 26, 9, 13));
const timeArea = el(mainFull, 36, 26, 63, 13);
timeArea.dataset.noDrag = '';
timeArea.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  remaining = !remaining;
  paintTime();
});
function paintTime(): void {
  const s = state;
  const active = !!s?.track && s.playState !== 'stopped';
  if (!active || !s) {
    [minus, ...digits].forEach((d) => (d.style.backgroundImage = ''));
    return;
  }
  let t = remaining && s.duration > 0 ? Math.max(0, s.duration - s.position) : s.position;
  t = Math.floor(t);
  const m = Math.min(99, Math.floor(t / 60));
  const sec = t % 60;
  const ds = [Math.floor(m / 10), m % 10, Math.floor(sec / 10), sec % 10];
  ds.forEach((v, i) => setSprite(digits[i], numSheet, v * 9, 0));
  if (remaining && numSheet === 'nums_ex') setSprite(minus, numSheet, 99, 0);
  else if (remaining) setSprite(minus, numSheet, 90, 0); // blank; numbers.bmp has no minus glyph
  else minus.style.backgroundImage = '';
}
onState(paintTime);

// Song title marquee.
const marquee = canvas(mainFull, 111, 27, 154, 6);
cursor(marquee.canvas, 'songname');
let marqueeText = '';
let marqueeOverride = '';
let marqueeOffset = 0;
function trackText(s: PlayerSnapshot | null): string {
  if (!s?.track) return `${cfg.name}`.slice(0, 120);
  const t = s.track;
  const name = t.artist ? `${t.artist} - ${t.title}` : t.title;
  return `${s.index + 1}. ${name}${s.duration > 0 ? ` (${mmss(s.duration)})` : ''}`;
}
onState(() => {
  const next = trackText(state);
  if (next !== marqueeText) {
    marqueeText = next;
    marqueeOffset = 0;
  }
});
setInterval(() => {
  const text = marqueeOverride || marqueeText;
  marquee.clearRect(0, 0, 154, 6);
  if (marqueeOverride || text.length * 5 <= 154) {
    drawText(marquee, text, 0, 0);
    return;
  }
  const loop = `${text}  ***  `;
  const span = loop.length * 5;
  marqueeOffset = (marqueeOffset + 1) % span;
  drawText(marquee, loop + loop, -marqueeOffset, 0);
}, 60);
let flashTimer = 0;
/** Shows a message in the marquee for a moment. */
function flash(msg: string): void {
  marqueeOverride = msg.toUpperCase();
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => (marqueeOverride = ''), 1800);
}

// Mono / stereo lights, from the file's channel count (stereo when unknown).
const stereo = el(mainFull, 239, 41, 29, 12);
const mono = el(mainFull, 212, 41, 27, 12);
onState(() => {
  const on = state?.playState === 'playing';
  const ch = state?.track?.channels ?? 2;
  setSprite(stereo, 'monoster', 0, on && ch >= 2 ? 0 : 12);
  setSprite(mono, 'monoster', 29, on && ch === 1 ? 0 : 12);
});

// Bitrate (kbps) and sample rate (kHz), in text.bmp's font.
const kbps = canvas(mainFull, 111, 43, 15, 6);
const khz = canvas(mainFull, 156, 43, 10, 6);
onState(() => {
  const t = state?.track;
  const on = !!t && state?.playState !== 'stopped';
  kbps.clearRect(0, 0, 15, 6);
  khz.clearRect(0, 0, 10, 6);
  if (on && t.bitrate) drawText(kbps, String(Math.min(999, t.bitrate)).padStart(3, ' '), 0, 0);
  if (on && t.sampleRate) drawText(khz, String(Math.round(t.sampleRate / 1000)).padStart(2, ' ').slice(-2), 0, 0);
});

// Visualizer: spectrum analyser, click to turn it off and on.
const vis = canvas(mainFull, 24, 43, 76, 16);
const visEl = vis.canvas;
visEl.dataset.noDrag = '';
type VisMode = 'spectrum' | 'scope' | 'off';
let visMode: VisMode = 'spectrum';
let visSub: { mode: VisMode; off: () => void } | null = null;
const peaks = new Array<number>(19).fill(0);
const vc = (i: number) => `rgb(${(cfg.viscolor[i] ?? [0, 0, 0]).join(',')})`;
function visBackground(): void {
  vis.fillStyle = vc(0);
  vis.fillRect(0, 0, 76, 16);
  vis.fillStyle = vc(1);
  for (let y = 1; y < 16; y += 2) for (let x = 1; x < 76; x += 2) vis.fillRect(x, y, 1, 1);
}
function drawSpectrum(bands: number[]): void {
  visBackground();
  for (let i = 0; i < 19; i++) {
    const h = Math.min(16, Math.round(Math.pow(bands[i] ?? 0, 0.8) * 17));
    for (let r = 16 - h; r < 16; r++) {
      vis.fillStyle = vc(2 + r);
      vis.fillRect(i * 4, r, 3, 1);
    }
    peaks[i] = Math.max(h, peaks[i] - 0.25);
    const p = Math.round(peaks[i]);
    if (p > 0) {
      vis.fillStyle = vc(23);
      vis.fillRect(i * 4, 16 - p, 3, 1);
    }
  }
}
// Oscilloscope: viscolor 18 (centre, brightest) … 22 (edges), as Winamp colours it.
const SCOPE_COLOR = [3, 3, 2, 2, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4];
function drawScope(samples: number[]): void {
  visBackground();
  let prev = -1;
  for (let x = 0; x < 76; x++) {
    const y = Math.max(0, Math.min(15, Math.round(7 - (samples[x] ?? 0) * 8)));
    const from = prev < 0 ? y : Math.min(prev, y);
    const to = prev < 0 ? y : Math.max(prev, y);
    for (let yy = from; yy <= to; yy++) {
      vis.fillStyle = vc(18 + SCOPE_COLOR[yy]);
      vis.fillRect(x, yy, 1, 1);
    }
    prev = y;
  }
}
function syncVis(): void {
  const want: VisMode = state?.playState === 'playing' ? visMode : 'off';
  if ((visSub?.mode ?? 'off') === want) return;
  visSub?.off();
  visSub = null;
  peaks.fill(0);
  vis.clearRect(0, 0, 76, 16);
  if (want === 'spectrum') visSub = { mode: want, off: sk.spectrum(19, drawSpectrum) };
  else if (want === 'scope' && typeof sk.waveform === 'function') visSub = { mode: want, off: sk.waveform(76, drawScope) };
}
/** Spectrum → oscilloscope → off, like clicking Winamp's visualizer. */
function cycleVis(): void {
  visMode = visMode === 'spectrum' ? 'scope' : visMode === 'scope' ? 'off' : 'spectrum';
  syncVis();
  saveLayout();
  flash(visMode === 'spectrum' ? 'Spectrum analyzer' : visMode === 'scope' ? 'Oscilloscope' : 'Visualization off');
}
visEl.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  cycleVis();
});
onState(syncVis);

// Volume and balance sliders.
const hasVolThumb = (sheet('volume')?.h ?? 0) >= 433;
const volume = el(mainFull, 107, 57, 68, 13, 'slider');
volume.dataset.noDrag = '';
cursor(volume, 'volbal');
const volThumb = el(volume, 0, 1, 14, 11);
let volDragging = false;
function paintVolume(v: number): void {
  const idx = Math.round(v * 27);
  setSprite(volume, 'volume', 0, idx * 15);
  volThumb.style.left = `${Math.round(v * (68 - 14))}px`;
  if (hasVolThumb) setSprite(volThumb, 'volume', volDragging ? 0 : 15, 422);
}
volume.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  volDragging = true;
  drag(volume, e, (x) => {
    const v = Math.max(0, Math.min(1, (x - 7) / (68 - 14)));
    paintVolume(v);
    marqueeOverride = `VOLUME: ${Math.round(v * 100)}%`;
    sk.player.setVolume(v);
  }, () => {
    volDragging = false;
    marqueeOverride = '';
    paintVolume(state?.volume ?? 0);
  });
});
onState(() => !volDragging && paintVolume(state?.volume ?? 0));

// Balance (snaps to centre near the middle, like Winamp).
const balSheet = has('balance') ? 'balance' : 'volume';
const balance = el(mainFull, 177, 57, 38, 13, 'slider');
balance.dataset.noDrag = '';
cursor(balance, 'volbal');
const balThumb = el(balance, 12, 1, 14, 11);
function paintBalance(b: number, active = false): void {
  const idx = Math.round(Math.abs(b) * 27);
  setSprite(balance, balSheet, balSheet === 'balance' ? 9 : 0, idx * 15);
  balThumb.style.left = `${Math.round(((b + 1) / 2) * (38 - 14))}px`;
  if ((sheet(balSheet)?.h ?? 0) >= 433) setSprite(balThumb, balSheet, active ? 0 : 15, 422);
}
let balDragging = false;
balance.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  balDragging = true;
  drag(balance, e, (x) => {
    let b = Math.max(-1, Math.min(1, ((x - 7) / (38 - 14)) * 2 - 1));
    if (Math.abs(b) < 0.12) b = 0;
    paintBalance(b, true);
    marqueeOverride = b === 0 ? 'BALANCE: CENTER' : `BALANCE: ${Math.round(Math.abs(b) * 100)}% ${b < 0 ? 'LEFT' : 'RIGHT'}`;
    sk.player.setBalance(b);
  }, () => {
    balDragging = false;
    marqueeOverride = '';
    paintBalance(state?.balance ?? 0);
  });
});
onState(() => !balDragging && paintBalance(state?.balance ?? 0));

// EQ / PL window toggles.
const setEqButton = toggle(mainFull, 'shufrep', 219, 58, 23, 12,
  { off: [0, 61], offDown: [46, 61], on: [0, 73], onDown: [46, 73] },
  () => toggleWindow('eq'), 'Equalizer (Alt+G)');
const setPlButton = toggle(mainFull, 'shufrep', 242, 58, 23, 12,
  { off: [23, 61], offDown: [69, 61], on: [23, 73], onDown: [69, 73] },
  () => toggleWindow('pl'), 'Playlist (Alt+E)');

// Seek bar.
const posbar = el(mainFull, 16, 72, 248, 10, 'slider');
posbar.dataset.noDrag = '';
cursor(posbar, 'posbar');
setSprite(posbar, 'posbar', 0, 0);
const posThumb = el(posbar, 0, 0, 29, 10);
let seeking: number | null = null;
function paintPos(): void {
  const s = state;
  const can = !!s?.track && s.duration > 0 && s.playState !== 'stopped';
  posbar.style.visibility = can || seeking !== null ? '' : 'hidden';
  const frac = seeking ?? (s && s.duration > 0 ? s.position / s.duration : 0);
  posThumb.style.left = `${Math.round(Math.max(0, Math.min(1, frac)) * (248 - 29))}px`;
  setSprite(posThumb, 'posbar', seeking !== null ? 278 : 248, 0);
}
posbar.addEventListener('mousedown', (e) => {
  if (!state?.track || !(state.duration > 0)) return;
  drag(posbar, e, (x) => {
    seeking = Math.max(0, Math.min(1, (x - 14) / (248 - 29)));
    marqueeOverride = `SEEK TO: ${mmss(seeking * (state?.duration ?? 0))}/${mmss(state?.duration ?? 0)}`;
    paintPos();
  }, () => {
    if (seeking !== null && state) sk.player.seek(seeking * state.duration);
    seeking = null;
    marqueeOverride = '';
    paintPos();
  });
});
onState(paintPos);

// Transport.
button(mainFull, 'cbuttons', 16, 88, 23, 18, [0, 0], [0, 18], () => sk.player.previous(), 'Previous');
button(mainFull, 'cbuttons', 39, 88, 23, 18, [23, 0], [23, 18], () => sk.player.play(), 'Play');
button(mainFull, 'cbuttons', 62, 88, 23, 18, [46, 0], [46, 18], () => sk.player.toggle(), 'Pause');
button(mainFull, 'cbuttons', 85, 88, 23, 18, [69, 0], [69, 18], () => sk.player.stop(), 'Stop');
button(mainFull, 'cbuttons', 108, 88, 22, 18, [92, 0], [92, 18], () => sk.player.next(), 'Next');
button(mainFull, 'cbuttons', 136, 89, 22, 16, [114, 0], [114, 16], () => sk.player.openFiles(), 'Open files');

const setShuffle = toggle(mainFull, 'shufrep', 164, 89, 47, 15,
  { off: [28, 0], offDown: [28, 15], on: [28, 30], onDown: [28, 45] },
  () => sk.player.setShuffle(!state?.shuffle), 'Shuffle');
const setRepeat = toggle(mainFull, 'shufrep', 210, 89, 28, 15,
  { off: [0, 0], offDown: [0, 15], on: [0, 30], onDown: [0, 45] },
  () => sk.player.setRepeat(!state?.repeat), 'Repeat');
onState(() => {
  setShuffle(!!state?.shuffle);
  setRepeat(!!state?.repeat);
});

// ── window shade ──
const mainShade = el(mainWin, 0, 0, W, SHADE_H, 'layer');
setSprite(mainShade, 'titlebar', 27, 29);
mainShade.dataset.drag = '';
cursor(mainShade, 'wsnormal');
mainShade.addEventListener('dblclick', () => {
  shaded = false;
  relayout();
});
cursor(button(mainShade, 'titlebar', 6, 3, 9, 9, [0, 0], [0, 9], () => sk.window.menu(), 'Menu'), 'mmenu');
button(mainShade, 'titlebar', 244, 3, 9, 9, [9, 0], [9, 9], () => sk.window.minimize(), 'Minimize');
button(mainShade, 'titlebar', 254, 3, 9, 9, [0, 27], [9, 27], () => {
  shaded = false;
  relayout();
}, 'Restore');
button(mainShade, 'titlebar', 264, 3, 9, 9, [18, 0], [18, 9], () => sk.window.close(), 'Close');
// The transport icons are drawn on the shade background itself: invisible hit areas.
button(mainShade, '', 169, 2, 7, 10, null, null, () => sk.player.previous(), 'Previous');
button(mainShade, '', 176, 2, 10, 10, null, null, () => sk.player.play(), 'Play');
button(mainShade, '', 186, 2, 10, 10, null, null, () => sk.player.toggle(), 'Pause');
button(mainShade, '', 196, 2, 9, 10, null, null, () => sk.player.stop(), 'Stop');
button(mainShade, '', 205, 2, 10, 10, null, null, () => sk.player.next(), 'Next');
button(mainShade, '', 215, 2, 9, 10, null, null, () => sk.player.openFiles(), 'Open files');
const shadeTime = canvas(mainShade, 127, 4, 25, 6);
onState(() => {
  shadeTime.clearRect(0, 0, 25, 6);
  const s = state;
  if (!s?.track || s.playState === 'stopped') return;
  const t = remaining ? Math.max(0, s.duration - s.position) : s.position;
  const txt = mmss(t).padStart(5, ' ');
  drawText(shadeTime, (remaining ? '-' : ' ') + txt.slice(-4), 0, 0);
});

// ═════════════ equalizer ═════════════

const EQ_MIN = -12;
const EQ_MAX = 12;
let eqDragging = -1;

if (has('eqmain')) {
  onClosed.eq = () => (eqOpen = false);
  const eqBg = el(eqWin, 0, 0, W, EQ_H, 'layer');
  setSprite(eqBg, 'eqmain', 0, 0);
  eqBg.dataset.drag = '';
  cursor(eqBg, 'eqnormal');
  const eqTitle = el(eqWin, 0, 0, W, 14);
  setSprite(eqTitle, 'eqmain', 0, 134);
  eqTitle.dataset.drag = '';
  cursor(eqTitle, 'eqtitle');
  cursor(button(eqWin, 'eqmain', 264, 3, 9, 9, null, [0, 125], () => {
    eqOpen = false;
    relayout();
  }, 'Close'), 'eqclose');

  const setOn = toggle(eqWin, 'eqmain', 14, 18, 26, 12,
    { off: [10, 119], offDown: [128, 119], on: [69, 119], onDown: [187, 119] },
    () => sk.player.setEqEnabled(!state?.eq.enabled), 'Equalizer on/off');
  const setAutoLight = toggle(eqWin, 'eqmain', 40, 18, 32, 12,
    { off: [36, 119], offDown: [154, 119], on: [95, 119], onDown: [213, 119] },
    () => setAuto(!autoOn), "Auto: load each track's own preset (Presets ▸ Save… ▸ for this track)");
  button(eqWin, 'eqmain', 217, 18, 44, 12, [224, 164], [224, 176], () => togglePresets(), 'Presets');

  // Response graph.
  const graph = canvas(eqWin, 86, 17, 113, 19);
  const graphImg = () => images.get('eqmain');
  const paintGraph = (gains: number[], preamp: number) => {
    const img = graphImg();
    graph.clearRect(0, 0, 113, 19);
    if (!img?.naturalWidth || img.naturalHeight < 315) return;
    graph.drawImage(img, 0, 294, 113, 19, 0, 0, 113, 19);
    // Preamp line.
    const py = Math.round(18 - ((Math.max(EQ_MIN, Math.min(EQ_MAX, preamp)) - EQ_MIN) / (EQ_MAX - EQ_MIN)) * 18);
    graph.drawImage(img, 0, 314, 113, 1, 0, py, 113, 1);
    // A smooth curve through the 10 bands; each pixel takes the colour for its height.
    const ys = gains.map((g) => 18 - ((Math.max(EQ_MIN, Math.min(EQ_MAX, g)) - EQ_MIN) / (EQ_MAX - EQ_MIN)) * 18);
    let prev: number | null = null;
    for (let x = 0; x < 113; x++) {
      const t = (x / 112) * 9;
      const i = Math.min(8, Math.floor(t));
      const f = t - i;
      const y0 = ys[Math.max(0, i - 1)], y1 = ys[i], y2 = ys[i + 1], y3 = ys[Math.min(9, i + 2)];
      // Catmull-Rom.
      const y = 0.5 * (2 * y1 + (-y0 + y2) * f + (2 * y0 - 5 * y1 + 4 * y2 - y3) * f * f + (-y0 + 3 * y1 - 3 * y2 + y3) * f * f * f);
      const yi = Math.max(0, Math.min(18, Math.round(y)));
      const from = prev === null ? yi : Math.min(prev, yi);
      const to = prev === null ? yi : Math.max(prev, yi);
      for (let yy = from; yy <= to; yy++) graph.drawImage(img, 115, 294 + yy, 1, 1, x, yy, 1, 1);
      prev = yi;
    }
  };

  const sliders: ((db: number) => void)[] = [];
  const makeSlider = (x: number, onChange: ((db: number) => void) | null, title: string) => {
    const s = el(eqWin, x, 38, 14, 63, 'slider');
    s.title = title;
    s.dataset.noDrag = '';
    cursor(s, 'eqslid');
    const thumb = el(s, 0, 0, 11, 11);
    let active = false;
    const paint = (db: number) => {
      const v = (Math.max(EQ_MIN, Math.min(EQ_MAX, db)) - EQ_MIN) / (EQ_MAX - EQ_MIN); // 0 bottom … 1 top
      const f = Math.round(v * 27);
      setSprite(s, 'eqmain', 13 + (f % 14) * 15, 164 + Math.floor(f / 14) * 65);
      thumb.style.left = '1px';
      thumb.style.top = `${Math.round((1 - v) * 51)}px`;
      setSprite(thumb, 'eqmain', 0, active ? 176 : 164);
    };
    let last = 0;
    s.addEventListener('mousedown', (e) =>
      drag(s, e, (_x, y) => {
        active = true;
        const v = 1 - Math.max(0, Math.min(1, (y - 5) / 51));
        let db = EQ_MIN + v * (EQ_MAX - EQ_MIN);
        if (Math.abs(db) < 0.75) db = 0;
        last = db;
        paint(db);
        onChange?.(db);
        if (onChange) marqueeOverride = `EQ: ${title.toUpperCase()} ${db >= 0 ? '+' : ''}${db.toFixed(1)} DB`;
      }, () => {
        active = false;
        marqueeOverride = '';
        paint(onChange ? last : 0);
      }),
    );
    paint(0);
    return paint;
  };
  const preampSlider = makeSlider(21, (db) => {
    eqDragging = 10;
    sk.player.setEqPreamp(db);
  }, 'Preamp');
  const BANDS = ['60', '170', '310', '600', '1K', '3K', '6K', '12K', '14K', '16K'];
  for (let i = 0; i < 10; i++) {
    sliders.push(makeSlider(78 + i * 18, (db) => {
      eqDragging = i;
      sk.player.setEqGain(i, db);
    }, `${BANDS[i]} Hz`));
  }
  onState(() => {
    const eq = state?.eq;
    if (!eq) return;
    setOn(eq.enabled);
    eq.gains.forEach((g, i) => i !== eqDragging && sliders[i]?.(g));
    if (eqDragging !== 10) preampSlider(eq.preamp);
    paintGraph(eq.gains, eq.preamp);
  });
  onDocs('mouseup', () => (eqDragging = -1));

  // ── Presets: Winamp's built-in ones, the user's own (kept in skinamp.storage), .eqf files. ──
  // Winamp shows a system menu here; this is a panel over the equalizer in the playlist's colours.
  const PRESETS_KEY = 'eqPresets';
  const canStore = typeof sk.storage?.set === 'function';
  const userPresets = (): EqPreset[] => {
    if (!canStore) return [];
    try {
      const v = JSON.parse(sk.storage.get(PRESETS_KEY) ?? '[]') as unknown;
      if (!Array.isArray(v)) return [];
      return v.filter((p): p is EqPreset =>
        !!p && typeof p.name === 'string' && Array.isArray(p.gains) && p.gains.length === 10 &&
        p.gains.every((g: unknown) => typeof g === 'number') && typeof p.preamp === 'number');
    } catch {
      return [];
    }
  };
  const storePresets = (list: EqPreset[]) => sk.storage.set(PRESETS_KEY, JSON.stringify(list));
  /** Adds presets to the user's own, replacing any with the same name. */
  const addPresets = (add: EqPreset[]) => {
    const names = new Set(add.map((p) => p.name.toLowerCase()));
    storePresets([...userPresets().filter((p) => !names.has(p.name.toLowerCase())), ...add]);
  };
  const applyPreset = (p: EqPreset) => {
    p.gains.forEach((g, i) => sk.player.setEqGain(i, Math.max(EQ_MIN, Math.min(EQ_MAX, g))));
    sk.player.setEqPreamp(Math.max(EQ_MIN, Math.min(EQ_MAX, p.preamp)));
    flash(`EQ: ${p.name}`);
  };

  // ── Auto: Winamp's autoload presets. A preset saved for a track loads whenever it starts. ──
  const AUTO_KEY = 'eqAuto';
  const AUTO_PRESETS_KEY = 'eqAutoPresets';
  let autoOn = false;
  /** What a track's preset is kept under: a YouTube Music id, else the file name (urls of local files change every run). */
  const trackKey = (t: SnapshotTrack | null | undefined) =>
    !t ? '' : t.url.startsWith('ytm:') ? t.url : (t.fileName || [t.artist, t.title].filter(Boolean).join(' - ')).toLowerCase();
  const autoPresets = (): Record<string, EqPreset> => {
    if (!canStore) return {};
    try {
      const v = JSON.parse(sk.storage.get(AUTO_PRESETS_KEY) ?? '{}') as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, EqPreset>) : {};
    } catch {
      return {};
    }
  };
  const setAutoPreset = (key: string, p: EqPreset | null) => {
    const all = autoPresets();
    if (p) all[key] = p;
    else delete all[key];
    sk.storage.set(AUTO_PRESETS_KEY, JSON.stringify(all));
  };
  const loadAutoPreset = () => {
    const p = autoPresets()[trackKey(state?.track)];
    if (p && Array.isArray(p.gains) && p.gains.length === 10) applyPreset(p);
  };
  const setAuto = (on: boolean) => {
    autoOn = on;
    setAutoLight(on);
    if (canStore) sk.storage.set(AUTO_KEY, on ? '1' : '0');
    flash(on ? 'EQ AUTO: ON' : 'EQ AUTO: OFF');
    if (on) loadAutoPreset();
  };
  eqAuto = { on: () => autoOn, set: setAuto };
  let autoRestored = false;
  sk.on('track', () => {
    // The storage arrives before the first state.
    if (!autoRestored) {
      autoRestored = true;
      autoOn = canStore && sk.storage.get(AUTO_KEY) === '1';
      setAutoLight(autoOn);
    }
    if (autoOn) loadAutoPreset();
  });

  const pfont = `9px "${cfg.pledit.font.replace(/"/g, '')}", Arial, sans-serif`;
  let panel: HTMLDivElement | null = null;
  const closePresets = () => {
    panel?.remove();
    panel = null;
  };
  const togglePresets = () => (panel ? closePresets() : showPresets('load'));
  const link = (parent: HTMLElement, text: string, run: () => void, title = '') => {
    const a = document.createElement('span');
    a.textContent = text;
    a.title = title;
    Object.assign(a.style, { cursor: 'pointer', marginRight: '8px', textDecoration: 'underline' });
    a.addEventListener('click', run);
    parent.appendChild(a);
  };
  const eqfInput = document.createElement('input');
  eqfInput.type = 'file';
  eqfInput.accept = '.eqf,.q1';
  eqfInput.style.display = 'none';
  document.body.appendChild(eqfInput);
  eqfInput.addEventListener('change', async () => {
    const f = eqfInput.files?.[0];
    eqfInput.value = '';
    if (!f) return;
    let list: EqPreset[];
    try {
      list = parseEqf(new Uint8Array(await f.arrayBuffer()));
    } catch {
      return flash('Not a Winamp EQ preset file (.eqf)');
    }
    if (!list.length) return flash('No presets in that file');
    if (canStore) addPresets(list);
    applyPreset(list[0]);
    if (list.length > 1) flash(`${list.length} presets loaded from ${f.name}`);
    if (panel) showPresets('load');
  });

  function showPresets(mode: 'load' | 'delete' | 'save'): void {
    closePresets();
    const p = el(eqWin, 4, 15, W - 8, EQ_H - 19, 'menu');
    panel = p;
    p.dataset.noDrag = '';
    Object.assign(p.style, {
      background: cfg.pledit.normalBg, color: cfg.pledit.normal, border: `1px solid ${cfg.pledit.normal}`,
      boxSizing: 'border-box', font: pfont, lineHeight: '12px', padding: '2px 4px',
    });
    p.addEventListener('mousedown', (e) => e.stopPropagation());
    const head = document.createElement('div');
    Object.assign(head.style, { position: 'relative', height: '14px', whiteSpace: 'nowrap', overflow: 'hidden', color: cfg.pledit.current });
    p.appendChild(head);
    const body = document.createElement('div');
    Object.assign(body.style, {
      position: 'absolute', left: '4px', right: '4px', top: '18px', bottom: '2px', overflowY: 'auto',
      display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gridAutoRows: '12px', columnGap: '6px',
    });
    p.appendChild(body);
    const entry = (preset: EqPreset, run: () => void, user: boolean) => {
      const r = document.createElement('div');
      r.textContent = preset.name;
      r.title = user ? `${preset.name} (yours)` : preset.name;
      Object.assign(r.style, { position: 'relative', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', cursor: 'pointer', fontStyle: user ? 'italic' : '' });
      r.addEventListener('mouseenter', () => Object.assign(r.style, { background: cfg.pledit.selectedBg, color: cfg.pledit.current }));
      r.addEventListener('mouseleave', () => Object.assign(r.style, { background: '', color: '' }));
      r.addEventListener('click', run);
      body.appendChild(r);
    };
    const users = userPresets();
    if (mode === 'save') {
      head.textContent = 'Save the current settings as (Enter saves, Esc cancels):';
      body.style.display = 'block';
      const input = document.createElement('input');
      input.maxLength = 64;
      Object.assign(input.style, {
        width: '100%', height: '14px', boxSizing: 'border-box', background: cfg.pledit.normalBg, color: cfg.pledit.current,
        border: `1px solid ${cfg.pledit.normal}`, font: pfont, outline: 'none', padding: '0 2px',
      });
      body.appendChild(input);
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') showPresets('load');
        if (e.key !== 'Enter') return;
        const name = input.value.trim();
        const eq = state?.eq;
        if (!name || !eq) return;
        addPresets([{ name, gains: [...eq.gains], preamp: eq.preamp }]);
        flash(`EQ preset saved: ${name}`);
        showPresets('load');
      });
      setTimeout(() => input.focus(), 0);
      const key = trackKey(state?.track);
      if (key) {
        const row = document.createElement('div');
        row.style.marginTop = '4px';
        body.appendChild(row);
        link(row, 'Save for this track (Auto)', () => {
          const eq = state?.eq;
          if (!eq) return;
          setAutoPreset(key, { name: state?.track?.title || 'Track', gains: [...eq.gains], preamp: eq.preamp });
          flash('EQ preset saved for this track');
          if (!autoOn) setAuto(true);
          showPresets('load');
        }, 'Load these settings whenever this track starts (with Auto on)');
        if (autoPresets()[key]) {
          link(row, "Forget this track's preset", () => {
            setAutoPreset(key, null);
            flash('Track preset removed');
            showPresets('load');
          });
        }
      }
      return;
    }
    if (mode === 'delete') {
      head.textContent = users.length ? 'Click one of your presets to delete it. ' : 'You have no presets of your own. ';
      link(head, 'Back', () => showPresets('load'));
      for (const u of users) {
        entry(u, () => {
          storePresets(userPresets().filter((x) => x.name !== u.name));
          flash(`EQ preset deleted: ${u.name}`);
          showPresets('delete');
        }, true);
      }
      return;
    }
    link(head, 'Load .eqf…', () => eqfInput.click(), 'Load presets from a Winamp .eqf / .q1 file');
    if (canStore) {
      link(head, 'Save…', () => showPresets('save'), 'Save the current settings as a preset');
      link(head, 'Delete…', () => showPresets('delete'), 'Delete one of your presets');
    }
    link(head, 'Flat', () => applyPreset({ name: 'Flat', gains: new Array<number>(10).fill(0), preamp: 0 }), 'All bands and the preamp at 0 dB');
    link(head, 'Close', closePresets);
    for (const u of users) entry(u, () => applyPreset(u), true);
    for (const b of BUILTIN_PRESETS) entry(b, () => applyPreset(b), false);
  }
  onDocs('mousedown', (e) => {
    if (panel && !panel.contains(e.target as Node)) closePresets();
  });
  onDocs('keydown', (e) => {
    if (e.key === 'Escape') closePresets();
  });
}

// ═════════════ playlist ═════════════

if (has('pledit')) {
  onClosed.pl = () => (plOpen = false);
  const ROWS_TOP = 20;
  const LIST_X = 12;
  const ROW_H = 13;
  const listW = () => plW - 12 - 20;
  const listH = () => plH - 20 - 38;
  /** Keeps an element at a position computed from the playlist's current size. */
  const placers: (() => void)[] = [];
  const place = <T extends HTMLElement>(d: T, x: () => number, y: () => number): T => {
    placers.push(() => {
      d.style.left = `${x()}px`;
      d.style.top = `${y()}px`;
    });
    return d;
  };
  const sizeCanvas = (g: CanvasRenderingContext2D, w: number, h: number) => {
    const c = g.canvas;
    if (c.width === w && c.height === h) return;
    c.width = w;
    c.height = h;
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    g.imageSmoothingEnabled = false;
  };

  const frame = canvas(plWin, 0, 0, W, PL_H);
  frame.canvas.dataset.drag = '';
  cursor(frame.canvas, 'pnormal');
  const titleBar = el(plWin, 0, 0, W, 14);
  titleBar.dataset.drag = '';
  cursor(titleBar, 'ptbar');
  const paintFrame = () => {
    const img = images.get('pledit');
    if (!img?.naturalWidth) return;
    sizeCanvas(frame, plW, plH);
    const d = (sx: number, sy: number, w: number, h: number, x: number, y: number) => frame.drawImage(img, sx, sy, w, h, x, y, w, h);
    frame.fillStyle = cfg.pledit.normalBg;
    frame.fillRect(0, 0, plW, plH);
    // Top: corners, tiles, centred title.
    for (let x = 25; x < plW - 25; x += 25) d(127, 0, 25, 20, x, 0);
    d(0, 0, 25, 20, 0, 0);
    d(26, 0, 100, 20, Math.round((plW - 100) / 2), 0);
    d(153, 0, 25, 20, plW - 25, 0);
    for (let y = ROWS_TOP; y < plH - 38; y += 29) {
      d(0, 42, 12, 29, 0, y);
      d(31, 42, 20, 29, plW - 20, y);
    }
    // Bottom: left and right corners, tiles between, and the visualizer box once it fits.
    const visBox = plW >= 350;
    for (let x = 125; x < plW - 150; x += 25) d(179, 0, 25, 38, x, plH - 38);
    if (visBox) d(205, 0, 75, 38, plW - 225, plH - 38);
    d(0, 72, 125, 38, 0, plH - 38);
    d(126, 72, 150, 38, plW - 150, plH - 38);
  };

  const list = canvas(plWin, LIST_X, ROWS_TOP, listW(), listH());
  list.canvas.dataset.noDrag = '';
  cursor(list.canvas, 'pnormal');
  const visibleRows = () => Math.floor(listH() / ROW_H);
  let scroll = 0;
  // Selected rows, by index. Cleared whenever the list itself changes.
  let selected = new Set<number>();
  let anchor = -1;
  let listKey = '';
  const font = `9px "${cfg.pledit.font.replace(/"/g, '')}", Arial, sans-serif`;
  const handle = place(el(plWin, W - 15, ROWS_TOP, 8, 18), () => plW - 15, () => handleTop());
  handle.dataset.noDrag = '';
  cursor(handle, 'pvscroll');
  const maxScroll = () => Math.max(0, (state?.playlist.length ?? 0) - visibleRows());
  const handleTop = () => {
    const max = maxScroll();
    return ROWS_TOP + (max ? Math.round((scroll / max) * (listH() - 18)) : 0);
  };
  const paintList = () => {
    const s = state;
    const items = s?.playlist ?? [];
    const key = JSON.stringify(items);
    if (key !== listKey) {
      listKey = key;
      selected = new Set();
      anchor = -1;
    }
    const LW = listW();
    const LH = listH();
    sizeCanvas(list, LW, LH);
    scroll = Math.max(0, Math.min(maxScroll(), scroll));
    list.fillStyle = cfg.pledit.normalBg;
    list.fillRect(0, 0, LW, LH);
    list.font = font;
    list.textBaseline = 'middle';
    for (let r = 0; r < visibleRows(); r++) {
      const i = scroll + r;
      const it = items[i];
      if (!it) break;
      const y = r * ROW_H;
      if (selected.has(i)) {
        list.fillStyle = cfg.pledit.selectedBg;
        list.fillRect(0, y, LW, ROW_H);
      }
      list.fillStyle = i === s?.index ? cfg.pledit.current : cfg.pledit.normal;
      const dur = it.duration > 0 ? mmss(it.duration) : '';
      const dw = dur ? list.measureText(dur).width + 4 : 0;
      const name = `${i + 1}. ${it.artist ? `${it.artist} - ` : ''}${it.title}`;
      let shown = name;
      while (shown.length > 1 && list.measureText(shown).width > LW - dw - 4) shown = shown.slice(0, -1);
      if (shown !== name) shown = shown.slice(0, -1) + '…';
      list.fillText(shown, 2, y + ROW_H / 2 + 0.5);
      if (dur) {
        list.textAlign = 'right';
        list.fillText(dur, LW - 2, y + ROW_H / 2 + 0.5);
        list.textAlign = 'left';
      }
    }
    handle.style.left = `${plW - 15}px`;
    handle.style.top = `${handleTop()}px`;
    setSprite(handle, 'pledit', 52, 53);
  };
  const count = () => state?.playlist.length ?? 0;
  const rowAt = (e: MouseEvent) => {
    const r = list.canvas.getBoundingClientRect();
    return scroll + Math.floor((e.clientY - r.top) / scale / ROW_H);
  };
  list.canvas.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    closeMenu();
    const i = rowAt(e);
    if (i >= count()) {
      if (!e.ctrlKey && !e.shiftKey) selected = new Set();
    } else if (e.shiftKey && anchor >= 0) {
      if (!e.ctrlKey) selected = new Set();
      for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) selected.add(k);
    } else if (e.ctrlKey) {
      if (!selected.delete(i)) selected.add(i);
      anchor = i;
    } else {
      selected = new Set([i]);
      anchor = i;
    }
    paintList();
  });
  list.canvas.addEventListener('dblclick', (e) => {
    const i = rowAt(e);
    if (i < count()) sk.player.playIndex(i);
  });
  list.canvas.addEventListener('wheel', (e) => {
    scroll += Math.sign(e.deltaY) * 3;
    paintList();
  }, { passive: true });
  handle.addEventListener('mousedown', (e) => {
    setSprite(handle, 'pledit', 61, 53);
    drag(plWin, e, (_x, y) => {
      const max = maxScroll();
      scroll = Math.round(((y - ROWS_TOP - 9) / (listH() - 18)) * max);
      paintList();
    }, paintList);
  });
  onState(paintList);

  // Bottom bar: running time and the mini transport drawn on the bottom-right corner.
  const right = () => plW - 150;
  const totals = canvas(plWin, 0, 0, 70, 6);
  place(totals.canvas, () => right() + 7, () => plH - 28);
  const mini = canvas(plWin, 0, 0, 25, 6);
  place(mini.canvas, () => right() + 66, () => plH - 15);
  onState(() => {
    const s = state;
    const total = (s?.playlist ?? []).reduce((a, p) => a + (p.duration > 0 ? p.duration : 0), 0);
    totals.clearRect(0, 0, 70, 6);
    drawText(totals, `${s?.track ? mmss(s.duration) : '0:00'}/${mmss(total)}`, 0, 0);
    mini.clearRect(0, 0, 25, 6);
    if (s?.track && s.playState !== 'stopped') drawText(mini, mmss(s.position).padStart(5, ' '), 0, 0);
  });
  const mini_ = (dx: number, w: number, run: () => void, title: string) =>
    place(button(plWin, '', 0, 0, w, 7, null, null, run, title), () => right() + dx, () => plH - 16);
  mini_(6, 8, () => sk.player.previous(), 'Previous');
  mini_(14, 10, () => sk.player.play(), 'Play');
  mini_(24, 9, () => sk.player.toggle(), 'Pause');
  mini_(33, 9, () => sk.player.stop(), 'Stop');
  mini_(42, 8, () => sk.player.next(), 'Next');
  mini_(50, 9, () => sk.player.openFiles(), 'Open files');

  // Resize from the bottom-right corner, in Winamp's steps of 25 × 29 pixels.
  const resizer = place(el(plWin, 0, 0, 20, 20), () => plW - 20, () => plH - 20);
  resizer.dataset.noDrag = '';
  resizer.title = 'Resize';
  cursor(resizer, 'psize');
  /** Resizes the playlist while the mouse is held (only its width while it is shaded). */
  const startResize = (e: MouseEvent, widthOnly: boolean) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = docOf(e);
    const [x0, y0, w0, h0] = [e.screenX, e.screenY, plW, plH];
    const move = (ev: MouseEvent) => {
      const w = Math.min(W + 25 * 60, Math.max(W, w0 + 25 * Math.round((ev.screenX - x0) / scale / 25)));
      const h = widthOnly ? plH : Math.min(PL_H + 29 * 40, Math.max(116, h0 + 29 * Math.round((ev.screenY - y0) / scale / 29)));
      if (w === plW && h === plH) return;
      plW = w;
      plH = h;
      relayout();
    };
    const up = () => {
      doc.removeEventListener('mousemove', move);
      doc.removeEventListener('mouseup', up);
    };
    doc.addEventListener('mousemove', move);
    doc.addEventListener('mouseup', up);
  };
  resizer.addEventListener('mousedown', (e) => startResize(e, false));

  // ── Editing ──
  const all = () => Array.from({ length: count() }, (_, i) => i);
  const removeSelected = () => {
    if (selected.size) sk.playlist.remove([...selected]);
  };
  const crop = () => {
    if (selected.size) sk.playlist.remove(all().filter((i) => !selected.has(i)));
  };
  const removeDuplicates = () => {
    const seen = new Set<string>();
    const dupes = (state?.playlist ?? []).flatMap((t, i) => {
      if (seen.has(t.url)) return [i];
      seen.add(t.url);
      return [];
    });
    if (dupes.length) sk.playlist.remove(dupes);
    flash(dupes.length ? `Removed ${dupes.length} duplicate${dupes.length > 1 ? 's' : ''}` : 'No duplicates');
  };
  const select = (fn: (i: number) => boolean) => {
    selected = new Set(all().filter(fn));
    paintList();
  };
  type Entry = PlayerSnapshot['playlist'][number];
  const sortBy = (key: (t: Entry) => string) => {
    const items = state?.playlist ?? [];
    const cmp = (a: number, b: number) => key(items[a]).localeCompare(key(items[b]), undefined, { numeric: true, sensitivity: 'base' }) || a - b;
    sk.playlist.reorder(all().sort(cmp));
  };
  const shuffleList = () => {
    const order = all();
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    sk.playlist.reorder(order);
  };
  const notYet = (what: string) => () => flash(`${what}: not supported`);
  // Older players' SDKs lack the playlist file commands.
  const sdk = (name: 'addFolder' | 'load' | 'save', what: string) => () =>
    typeof sk.playlist[name] === 'function' ? sk.playlist[name]() : notYet(what)();

  // ── Pop-up menus: Winamp's sprite menus, opened upwards from their button. ──
  // Press, slide, release, or click to open and click an entry.
  type MenuItem = { sy: number; title: string; run: () => void };
  let openMenu: HTMLDivElement | null = null;
  let menuCleanup: (() => void) | null = null;
  function closeMenu(): void {
    menuCleanup?.();
    menuCleanup = null;
    openMenu?.remove();
    openMenu = null;
  }
  function popup(x: number, sx: number, items: MenuItem[], ev: MouseEvent): void {
    closeMenu();
    const h = items.length * 18;
    const m = el(plWin, x - 3, plH - 12 - h, 25, h, 'menu');
    m.dataset.noDrag = '';
    openMenu = m;
    const bar = el(m, 0, 0, 3, h);
    setSprite(bar, 'pledit', sx + 46, 111);
    let hover = -2;
    const cells = items.map((it, k) => {
      const c = el(m, 3, k * 18, 22, 18);
      c.title = it.title;
      return c;
    });
    const at = (e: MouseEvent) => {
      const r = m.getBoundingClientRect();
      const k = Math.floor((e.clientY - r.top) / scale / 18);
      return e.clientX >= r.left && e.clientX < r.right && k >= 0 && k < items.length ? k : -1;
    };
    const paint = (k: number) => {
      if (k === hover) return;
      hover = k;
      cells.forEach((c, i) => setSprite(c, 'pledit', i === k ? sx + 23 : sx, items[i].sy));
    };
    // The bottom entry covers the button: releasing before the pointer has moved to another
    // entry was a plain click on the button, so the menu stays open for a second click.
    const first = at(ev);
    const doc = docOf(ev);
    let slid = false;
    const move = (e: MouseEvent) => {
      const k = at(e);
      if (k !== first) slid = true;
      paint(k);
    };
    const up = (e: MouseEvent) => {
      const k = at(e);
      if (!slid) {
        slid = true;
        return;
      }
      closeMenu();
      if (k >= 0) items[k].run();
    };
    doc.addEventListener('mousemove', move);
    doc.addEventListener('mouseup', up);
    menuCleanup = () => {
      doc.removeEventListener('mousemove', move);
      doc.removeEventListener('mouseup', up);
    };
    paint(at(ev));
  }
  const menuButton = (x: () => number, title: string, sx: number, items: MenuItem[]) => {
    const b = place(el(plWin, 0, 0, 22, 18, 'btn'), x, () => plH - 30);
    b.title = title;
    b.dataset.noDrag = '';
    b.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (openMenu) return closeMenu();
      popup(x(), sx, items, e);
    });
  };
  // Top to bottom; the last entry sits over the button.
  menuButton(() => 14, 'Add', 0, [
    { sy: 111, title: 'Add URL (a YouTube link)', run: () => askUrl() },
    { sy: 130, title: 'Add folder', run: sdk('addFolder', 'Add folder') },
    { sy: 149, title: 'Add files', run: () => sk.player.openFiles() },
  ]);
  menuButton(() => 43, 'Remove', 54, [
    { sy: 168, title: 'Remove duplicate files', run: removeDuplicates },
    { sy: 111, title: 'Remove all', run: () => sk.playlist.clear() },
    { sy: 130, title: 'Crop (keep only the selection)', run: crop },
    { sy: 149, title: 'Remove selected', run: removeSelected },
  ]);
  menuButton(() => 72, 'Select', 104, [
    { sy: 111, title: 'Invert selection', run: () => select((i) => !selected.has(i)) },
    { sy: 130, title: 'Select none', run: () => select(() => false) },
    { sy: 149, title: 'Select all', run: () => select(() => true) },
  ]);
  menuButton(() => 101, 'Miscellaneous', 154, [
    { sy: 111, title: 'Sort list', run: () => sortMenu() },
    { sy: 130, title: 'File info', run: () => fileInfo() },
    { sy: 149, title: 'Options', run: () => toggleOptions() },
  ]);
  menuButton(() => plW - 44, 'List', 204, [
    { sy: 111, title: 'New list', run: () => sk.playlist.clear() },
    { sy: 130, title: 'Save list', run: sdk('save', 'Save list') },
    { sy: 149, title: 'Load list', run: sdk('load', 'Load list') },
  ]);

  const fileInfo = () => {
    const i = selected.size ? Math.min(...selected) : (state?.index ?? -1);
    const t = state?.playlist[i];
    if (!t) return flash('No file');
    flash(`${t.artist ? `${t.artist} - ` : ''}${t.title}${t.duration > 0 ? ` (${mmss(t.duration)})` : ''}`);
  };

  /** A small text menu in the playlist's own colours (Winamp shows a system menu here). */
  function textMenu(x: number, w: number, entries: [string, () => void][]): HTMLDivElement {
    closeMenu();
    const h = entries.length * 14 + 4;
    const m = el(plWin, x, plH - 30 - h, w, h, 'menu');
    m.dataset.noDrag = '';
    Object.assign(m.style, {
      background: cfg.pledit.normalBg, border: `1px solid ${cfg.pledit.normal}`, boxSizing: 'border-box',
      font, color: cfg.pledit.normal,
    });
    openMenu = m;
    entries.forEach(([label, run], k) => {
      const row = el(m, 0, 1 + k * 14, w - 2, 14);
      row.textContent = label;
      Object.assign(row.style, { lineHeight: '14px', padding: '0 6px', boxSizing: 'border-box', whiteSpace: 'nowrap' });
      row.addEventListener('mouseenter', () => Object.assign(row.style, { background: cfg.pledit.selectedBg, color: cfg.pledit.current }));
      row.addEventListener('mouseleave', () => Object.assign(row.style, { background: '', color: '' }));
      row.addEventListener('mousedown', (e) => e.stopPropagation());
      row.addEventListener('mouseup', () => {
        closeMenu();
        run();
      });
    });
    return m;
  }
  function sortMenu(): void {
    textMenu(101, 110, [
      ['Sort by title', () => sortBy((t) => t.title)],
      ['Sort by artist', () => sortBy((t) => `${t.artist}\u0000${t.title}`)],
      ['Sort by length', () => sortBy((t) => String(Math.round(t.duration)).padStart(8, '0'))],
      ['Reverse list', () => sk.playlist.reorder(all().reverse())],
      ['Randomize list', shuffleList],
    ]);
  }

  /** "Add URL": a one-line box over the playlist. YouTube / YouTube Music links play through YouTube Music. */
  function askUrl(): void {
    if (typeof sk.playlist.addUrl !== 'function') return notYet('Add URL')();
    closeMenu();
    const box = el(plWin, LIST_X, ROWS_TOP, listW(), 34, 'menu');
    box.dataset.noDrag = '';
    Object.assign(box.style, {
      background: cfg.pledit.normalBg, border: `1px solid ${cfg.pledit.normal}`, boxSizing: 'border-box',
      font, color: cfg.pledit.normal, padding: '2px 4px',
    });
    box.textContent = 'Add URL (YouTube link), Enter to add, Esc to cancel:';
    const input = document.createElement('input');
    Object.assign(input.style, {
      position: 'absolute', left: '4px', right: '4px', bottom: '3px', height: '13px', boxSizing: 'border-box',
      background: cfg.pledit.normalBg, color: cfg.pledit.current, border: `1px solid ${cfg.pledit.normal}`,
      font, outline: 'none', padding: '0 2px',
    });
    box.appendChild(input);
    openMenu = box;
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') closeMenu();
      if (e.key === 'Enter') {
        const url = input.value.trim();
        closeMenu();
        if (!url) return;
        if (/youtu\.?be/i.test(url)) sk.playlist.addUrl(url);
        else flash('Only YouTube links can be added');
      }
    });
    setTimeout(() => input.focus(), 0);
  }

  onDocs('mousedown', (e) => {
    if (openMenu && !openMenu.contains(e.target as Node)) closeMenu();
  });

  // Delete removes the selection; Ctrl+A selects everything.
  onDocs('keydown', (e) => {
    if (!plOpen) return;
    if (e.key === 'Delete') removeSelected();
    else if (e.key === 'Escape') closeMenu();
    else if (e.ctrlKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      select(() => true);
    }
  });
  const close = place(button(plWin, 'pledit', 0, 3, 9, 9, null, [52, 42], () => {
    plOpen = false;
    relayout();
  }, 'Close'), () => plW - 11, () => 3);
  cursor(close, 'pclose');
  const setPlShade = (on: boolean) => {
    plShaded = on;
    relayout();
  };
  cursor(place(button(plWin, 'pledit', 0, 3, 9, 9, null, [62, 42], () => setPlShade(true), 'Window shade'), () => plW - 21, () => 3), 'pwinbut');
  titleBar.addEventListener('dblclick', () => setPlShade(true));

  // ── Window shade: a 14-pixel bar with the current track and its length (Webamp's layout). ──
  const shade = el(plWin, 0, 0, W, SHADE_H, 'layer');
  shade.dataset.drag = '';
  cursor(shade, 'pwsnorm');
  shade.addEventListener('dblclick', (e) => {
    if (e.target === shadeBar.canvas) setPlShade(false);
  });
  const shadeBar = canvas(shade, 0, 0, W, SHADE_H);
  shadeBar.canvas.dataset.drag = '';
  const paintShade = () => {
    const img = images.get('pledit');
    if (!plShaded || !img?.naturalWidth) return;
    sizeCanvas(shadeBar, plW, SHADE_H);
    const d = (sx: number, sy: number, w: number, x: number) => shadeBar.drawImage(img, sx, sy, w, SHADE_H, x, 0, w, SHADE_H);
    for (let x = 25; x < plW - 50; x += 25) d(72, 57, 25, x);
    d(72, 42, 25, 0);
    d(99, 42, 50, plW - 50);
    const s = state;
    const t = s?.track;
    const time = t && t.duration > 0 ? mmss(t.duration) : '';
    const room = Math.floor((plW - 5 - 30 - time.length * 5 - 5) / 5);
    let name = t ? `${s!.index + 1}. ${t.artist ? `${t.artist} - ` : ''}${t.title}` : '';
    if (name.length > room) name = name.slice(0, Math.max(0, room - 3)) + '...';
    drawText(shadeBar, name, 5, 4);
    drawText(shadeBar, time, plW - 30 - time.length * 5, 4);
  };
  cursor(place(button(shade, 'pledit', 0, 3, 9, 9, null, [150, 42], () => setPlShade(false), 'Restore'), () => plW - 21, () => 3), 'pwinbut');
  cursor(place(button(shade, 'pledit', 0, 3, 9, 9, null, [52, 42], () => {
    plOpen = false;
    relayout();
  }, 'Close'), () => plW - 11, () => 3), 'pclose');
  const shadeSize = place(el(shade, 0, 3, 9, 9), () => plW - 29, () => 3);
  shadeSize.dataset.noDrag = '';
  shadeSize.title = 'Resize';
  cursor(shadeSize, 'pwssize');
  shadeSize.addEventListener('mousedown', (e) => startResize(e, true));
  onState(paintShade);

  layoutHooks.push(() => {
    titleBar.style.width = `${plW}px`;
    shade.style.width = `${plW}px`;
    shade.style.display = plShaded ? '' : 'none';
    paintShade();
    placers.forEach((fn) => fn());
    if (openMenu) closeMenu();
    paintFrame();
    paintList();
  });
  void imagesReady.then(() => {
    paintFrame();
    paintList();
  });
}

// ═════════════ gen.bmp windows ═════════════
// gen.bmp is Winamp's generic window: title bar tiles, side tiles, bottom pieces and a
// variable-width alphabet (A–Z, 7 px tall) for the title.

const genLetters = new Map<string, [number, number]>();
/** The alphabet's letters: the selected row at y 88, each followed by a column of the background colour. */
function readGenLetters(img: HTMLImageElement): void {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  if (c.height < 95) return;
  const row = g.getImageData(0, 88, c.width, 1).data;
  const px = (x: number) => `${row[x * 4]},${row[x * 4 + 1]},${row[x * 4 + 2]}`;
  const bg = px(0);
  let x = 1;
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    let end = x;
    while (end < c.width && px(end) !== bg) end++;
    genLetters.set(ch, [x, end - x]);
    x = end + 1;
  }
}

/** Paints a gen.bmp frame of w × h with `title`, leaving the client area (11, 20)–(w−8, h−14) clear. */
function paintGenFrame(frame: CanvasRenderingContext2D, w: number, h: number, title: string): void {
  const img = images.get('gen');
  if (!img?.naturalWidth) {
    frame.fillStyle = '#000';
    frame.fillRect(0, 0, w, h);
    frame.clearRect(11, 20, w - 19, h - 34);
    return;
  }
  if (!genLetters.size) readGenLetters(img);
  const d = (sx: number, sy: number, sw: number, sh: number, x: number, y: number) => frame.drawImage(img, sx, sy, sw, sh, x, y, sw, sh);
  frame.clearRect(0, 0, w, h);
  // Title over centre tiles, between the left / right end pieces.
  const textW = [...title].reduce((a, ch) => a + (ch === ' ' ? 4 : genLetters.get(ch)?.[1] ?? 5) + 1, -1);
  const centreW = Math.ceil((textW + 4) / 25) * 25;
  const cx = Math.round((w - centreW) / 2);
  for (let x = 25; x < w - 25; x += 25) d(104, 0, 25, 20, x, 0);
  d(26, 0, 25, 20, cx - 25, 0);
  for (let x = cx; x < cx + centreW; x += 25) d(52, 0, 25, 20, x, 0);
  d(78, 0, 25, 20, cx + centreW, 0);
  d(0, 0, 25, 20, 0, 0);
  d(130, 0, 25, 20, w - 25, 0);
  let tx = cx + Math.round((centreW - textW) / 2);
  for (const ch of title) {
    const l = genLetters.get(ch);
    if (l) d(l[0], 88, l[1], 7, tx, 4);
    tx += (ch === ' ' ? 4 : l?.[1] ?? 5) + 1;
  }
  // Sides: tiles, with the bottom pieces just above the bottom bar.
  for (let y = 20; y < h - 14 - 24; y += 29) {
    d(127, 42, 11, 29, 0, y);
    d(139, 42, 8, 29, w - 8, y);
  }
  d(158, 42, 11, 24, 0, h - 14 - 24);
  d(170, 42, 8, 24, w - 8, h - 14 - 24);
  for (let x = 125; x < w - 125; x += 25) d(127, 72, 25, 14, x, h - 14);
  d(0, 42, 125, 14, 0, h - 14);
  d(0, 57, 125, 14, w - 125, h - 14);
  frame.clearRect(11, 20, w - 19, h - 34);
}

// ═════════════ media library (YouTube Music) ═════════════
// Winamp 5's Media Library, here for YouTube Music: a gen.bmp window with the player's panel
// in the playlist editor's colours and font (pledit.txt). Alt+L, the Options menu, Ctrl+B.

function toggleMl(): void {
  mlOpen = !mlOpen;
  relayout();
  if (mlOpen) setTimeout(() => mlPanel?.focusSearch(), 50);
}
let mlPanel: ReturnType<typeof sk.library.mount> | null = null;
if (sk.library) {
  sk.library.onToggle(() => toggleMl());
  const frame = canvas(mlWin, 0, 0, ML_W, ML_H);
  frame.canvas.dataset.drag = '';
  const titleBar = el(mlWin, 0, 0, ML_W, 14);
  titleBar.dataset.drag = '';
  onClosed.ml = () => (mlOpen = false);
  const close = button(mlWin, has('gen') ? 'gen' : '', ML_W - 11, 3, 9, 9, null, has('gen') ? [148, 42] : null, () => {
    mlOpen = false;
    relayout();
  }, 'Close (Alt+L)');
  if (!has('gen')) close.style.background = '#888';
  const area = el(mlWin, 11, 20, ML_W - 19, ML_H - 34);
  area.dataset.noDrag = '';
  const p = cfg.pledit;
  mlPanel = sk.library.mount(area, {
    bg: p.normalBg,
    fg: p.normal,
    muted: `color-mix(in srgb, ${p.normal} 65%, ${p.normalBg})`,
    selBg: p.selectedBg,
    selFg: p.current,
    line: `color-mix(in srgb, ${p.normal} 30%, ${p.normalBg})`,
    font: `9px "${p.font.replace(/"/g, '')}", Arial, sans-serif`,
  });
  const paint = () => paintGenFrame(frame, ML_W, ML_H, 'MEDIA LIBRARY');
  void imagesReady.then(paint);
}

// ═════════════ video ═════════════
// Opens below the other windows while a video plays (closing it hides it until the next
// video). The picture shows through the transparent [data-video] area; double-click it for
// fullscreen. Framed with gen.bmp, Winamp's generic window, when the skin has one.

{
  const frame = canvas(vidWin, 0, 0, W, VID_H);
  frame.canvas.dataset.drag = '';
  const area = el(vidWin, 11, 20, W - 19, VID_H - 34);
  area.dataset.video = '';
  area.dataset.noDrag = '';
  area.addEventListener('dblclick', () => sk.video.toggleFullscreen());
  const titleBar = el(vidWin, 0, 0, W, 14);
  titleBar.dataset.drag = '';
  let closedFor = '';
  /** Opened by hand (Alt+V, the menus): stays open without a picture, as Winamp's does. */
  let pinned = false;
  onClosed.vid = () => {
    closedFor = state?.track?.url ?? '';
    pinned = false;
    vidOpen = false;
  };
  const close = button(vidWin, has('gen') ? 'gen' : '', W - 11, 3, 9, 9, null, has('gen') ? [148, 42] : null, () => {
    closedFor = state?.track?.url ?? '';
    pinned = false;
    vidOpen = false;
    relayout();
  }, 'Close');
  if (!has('gen')) close.style.background = '#888';
  // Closed, it stays closed until the next track: this brings it back (empty without a picture).
  toggleVid = () => {
    if (vidOpen) {
      closedFor = state?.track?.url ?? '';
      pinned = false;
      vidOpen = false;
    } else {
      closedFor = '';
      pinned = true;
      vidOpen = true;
    }
    relayout();
  };
  sk.video?.onToggle?.(() => toggleVid());

  const paint = () => paintGenFrame(frame, W, VID_H, 'VIDEO');
  void imagesReady.then(paint);
  onState(() => {
    const url = state?.track?.url ?? '';
    if (closedFor && closedFor !== url) closedFor = '';
    const want = pinned || (!!state?.video && !closedFor);
    if (want !== vidOpen) {
      vidOpen = want;
      relayout();
    }
  });
}

// ═════════════ MilkDrop ═════════════
// Winamp's visualization plug-in window (Ctrl+Shift+K): a gen.bmp window whose client area is a
// [data-milkdrop] region the player draws MilkDrop into. Click: next preset, Shift+click: back.

function toggleMd(): void {
  mdOpen = !mdOpen;
  relayout();
}
sk.milkdrop?.onToggle?.(() => toggleMd());
{
  const frame = canvas(mdWin, 0, 0, W, VID_H);
  frame.canvas.dataset.drag = '';
  const area = el(mdWin, 11, 20, W - 19, VID_H - 34);
  area.dataset.milkdrop = '';
  area.dataset.noDrag = '';
  area.style.background = '#000';
  area.title = 'Click: next preset, Shift+click: previous';
  const titleBar = el(mdWin, 0, 0, W, 14);
  titleBar.dataset.drag = '';
  onClosed.md = () => (mdOpen = false);
  const close = button(mdWin, has('gen') ? 'gen' : '', W - 11, 3, 9, 9, null, has('gen') ? [148, 42] : null, () => {
    mdOpen = false;
    relayout();
  }, 'Close (Ctrl+Shift+K)');
  if (!has('gen')) close.style.background = '#888';
  void imagesReady.then(() => paintGenFrame(frame, W, VID_H, 'MILKDROP'));
}

// ───────────── keyboard (Winamp's z x c v b) ─────────────

onDocs('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
    e.preventDefault();
    return setDouble(scale === 1);
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    return toggleMd();
  }
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    const k = e.key.toLowerCase();
    if (k === 'g' || k === 'e') {
      e.preventDefault();
      toggleWindow(k === 'g' ? 'eq' : 'pl');
    } else if (k === 'l') {
      e.preventDefault();
      toggleMl();
    } else if (k === 'v') {
      e.preventDefault();
      toggleVid();
    }
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if ((e.target as HTMLElement | null)?.closest?.('input, textarea')) return;
  const s = state;
  if (e.key === 'Escape') return closeOptions();
  switch (e.key.toLowerCase()) {
    case 'r': return s && sk.player.setRepeat(!s.repeat);
    case 's': return s && sk.player.setShuffle(!s.shuffle);
    case 'z': return sk.player.previous();
    case 'x': return sk.player.play();
    case 'c': return sk.player.toggle();
    case 'v': return sk.player.stop();
    case 'b': return sk.player.next();
    case 'l': return sk.player.openFiles();
    case 'arrowup': return s && sk.player.setVolume(Math.min(1, s.volume + 0.05));
    case 'arrowdown': return s && sk.player.setVolume(Math.max(0, s.volume - 0.05));
    case 'arrowleft': return s && sk.player.seek(Math.max(0, s.position - 5));
    case 'arrowright': return s && sk.player.seek(s.position + 5);
  }
});

// ───────────── start ─────────────

relayout();
// Bitmap-font text drawn before text.bmp loaded is blank: repaint once everything has loaded.
void imagesReady.then(() => state && listeners.forEach((fn) => fn()));
sk.on('state', (s) => {
  state = s;
  if (!layoutLoaded) restoreLayout();
  listeners.forEach((fn) => fn());
});
