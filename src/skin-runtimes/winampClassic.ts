// Runtime for imported Winamp 2 classic skins (.wsz).
//
// The .wsz importer (src/renderer/skins/import/wsz.ts) turns the skin's BMPs into PNGs
// and writes an html-engine .skinamp package: index.html, config.js (window.WSZ, see
// WszConfig) and this file, bundled. It runs inside the native skin sandbox and talks to
// the player only through the skinamp SDK, like any hand-written native skin.
//
// The three classic windows (main, equalizer, playlist) are stacked in one window, and
// the EQ / PL buttons show or hide them. Sprite coordinates follow the classic skin
// layout (as documented by Webamp, MIT).
import type { PlayerSnapshot } from '../shared/skinProtocolTypes';
import type {} from '../skin-sdk/sdk';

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

const has = (name: string) => !!cfg.images[name];
const sheet = (name: string) => cfg.images[name];

// ───────────── DOM helpers ─────────────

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
  e.preventDefault();
  e.stopPropagation();
  const at = (ev: MouseEvent) => {
    const r = target.getBoundingClientRect();
    fn(ev.clientX - r.left, ev.clientY - r.top);
  };
  at(e);
  const up = () => {
    document.removeEventListener('mousemove', at);
    document.removeEventListener('mouseup', up);
    done?.();
  };
  document.addEventListener('mousemove', at);
  document.addEventListener('mouseup', up);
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
    paint(true);
    const release = (ev: MouseEvent) => {
      document.removeEventListener('mouseup', release);
      paint(false);
      if (b.contains(ev.target as Node)) onClick();
    };
    document.addEventListener('mouseup', release);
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
  const paint = () => {
    const p = on ? (pressed ? sprites.onDown : sprites.on) : pressed ? sprites.offDown : sprites.off;
    setSprite(b, name, p[0], p[1]);
  };
  paint();
  b.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    pressed = true;
    paint();
    const release = (ev: MouseEvent) => {
      document.removeEventListener('mouseup', release);
      pressed = false;
      paint();
      if (b.contains(ev.target as Node)) onClick();
    };
    document.addEventListener('mouseup', release);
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

let state: PlayerSnapshot | null = null;
let shaded = false;
let eqOpen = has('eqmain');
let plOpen = has('pledit');
const listeners: (() => void)[] = [];
const onState = (fn: () => void) => listeners.push(fn);

function clipTo(win: HTMLElement, section: string): void {
  const polys = cfg.region[section];
  if (!polys?.length) {
    win.style.clipPath = '';
    return;
  }
  const d = polys.map((p) => 'M' + p.map(([x, y]) => `${x} ${y}`).join(' L') + ' Z').join(' ');
  win.style.clipPath = `path(evenodd, "${d}")`;
}

function relayout(): void {
  const mainH = shaded ? SHADE_H : MAIN_H;
  mainWin.style.height = `${mainH}px`;
  mainFull.style.display = shaded ? 'none' : '';
  mainShade.style.display = shaded ? '' : 'none';
  clipTo(mainWin, shaded ? 'windowshade' : 'normal');
  let y = mainH;
  eqWin.style.display = eqOpen ? '' : 'none';
  eqWin.style.top = `${y}px`;
  if (eqOpen) y += EQ_H;
  plWin.style.display = plOpen ? '' : 'none';
  plWin.style.top = `${y}px`;
  if (plOpen) y += PL_H;
  app.style.height = `${y}px`;
  sk.window.setSize(W, y);
  setEqButton(eqOpen);
  setPlButton(plOpen);
}

// ═════════════ main window ═════════════

const mainFull = el(mainWin, 0, 0, W, MAIN_H, 'layer');
setSprite(mainFull, 'main', 0, 0);
mainFull.dataset.drag = '';

// Title bar (double-click: window shade).
const title = el(mainFull, 0, 0, W, 14);
setSprite(title, 'titlebar', 27, 0);
title.dataset.drag = '';
title.addEventListener('dblclick', () => {
  shaded = true;
  relayout();
});
button(mainFull, 'titlebar', 6, 3, 9, 9, [0, 0], [0, 9], () => sk.window.menu(), 'Menu');
button(mainFull, 'titlebar', 244, 3, 9, 9, [9, 0], [9, 9], () => sk.window.minimize(), 'Minimize');
button(mainFull, 'titlebar', 254, 3, 9, 9, [0, 18], [9, 18], () => {
  shaded = true;
  relayout();
}, 'Window shade');
button(mainFull, 'titlebar', 264, 3, 9, 9, [18, 0], [18, 9], () => sk.window.close(), 'Close');
setSprite(el(mainFull, 10, 22, 8, 43), 'titlebar', 304, 0);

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

