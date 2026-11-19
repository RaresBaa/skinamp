// Runtime for imported K-Jöfol skins (.kjofol / .zip).
//
// The importer (src/renderer/skins/import/kjofol.ts) reads the skin's .rc file, turns the
// bitmaps into PNGs (magenta = transparent), crops what each control needs and writes
// window.KJ (KjConfig). This file, bundled, draws it and talks to the player only through
// the skinamp SDK, like any hand-written native skin. Behaviour follows K-Jöfol as
// re-implemented by Noatun's K-Jöfol loader:
//   - seek bar and volume knob use a grey "value map": each grey pixel's level (0–255) is
//     the value that pixel stands for; the seek bar lights every pixel below the position
//   - the volume knob is a strip of frames; text uses fixed-layout bitmap fonts, centred
//     when short and scrolling when long
import type { PlayerSnapshot } from '../shared/skinProtocolTypes';
import type {} from '../skin-sdk/sdk';

/** x, y, width, height in background pixels. */
export type Rect = [number, number, number, number];

export interface KjButton {
  /** .rc name without "button", e.g. "play", "nextsong", "equalizeron". */
  id: string;
  rect: Rect;
  /** Cropped pressed image (same size as rect). */
  pressed?: string;
  tip?: string;
}

/** A strip of equally wide frames. */
export interface KjFrames {
  url: string;
  w: number;
  h: number;
  count: number;
}

export interface KjFont {
  url: string;
  w: number;
  h: number;
  spacing: number;
  /** Characters on each row of the image. */
  rows: string[];
}

export interface KjConfig {
  name: string;
  width: number;
  height: number;
  background: string;
  about: string;
  buttons: KjButton[];
  /** `map`: the value map cropped to rect (red = level, alpha 0 = not part of it); `active`: the lit look. */
  seek?: { rect: Rect; map: string; active: string };
  volume?: { rect: Rect; map?: string; frames?: KjFrames; bar?: { url: string; w: number; h: number } };
  eq?: { rect: Rect; bands: number; space: number; frames: KjFrames };
  fonts: { text?: KjFont; time?: KjFont; volume?: KjFont };
  filename?: Rect;
  time?: Rect;
  volumeText?: Rect;
  analyzer?: { rect: Rect; color: [number, number, number] };
}

declare global {
  interface Window {
    KJ: KjConfig;
  }
}

const cfg = window.KJ;
const sk = window.skinamp;
const app = document.createElement('div');
app.id = 'app';
Object.assign(app.style, { width: `${cfg.width}px`, height: `${cfg.height}px` });
document.body.appendChild(app);

let state: PlayerSnapshot | null = null;
const listeners: (() => void)[] = [];
const onState = (fn: () => void) => listeners.push(fn);

function place<T extends HTMLElement>(el: T, r: Rect): T {
  Object.assign(el.style, { left: `${r[0]}px`, top: `${r[1]}px`, width: `${r[2]}px`, height: `${r[3]}px` });
  app.appendChild(el);
  return el;
}
const div = (r: Rect) => place(document.createElement('div'), r);
function canvas(r: Rect): CanvasRenderingContext2D {
  const c = place(document.createElement('canvas'), r);
  c.width = r[2];
  c.height = r[3];
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = false;
  return g;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`could not load ${url}`));
    img.src = url;
  });
}
async function pixels(url: string): Promise<ImageData> {
  const img = await loadImage(url);
  const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
  const g = c.getContext('2d')!;
  g.drawImage(img, 0, 0);
  return g.getImageData(0, 0, c.width, c.height);
}
/** Value-map level (0–255) at a point, or -1 where the map does not apply. */
const levelAt = (map: ImageData, x: number, y: number) => {
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= map.width || y >= map.height) return -1;
  const i = (y * map.width + x) * 4;
  return map.data[i + 3] ? map.data[i] : -1;
};

/** Calls fn with the mouse position inside el while the button is held. */
function track(el: HTMLElement, e: MouseEvent, fn: (x: number, y: number) => void, done?: () => void): void {
  e.preventDefault();
  e.stopPropagation();
  const at = (ev: MouseEvent) => {
    const b = el.getBoundingClientRect();
    fn(ev.clientX - b.left, ev.clientY - b.top);
  };
  at(e);
  const up = () => {
    window.removeEventListener('mousemove', at, true);
    window.removeEventListener('mouseup', up, true);
    done?.();
  };
  window.addEventListener('mousemove', at, true);
  window.addEventListener('mouseup', up, true);
}

// Background: an <img> so the SDK hit-tests by its alpha (magenta = click-through).
const bg = place(document.createElement('img'), [0, 0, cfg.width, cfg.height]);
bg.src = cfg.background;
bg.alt = '';
bg.draggable = false;
bg.dataset.shape = 'alpha';
bg.dataset.drag = '';

// A short message in the filename window for a moment.
let flashText = '';
let flashTimer = 0;
let refreshTitle = () => {};
function flash(msg: string): void {
  flashText = msg;
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flashText = '';
    refreshTitle();
  }, 2500);
  refreshTitle();
}

// ───────────── buttons ─────────────

const seekBy = (sec: number) => state && sk.player.seek(Math.max(0, Math.min(state.duration, state.position + sec)));
const ACTIONS: Record<string, () => void> = {
  play: () => sk.player.play(),
  pause: () => (state?.playState === 'paused' ? sk.player.play() : sk.player.pause()),
  stop: () => sk.player.stop(),
  nextsong: () => sk.player.next(),
  previoussong: () => sk.player.previous(),
  forward: () => seekBy(5),
  rewind: () => seekBy(-5),
  openfile: () => sk.player.openFiles(),
  minimize: () => sk.window.minimize(),
  close: () => sk.window.close(),
  repeat: () => sk.player.setRepeat(!state?.repeat),
  shuffle: () => sk.player.setShuffle(!state?.shuffle),
  equalizeron: () => sk.player.setEqEnabled(true),
  equalizeroff: () => sk.player.setEqEnabled(false),
  equalizerreset: () => {
    for (let i = 0; i < 10; i++) sk.player.setEqGain(i, 0);
  },
  preferences: () => sk.window.menu(),
  about: () => flash(cfg.about.replace(/\s+/g, ' ') || cfg.name),
};
/** Buttons that stay pressed while their mode is on. */
const LIT: Record<string, (s: PlayerSnapshot) => boolean> = {
  repeat: (s) => s.repeat,
  shuffle: (s) => s.shuffle,
  pause: (s) => s.playState === 'paused',
  equalizeron: (s) => s.eq.enabled,
  equalizeroff: (s) => !s.eq.enabled,
};
const NAMES: Record<string, string> = {
  nextsong: 'Next', previoussong: 'Previous', openfile: 'Open', equalizeron: 'Equalizer on', equalizeroff: 'Equalizer off',
  equalizerreset: 'Reset equalizer', dockmode: 'Dock mode', playlist: 'Playlist', equalizer: 'Equalizer', preferences: 'Menu',
};

for (const b of cfg.buttons) {
  const d = div(b.rect);
  d.className = 'btn';
  d.title = b.tip || NAMES[b.id] || b.id.charAt(0).toUpperCase() + b.id.slice(1);
  const show = (on: boolean) => (d.style.backgroundImage = on && b.pressed ? `url("${b.pressed}")` : '');
  const lit = () => !!state && !!LIT[b.id]?.(state);
  let down = false;
  d.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    down = true;
    show(true);
    const up = (ev: MouseEvent) => {
      window.removeEventListener('mouseup', up, true);
      down = false;
      show(lit());
      const r = d.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX >= r.right || ev.clientY < r.top || ev.clientY >= r.bottom) return;
      const fn = ACTIONS[b.id];
      if (fn) fn();
      else flash(`${d.title}: not supported yet`);
    };
    window.addEventListener('mouseup', up, true);
  });
  d.addEventListener('mouseleave', () => down && show(false));
  d.addEventListener('mouseenter', () => down && show(true));
  onState(() => !down && show(lit()));
}

// ───────────── text ─────────────

/** Draws strings with a bitmap font into rect: centred if they fit, otherwise from `offset`. */
type DrawText = ((s: string, offset?: number) => number) & { el: HTMLCanvasElement };
async function textWindow(r: Rect, font: KjFont | undefined): Promise<DrawText> {
  const g = canvas(r);
  return Object.assign(await textDrawer(g, r, font), { el: g.canvas });
}
async function textDrawer(g: CanvasRenderingContext2D, r: Rect, font: KjFont | undefined): Promise<(s: string, offset?: number) => number> {
  g.canvas.dataset.drag = '';
  if (!font) {
    // No font bitmap: a small system font in a neutral colour.
    g.font = `${Math.max(7, r[3] - 2)}px Tahoma, Verdana, sans-serif`;
    g.textBaseline = 'middle';
    g.fillStyle = '#d8d8d8';
    return (s, offset = 0) => {
      g.clearRect(0, 0, r[2], r[3]);
      const w = g.measureText(s).width;
      g.fillText(s, w <= r[2] ? (r[2] - w) / 2 : -offset, r[3] / 2);
      return w;
    };
  }
  const img = await loadImage(font.url);
  const where = new Map<string, [number, number]>();
  font.rows.forEach((row, y) => [...row].forEach((ch, x) => !where.has(ch) && ch !== ' ' && where.set(ch, [x * font.w, y * font.h])));
  const blank = font.rows.findIndex((row) => row.includes(' '));
  if (blank >= 0) where.set(' ', [font.rows[blank].indexOf(' ') * font.w, blank * font.h]);
  const step = font.w + font.spacing;
  const y = Math.max(0, Math.floor((r[3] - font.h) / 2));
  return (s, offset = 0) => {
    g.clearRect(0, 0, r[2], r[3]);
    const text = s.toLowerCase();
    const width = text.length * step - font.spacing;
    let x = width <= r[2] ? Math.floor((r[2] - width) / 2) : -offset;
    for (const ch of text) {
      const src = where.get(ch) ?? where.get(' ');
      if (src && x + font.w > 0 && x < r[2]) g.drawImage(img, src[0], src[1], font.w, font.h, x, y, font.w, font.h);
      x += step;
    }
    return width;
  };
}