// Stereo indicator (the player always outputs stereo).
const stereo = el(mainFull, 239, 41, 29, 12);
const mono = el(mainFull, 212, 41, 27, 12);
onState(() => {
  const on = state?.playState === 'playing';
  setSprite(stereo, 'monoster', 0, on ? 0 : 12);
  setSprite(mono, 'monoster', 29, 12);
});

// Visualizer: spectrum analyser, click to turn it off and on.
const vis = canvas(mainFull, 24, 43, 76, 16);
const visEl = vis.canvas;
visEl.dataset.noDrag = '';
let visOn = true;
let unsubVis: (() => void) | null = null;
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
function syncVis(): void {
  const want = visOn && state?.playState === 'playing';
  if (want && !unsubVis) unsubVis = sk.spectrum(19, drawSpectrum);
  if (!want && unsubVis) {
    unsubVis();
    unsubVis = null;
    peaks.fill(0);
    vis.clearRect(0, 0, 76, 16);
  }
}
visEl.addEventListener('mousedown', (e) => {
  e.stopPropagation();
  visOn = !visOn;
  syncVis();
});
onState(syncVis);

// Volume and balance sliders.
const hasVolThumb = (sheet('volume')?.h ?? 0) >= 433;
const volume = el(mainFull, 107, 57, 68, 13, 'slider');
volume.dataset.noDrag = '';
const volThumb = el(volume, 0, 1, 14, 11);
let volDragging = false;
function paintVolume(v: number): void {
  const idx = Math.round(v * 27);
  setSprite(volume, 'volume', 0, idx * 15);
  volThumb.style.left = `${Math.round(v * (68 - 14))}px`;
  if (hasVolThumb) setSprite(volThumb, 'volume', volDragging ? 0 : 15, 422);
}
volume.addEventListener('mousedown', (e) => {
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

// Balance: shown and draggable, but the player has no balance control, so it springs back.
const balSheet = has('balance') ? 'balance' : 'volume';
const balance = el(mainFull, 177, 57, 38, 13, 'slider');
balance.dataset.noDrag = '';
const balThumb = el(balance, 12, 1, 14, 11);
function paintBalance(b: number, active = false): void {
  const idx = Math.round(Math.abs(b) * 27);
  setSprite(balance, balSheet, balSheet === 'balance' ? 9 : 0, idx * 15);
  balThumb.style.left = `${Math.round(((b + 1) / 2) * (38 - 14))}px`;
  if ((sheet(balSheet)?.h ?? 0) >= 433) setSprite(balThumb, balSheet, active ? 0 : 15, 422);
}
paintBalance(0);
balance.addEventListener('mousedown', (e) =>
  drag(balance, e, (x) => {
    const b = Math.max(-1, Math.min(1, ((x - 7) / (38 - 14)) * 2 - 1));
    paintBalance(b, true);
    marqueeOverride = Math.abs(b) < 0.05 ? 'BALANCE: CENTER' : `BALANCE: ${Math.round(Math.abs(b) * 100)}% ${b < 0 ? 'LEFT' : 'RIGHT'}`;
  }, () => {
    marqueeOverride = '';
    paintBalance(0);
  }),
);

// EQ / PL window toggles.
const setEqButton = toggle(mainFull, 'shufrep', 219, 58, 23, 12,
  { off: [0, 61], offDown: [46, 61], on: [0, 73], onDown: [46, 73] },
  () => {
    if (!has('eqmain')) return;
    eqOpen = !eqOpen;
    relayout();
  }, 'Equalizer');
const setPlButton = toggle(mainFull, 'shufrep', 242, 58, 23, 12,
  { off: [23, 61], offDown: [69, 61], on: [23, 73], onDown: [69, 73] },
  () => {
    if (!has('pledit')) return;
    plOpen = !plOpen;
    relayout();
  }, 'Playlist');

// Seek bar.
const posbar = el(mainFull, 16, 72, 248, 10, 'slider');
posbar.dataset.noDrag = '';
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
mainShade.addEventListener('dblclick', () => {
  shaded = false;
  relayout();
});
button(mainShade, 'titlebar', 6, 3, 9, 9, [0, 0], [0, 9], () => sk.window.menu(), 'Menu');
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
  const eqBg = el(eqWin, 0, 0, W, EQ_H, 'layer');
  setSprite(eqBg, 'eqmain', 0, 0);
  eqBg.dataset.drag = '';
  const eqTitle = el(eqWin, 0, 0, W, 14);
  setSprite(eqTitle, 'eqmain', 0, 134);
  eqTitle.dataset.drag = '';
  button(eqWin, 'eqmain', 264, 3, 9, 9, null, [0, 125], () => {
    eqOpen = false;
    relayout();
  }, 'Close');

  const setOn = toggle(eqWin, 'eqmain', 14, 18, 26, 12,
    { off: [10, 119], offDown: [128, 119], on: [69, 119], onDown: [187, 119] },
    () => sk.player.setEqEnabled(!state?.eq.enabled), 'Equalizer on/off');
  toggle(eqWin, 'eqmain', 40, 18, 32, 12,
    { off: [36, 119], offDown: [154, 119], on: [95, 119], onDown: [213, 119] },
    () => undefined, 'Auto (not supported)');
  button(eqWin, 'eqmain', 217, 18, 44, 12, [224, 164], [224, 176], () => {
    for (let i = 0; i < 10; i++) sk.player.setEqGain(i, 0);
  }, 'Presets: reset to flat');

  // Response graph.
  const graph = canvas(eqWin, 86, 17, 113, 19);
  const graphImg = () => images.get('eqmain');
  const paintGraph = (gains: number[]) => {
    const img = graphImg();
    graph.clearRect(0, 0, 113, 19);
    if (!img?.naturalWidth || img.naturalHeight < 315) return;
    graph.drawImage(img, 0, 294, 113, 19, 0, 0, 113, 19);
    // Preamp line (the player has no separate preamp: it sits at 0 dB).
    graph.drawImage(img, 0, 314, 113, 1, 0, 9, 113, 1);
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
  makeSlider(21, null, 'Preamp (not supported)');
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
    paintGraph(eq.gains);
  });
  document.addEventListener('mouseup', () => (eqDragging = -1));
}