const fmt = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

async function setupText(): Promise<void> {
  if (cfg.filename) {
    const draw = await textWindow(cfg.filename, cfg.fonts.text);
    let text = '';
    let offset = 0;
    let width = 0;
    refreshTitle = () => {
      const t = state?.track;
      const title = t ? (t.artist ? `${t.artist} - ${t.title}` : t.title) : cfg.name;
      const next = flashText || (t && state?.duration ? `${title} (${fmt(state.duration)})` : title);
      if (next === text) return;
      text = next;
      offset = 0;
      width = draw(text);
    };
    onState(refreshTitle);
    refreshTitle();
    // Long titles scroll and wrap around.
    setInterval(() => {
      if (width <= cfg.filename![2] || flashText) return;
      const loop = `${text}   ${text}`;
      offset = (offset + 1) % (width + 3 * ((cfg.fonts.text?.w ?? 5) + (cfg.fonts.text?.spacing ?? 0)));
      draw(loop, offset);
    }, 80);
  }
  if (cfg.time) {
    const draw = await textWindow(cfg.time, cfg.fonts.time);
    let remaining = false;
    const g = draw.el;
    g.title = 'Elapsed / remaining';
    g.addEventListener('click', () => {
      remaining = !remaining;
      update();
    });
    let shown = '';
    const update = () => {
      const s = !state || state.playState === 'stopped' ? '00:00' : remaining && state.duration ? fmt(state.duration - state.position) : fmt(state.position);
      if (s !== shown) draw((shown = s));
    };
    onState(update);
    update();
  }
  if (cfg.volumeText) {
    const draw = await textWindow(cfg.volumeText, cfg.fonts.volume);
    let shown = '';
    const update = () => {
      const s = `${Math.round((state?.muted ? 0 : state?.volume ?? 0) * 100)}%`;
      if (s !== shown) draw((shown = s));
    };
    onState(update);
    update();
  }
}

// ───────────── seek bar ─────────────

async function setupSeek(): Promise<void> {
  const s = cfg.seek!;
  const [map, active] = await Promise.all([pixels(s.map), pixels(s.active)]);
  const g = canvas(s.rect);
  const out = new ImageData(s.rect[2], s.rect[3]);
  let shown = -1;
  // Light every map pixel whose level is below `level` (0–255).
  const paint = (level: number) => {
    level = Math.round(Math.max(0, Math.min(255, level)));
    if (level === shown) return;
    shown = level;
    const m = map.data;
    const o = out.data;
    for (let i = 0; i < o.length; i += 4) {
      if (m[i + 3] && m[i] < level) {
        o[i] = active.data[i];
        o[i + 1] = active.data[i + 1];
        o[i + 2] = active.data[i + 2];
        o[i + 3] = active.data[i + 3];
      } else o[i + 3] = 0;
    }
    g.putImageData(out, 0, 0);
  };
  let dragging: number | null = null;
  g.canvas.title = 'Seek';
  g.canvas.dataset.drag = '';
  g.canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || levelAt(map, e.offsetX, e.offsetY) < 0) return;
    track(
      g.canvas,
      e,
      (x, y) => {
        const l = levelAt(map, x, y);
        if (l >= 0) paint((dragging = l + 1));
      },
      () => {
        if (dragging !== null && state?.duration) sk.player.seek(((dragging - 1) / 255) * state.duration);
        dragging = null;
      },
    );
  });
  onState(() => {
    if (dragging === null) paint(state?.duration ? (state.position / state.duration) * 255 : 0);
  });
}

// ───────────── volume ─────────────