// ═════════════ playlist ═════════════

if (has('pledit')) {
  const frame = canvas(plWin, 0, 0, W, PL_H);
  frame.canvas.dataset.drag = '';
  const ROWS_TOP = 20;
  const LIST_X = 12;
  const LIST_W = W - 12 - 20;
  const LIST_H = PL_H - 20 - 38;
  const ROW_H = 13;
  const paintFrame = () => {
    const img = images.get('pledit');
    if (!img?.naturalWidth) return;
    const d = (sx: number, sy: number, w: number, h: number, x: number, y: number) => frame.drawImage(img, sx, sy, w, h, x, y, w, h);
    frame.fillStyle = cfg.pledit.normalBg;
    frame.fillRect(0, 0, W, PL_H);
    // Top: corners, tiles, centred title.
    for (let x = 25; x < W - 25; x += 25) d(127, 0, 25, 20, x, 0);
    d(0, 0, 25, 20, 0, 0);
    d(26, 0, 100, 20, Math.round((W - 100) / 2), 0);
    d(153, 0, 25, 20, W - 25, 0);
    for (let y = ROWS_TOP; y < PL_H - 38; y += 29) {
      d(0, 42, 12, 29, 0, y);
      d(31, 42, 20, 29, W - 20, y);
    }
    d(0, 72, 125, 38, 0, PL_H - 38);
    d(126, 72, 150, 38, W - 150, PL_H - 38);
  };

  const list = canvas(plWin, LIST_X, ROWS_TOP, LIST_W, LIST_H);
  list.canvas.dataset.noDrag = '';
  const visibleRows = Math.floor(LIST_H / ROW_H);
  let scroll = 0;
  let selected = -1;
  const font = `9px "${cfg.pledit.font.replace(/"/g, '')}", Arial, sans-serif`;
  const handle = el(plWin, W - 15, ROWS_TOP, 8, 18);
  handle.dataset.noDrag = '';
  const maxScroll = () => Math.max(0, (state?.playlist.length ?? 0) - visibleRows);
  const paintList = () => {
    const s = state;
    const items = s?.playlist ?? [];
    scroll = Math.max(0, Math.min(maxScroll(), scroll));
    list.fillStyle = cfg.pledit.normalBg;
    list.fillRect(0, 0, LIST_W, LIST_H);
    list.font = font;
    list.textBaseline = 'middle';
    for (let r = 0; r < visibleRows; r++) {
      const i = scroll + r;
      const it = items[i];
      if (!it) break;
      const y = r * ROW_H;
      if (i === selected) {
        list.fillStyle = cfg.pledit.selectedBg;
        list.fillRect(0, y, LIST_W, ROW_H);
      }
      list.fillStyle = i === s?.index ? cfg.pledit.current : cfg.pledit.normal;
      const dur = it.duration > 0 ? mmss(it.duration) : '';
      const dw = dur ? list.measureText(dur).width + 4 : 0;
      const name = `${i + 1}. ${it.artist ? `${it.artist} - ` : ''}${it.title}`;
      let shown = name;
      while (shown.length > 1 && list.measureText(shown).width > LIST_W - dw - 4) shown = shown.slice(0, -1);
      if (shown !== name) shown = shown.slice(0, -1) + '…';
      list.fillText(shown, 2, y + ROW_H / 2 + 0.5);
      if (dur) {
        list.textAlign = 'right';
        list.fillText(dur, LIST_W - 2, y + ROW_H / 2 + 0.5);
        list.textAlign = 'left';
      }
    }
    const max = maxScroll();
    handle.style.top = `${ROWS_TOP + (max ? Math.round((scroll / max) * (LIST_H - 18)) : 0)}px`;
    setSprite(handle, 'pledit', 52, 53);
  };
  list.canvas.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    const r = list.canvas.getBoundingClientRect();
    const i = scroll + Math.floor((e.clientY - r.top) / ROW_H);
    selected = i < (state?.playlist.length ?? 0) ? i : -1;
    paintList();
  });
  list.canvas.addEventListener('dblclick', (e) => {
    const r = list.canvas.getBoundingClientRect();
    const i = scroll + Math.floor((e.clientY - r.top) / ROW_H);
    if (i < (state?.playlist.length ?? 0)) sk.player.playIndex(i);
  });
  list.canvas.addEventListener('wheel', (e) => {
    scroll += Math.sign(e.deltaY) * 3;
    paintList();
  }, { passive: true });
  handle.addEventListener('mousedown', (e) => {
    setSprite(handle, 'pledit', 61, 53);
    drag(plWin, e, (_x, y) => {
      const max = maxScroll();
      scroll = Math.round(((y - ROWS_TOP - 9) / (LIST_H - 18)) * max);
      paintList();
    }, paintList);
  });
  onState(paintList);

  // Bottom bar: running time and the mini transport drawn on the bottom-right corner.
  const bottomRight = W - 150;
  const totals = canvas(plWin, bottomRight + 7, PL_H - 28, 70, 6);
  const mini = canvas(plWin, bottomRight + 66, PL_H - 15, 25, 6);
  onState(() => {
    const s = state;
    const total = (s?.playlist ?? []).reduce((a, p) => a + (p.duration > 0 ? p.duration : 0), 0);
    totals.clearRect(0, 0, 70, 6);
    drawText(totals, `${s?.track ? mmss(s.duration) : '0:00'}/${mmss(total)}`, 0, 0);
    mini.clearRect(0, 0, 25, 6);
    if (s?.track && s.playState !== 'stopped') drawText(mini, mmss(s.position).padStart(5, ' '), 0, 0);
  });
  const by = PL_H - 16;
  button(plWin, '', bottomRight + 6, by, 8, 7, null, null, () => sk.player.previous(), 'Previous');
  button(plWin, '', bottomRight + 14, by, 10, 7, null, null, () => sk.player.play(), 'Play');
  button(plWin, '', bottomRight + 24, by, 9, 7, null, null, () => sk.player.toggle(), 'Pause');
  button(plWin, '', bottomRight + 33, by, 9, 7, null, null, () => sk.player.stop(), 'Stop');
  button(plWin, '', bottomRight + 42, by, 8, 7, null, null, () => sk.player.next(), 'Next');
  button(plWin, '', bottomRight + 50, by, 9, 7, null, null, () => sk.player.openFiles(), 'Open files');
  // ADD (opens files); the other menus need playlist editing, which the player doesn't expose to skins yet.
  button(plWin, '', 14, PL_H - 30, 22, 18, null, null, () => sk.player.openFiles(), 'Add files');
  button(plWin, 'pledit', 264, 3, 9, 9, null, [52, 42], () => {
    plOpen = false;
    relayout();
  }, 'Close');

  void imagesReady.then(() => {
    paintFrame();
    paintList();
  });
}

// ───────────── keyboard (Winamp's z x c v b) ─────────────

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const s = state;
  switch (e.key.toLowerCase()) {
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
sk.on('state', (s) => {
  state = s;
  listeners.forEach((fn) => fn());
});