async function setupVolume(): Promise<void> {
  const v = cfg.volume!;
  let paint: (vol: number) => void = () => {};
  if (v.frames) {
    const f = v.frames;
    const knob = div([v.rect[0], v.rect[1], f.w, f.h]);
    knob.className = 'frames';
    knob.style.backgroundImage = `url("${f.url}")`;
    paint = (vol) => (knob.style.backgroundPosition = `${-Math.floor(vol * (f.count - 1) + 1e-6) * f.w}px 0`);
  } else if (v.bar) {
    const bar = v.bar;
    const slider = div([v.rect[0], v.rect[1], bar.w, bar.h]);
    slider.className = 'frames';
    slider.style.backgroundImage = `url("${bar.url}")`;
    paint = (vol) => (slider.style.left = `${v.rect[0] + Math.round(vol * v.rect[2])}px`);
  }
  const map = v.map ? await pixels(v.map) : null;
  const hit = div(v.rect);
  hit.className = 'hit';
  hit.title = 'Volume';
  hit.dataset.drag = '';
  hit.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (map && levelAt(map, e.offsetX, e.offsetY) < 0) return;
    track(hit, e, (x, y) => {
      const l = map ? levelAt(map, x, y) : (Math.max(0, Math.min(v.rect[2], x)) / v.rect[2]) * 255;
      if (l < 0) return;
      paint(l / 255);
      sk.player.setVolume(l / 255);
    });
  });
  hit.addEventListener('wheel', (e) => {
    e.preventDefault();
    sk.player.setVolume(Math.max(0, Math.min(1, (state?.volume ?? 0) - Math.sign(e.deltaY) * 0.05)));
  });
  onState(() => paint(state?.muted ? 0 : state?.volume ?? 0));
}

// ───────────── equalizer ─────────────

function setupEq(): void {
  const q = cfg.eq!;
  const f = q.frames;
  const MAX = 14;
  // The skin may have more or fewer bands than the player's 10: map them proportionally.
  const ours = (band: number) => Math.min(9, Math.floor((band * 10) / q.bands));
  const bars: HTMLDivElement[] = [];
  for (let b = 0; b < q.bands; b++) {
    const d = div([q.rect[0] + b * q.space, q.rect[1], f.w, Math.min(f.h, q.rect[3])]);
    d.className = 'frames';
    d.style.backgroundImage = `url("${f.url}")`;
    bars.push(d);
  }
  const hit = div(q.rect);
  hit.className = 'hit';
  hit.title = 'Equalizer';
  hit.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const band = Math.min(q.bands - 1, Math.max(0, Math.floor(e.offsetX / q.space)));
    track(hit, e, (_x, y) => {
      const db = Math.round((1 - (2 * Math.max(0, Math.min(q.rect[3], y))) / q.rect[3]) * MAX * 2) / 2;
      sk.player.setEqGain(ours(band), db);
    });
  });
  onState(() => {
    const gains = state?.eq.gains ?? [];
    bars.forEach((d, b) => {
      const db = Math.max(-MAX, Math.min(MAX, gains[ours(b)] ?? 0));
      const frame = Math.round(((db + MAX) / (2 * MAX)) * (f.count - 1));
      d.style.backgroundPosition = `${-frame * f.w}px 0`;
    });
  });
}

// ───────────── analyzer ─────────────

function setupAnalyzer(): void {
  const { rect: r, color } = cfg.analyzer!;
  const g = canvas(r);
  g.canvas.dataset.drag = '';
  const grad = g.createLinearGradient(0, 0, 0, r[3]);
  const shade = (k: number) => `rgb(${color.map((c) => Math.round(Math.max(0, Math.min(255, c * k)))).join(',')})`;
  grad.addColorStop(0, shade(1.4));
  grad.addColorStop(1, shade(0.6));
  const bars = Math.max(1, Math.floor(r[2] / 2));
  const peaks = new Array<number>(bars).fill(0);
  sk.spectrum(bars, (data) => {
    g.clearRect(0, 0, r[2], r[3]);
    if (state?.playState !== 'playing') return peaks.fill(0);
    g.fillStyle = grad;
    for (let i = 0; i < bars; i++) {
      peaks[i] = Math.max(data[i], peaks[i] - 0.05);
      const h = Math.round(peaks[i] * r[3]);
      g.fillRect(i * 2, r[3] - h, 1, h);
    }
  });
}

// ───────────── start ─────────────

sk.window.setSize(cfg.width, cfg.height);
if (cfg.analyzer) setupAnalyzer();
if (cfg.eq) setupEq();
const parts: Promise<void>[] = [setupText()];
if (cfg.seek) parts.push(setupSeek());
if (cfg.volume) parts.push(setupVolume());
void Promise.allSettled(parts).then((r) => r.forEach((x) => x.status === 'rejected' && console.error('[kjofol]', x.reason)));
sk.on('state', (s) => {
  state = s;
  listeners.forEach((fn) => fn());
});
