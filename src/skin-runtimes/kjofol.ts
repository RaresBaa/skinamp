// Runtime for imported K-Jöfol skins (.kjofol / .zip).
//
// The importer (src/renderer/skins/import/kjofol.ts) reads the skin's .rc files, turns the
// bitmaps into PNGs (magenta = transparent), crops what each control needs and writes
// window.KJ (KjConfig). This file, bundled, draws it and talks to the player only through
// the skinamp SDK, like any hand-written native skin. Behaviour follows K-Jöfol as
// re-implemented by Noatun's K-Jöfol loader:
//   - seek bar, volume and pitch knobs use a grey "value map": each grey pixel's level
//     (0–255) is the value that pixel stands for; the seek bar lights every pixel below the
//     position
//   - knobs are strips of frames; text uses fixed-layout bitmap fonts, centred when short
//     and scrolling when long
//   - the dock-mode and window-shade layouts replace the main one (DockModeButton /
//     UnDockModeButton; double-clicking the background toggles window shade). Noatun's dock
//     mode follows other applications' windows; here it is just the compact layout (on
//     purpose: that needs a native module per OS and is impossible on Wayland).
//   - the playlist window (PlaylistButton) opens below the main window
//   - clicking the analyzer cycles spectrum → oscilloscope → off
//   - pitch is playback speed, 0.8–1.2 (Noatun's range); clicking the pitch text resets it
import type { PlayerSnapshot } from '../shared/skinProtocolTypes';
import type {} from '../skin-sdk/sdk';

/** x, y, width, height in background pixels. */
export type Rect = [number, number, number, number];
export type RGB = [number, number, number];

export interface KjButton {
  /** .rc name without "button", e.g. "play", "nextsong", "equalizeron" (playlist: "close", "up"…). */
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

export interface KjFonts {
  text?: KjFont;
  time?: KjFont;
  volume?: KjFont;
  pitch?: KjFont;
}

/** A knob (frames + value map) or, for volume, a slider image along a bar. */
export interface KjKnob {
  rect: Rect;
  map?: string;
  frames?: KjFrames;
  bar?: { url: string; w: number; h: number };
}

/** One layout: the main window, the dock mode or the window shade. */
export interface KjMode {
  width: number;
  height: number;
  background: string;
  buttons: KjButton[];
  /** `map`: the value map cropped to rect (red = level, alpha 0 = not part of it); `active`: the lit look. */
  seek?: { rect: Rect; map: string; active: string };
  volume?: KjKnob;
  pitch?: KjKnob;
  eq?: { rect: Rect; bands: number; space: number; frames: KjFrames };
  fonts: KjFonts;
  filename?: Rect;
  time?: Rect;
  volumeText?: Rect;
  pitchText?: Rect;
  kbps?: Rect;
  khz?: Rect;
  analyzer?: { rect: Rect; color: RGB };
}

export interface KjPlaylist {
  width: number;
  height: number;
  background: string;
  /** Where the rows go, drawn in a system font. */
  list: Rect;
  font: string;
  fontSize: number;
  rowGap: number;
  color: RGB;
  current: RGB;
  selection: RGB;
  selectedCount?: Rect;
  totalCount?: Rect;
  buttons: KjButton[];
}

export interface KjConfig extends KjMode {
  name: string;
  about: string;
  dock?: KjMode;
  shade?: KjMode;
  playlist?: KjPlaylist;
}

declare global {
  interface Window {
    KJ: KjConfig;
  }
}

const cfg = window.KJ;
const sk = window.skinamp;
// Packages from importer v2 have no fonts.pitch etc.; the main config is always a mode.
const app = document.createElement('div');
app.id = 'app';
document.body.appendChild(app);
const plRoot = document.createElement('div');
plRoot.id = 'playlist';
document.body.appendChild(plRoot);

let state: PlayerSnapshot | null = null;
/** Listeners and clean-ups of the layout on screen; both are reset when the mode changes. */
let listeners: (() => void)[] = [];
let cleanups: (() => void)[] = [];
const onState = (fn: () => void) => listeners.push(fn);
/** Listeners of the playlist window (it outlives mode changes). */
const plListeners: (() => void)[] = [];
let modeName: 'main' | 'dock' | 'shade' = 'main';
/** Bumped by every mode change: async set-ups of an older layout stop at their next await. */
let generation = 0;
const stale = (gen: number) => gen !== generation;
let mode: KjMode = cfg;
let plOpen = false;

function place<T extends HTMLElement>(el: T, r: Rect, parent: HTMLElement = app): T {
  Object.assign(el.style, { left: `${r[0]}px`, top: `${r[1]}px`, width: `${r[2]}px`, height: `${r[3]}px` });
  parent.appendChild(el);
  return el;
}
const div = (r: Rect, parent: HTMLElement = app) => place(document.createElement('div'), r, parent);
function canvas(r: Rect, parent: HTMLElement = app): CanvasRenderingContext2D {
  const c = place(document.createElement('canvas'), r, parent);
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

/** Background image: an <img> so the SDK hit-tests by its alpha (magenta = click-through). */
function background(url: string, w: number, h: number, parent: HTMLElement): HTMLImageElement {
  const bg = place(document.createElement('img'), [0, 0, w, h], parent);
  bg.src = url;
  bg.alt = '';
  bg.draggable = false;
  bg.dataset.shape = 'alpha';
  bg.dataset.drag = '';
  return bg;
}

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
  // Noatun skips 10 s.
  forward: () => seekBy(10),
  rewind: () => seekBy(-10),
  openfile: () => sk.player.openFiles(),
  minimize: () => sk.window.minimize(),
  close: () => sk.window.close(),
  repeat: () => sk.player.setRepeat(!state?.repeat),
  shuffle: () => sk.player.setShuffle(!state?.shuffle),
  equalizer: () => sk.player.setEqEnabled(!state?.eq.enabled),
  equalizeron: () => sk.player.setEqEnabled(true),
  equalizeroff: () => sk.player.setEqEnabled(false),
  equalizerreset: () => {
    for (let i = 0; i < 10; i++) sk.player.setEqGain(i, 0);
  },
  preferences: () => sk.window.menu(),
  about: () => flash(cfg.about.replace(/\s+/g, ' ') || cfg.name),
  dockmode: () => (cfg.dock ? setMode('dock') : flash('This skin has no dock mode')),
  undockmode: () => setMode('main'),
  playlist: () => (cfg.playlist ? setPlaylist(!plOpen) : flash('This skin has no playlist window')),
};
/** Buttons that stay pressed while their mode is on. */
const LIT: Record<string, (s: PlayerSnapshot) => boolean> = {
  repeat: (s) => s.repeat,
  shuffle: (s) => s.shuffle,
  pause: (s) => s.playState === 'paused',
  equalizer: (s) => s.eq.enabled,
  equalizeron: (s) => s.eq.enabled,
  equalizeroff: (s) => !s.eq.enabled,
  playlist: () => plOpen,
};
const NAMES: Record<string, string> = {
  nextsong: 'Next', previoussong: 'Previous', openfile: 'Open', equalizeron: 'Equalizer on', equalizeroff: 'Equalizer off',
  equalizerreset: 'Reset equalizer', dockmode: 'Dock mode', undockmode: 'Back to the full window', playlist: 'Playlist',
  equalizer: 'Equalizer', preferences: 'Menu',
};

function makeButton(
  b: KjButton,
  parent: HTMLElement,
  run: (() => void) | undefined,
  title: string,
  lit: () => boolean,
  watch: (fn: () => void) => void,
): void {
  const d = div(b.rect, parent);
  d.className = 'btn';
  d.title = title;
  const show = (on: boolean) => (d.style.backgroundImage = on && b.pressed ? `url("${b.pressed}")` : '');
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
      if (run) run();
      else flash(`${d.title}: not supported yet`);
    };
    window.addEventListener('mouseup', up, true);
  });
  d.addEventListener('mouseleave', () => down && show(false));
  d.addEventListener('mouseenter', () => down && show(true));
  watch(() => !down && show(lit()));
}

function setupButtons(m: KjMode): void {
  for (const b of m.buttons) {
    const title = b.tip || NAMES[b.id] || b.id.charAt(0).toUpperCase() + b.id.slice(1);
    makeButton(b, app, ACTIONS[b.id], title, () => !!state && !!LIT[b.id]?.(state), onState);
  }
}

// ───────────── text ─────────────

/** Draws strings with a bitmap font into rect: centred if they fit, otherwise from `offset`. */
type DrawText = ((s: string, offset?: number) => number) & { el: HTMLCanvasElement };
async function textWindow(r: Rect, font: KjFont | undefined): Promise<DrawText> {
  const c = document.createElement('canvas');
  c.width = r[2];
  c.height = r[3];
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = false;
  const draw = await textDrawer(g, r, font);
  place(c, r);
  return Object.assign(draw, { el: c });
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

/** A text window showing `value()` whenever the state changes. */
async function liveText(gen: number, r: Rect, font: KjFont | undefined, value: () => string): Promise<DrawText | null> {
  const draw = await textWindow(r, font);
  if (stale(gen)) {
    draw.el.remove();
    return null;
  }
  let shown: string | null = null;
  const update = () => {
    const s = value();
    if (s !== shown) draw((shown = s));
  };
  onState(update);
  update();
  return draw;
}

async function setupText(m: KjMode, gen: number): Promise<void> {
  if (m.filename) {
    const r = m.filename;
    const draw = await textWindow(r, m.fonts.text);
    if (stale(gen)) return draw.el.remove();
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
    const timer = setInterval(() => {
      if (width <= r[2] || flashText) return;
      const loop = `${text}   ${text}`;
      offset = (offset + 1) % (width + 3 * ((m.fonts.text?.w ?? 5) + (m.fonts.text?.spacing ?? 0)));
      draw(loop, offset);
    }, 80);
    cleanups.push(() => clearInterval(timer));
  }
  if (m.time) {
    let remaining = false;
    const draw = await liveText(gen, m.time, m.fonts.time, () =>
      !state || state.playState === 'stopped' ? '00:00' : remaining && state.duration ? fmt(state.duration - state.position) : fmt(state.position),
    );
    if (!draw) return;
    draw.el.title = 'Elapsed / remaining';
    draw.el.addEventListener('click', () => {
      remaining = !remaining;
      listeners.forEach((fn) => fn());
    });
  }
  if (m.volumeText) await liveText(gen, m.volumeText, m.fonts.volume, () => `${Math.round((state?.muted ? 0 : state?.volume ?? 0) * 100)}%`);
  if (m.pitchText) {
    const draw = await liveText(gen, m.pitchText, m.fonts.pitch, () => String(Math.round((state?.rate ?? 1) * 100)));
    if (draw) {
      draw.el.title = 'Pitch (click: 100%)';
      draw.el.addEventListener('click', () => setRate(1));
    }
  }
  // Bitrate in kbps and sample rate in kHz ("44" for 44100), in the text font, as Noatun shows them.
  const playing = () => !!state?.track && state.playState !== 'stopped';
  if (m.kbps) {
    const d = await liveText(gen, m.kbps, m.fonts.text, () => (playing() && state?.track?.bitrate ? String(state.track.bitrate) : ''));
    if (d) d.el.title = 'Bitrate (kbps)';
  }
  if (m.khz) {
    const d = await liveText(gen, m.khz, m.fonts.text, () => (playing() && state?.track?.sampleRate ? String(state.track.sampleRate).slice(0, 2) : ''));
    if (d) d.el.title = 'Sample rate (kHz)';
  }
}

// ───────────── seek bar ─────────────

async function setupSeek(m: KjMode, gen: number): Promise<void> {
  const s = m.seek!;
  const [map, active] = await Promise.all([pixels(s.map), pixels(s.active)]);
  if (stale(gen)) return;
  const g = canvas(s.rect);
  const out = new ImageData(s.rect[2], s.rect[3]);
  let shown = -1;
  // Light every map pixel whose level is below `level` (0–255).
  const paint = (level: number) => {
    level = Math.round(Math.max(0, Math.min(255, level)));
    if (level === shown) return;
    shown = level;
    const md = map.data;
    const o = out.data;
    for (let i = 0; i < o.length; i += 4) {
      if (md[i + 3] && md[i] < level) {
        o[i] = active.data[i];
        o[i + 1] = active.data[i + 1];
        o[i + 2] = active.data[i + 2];
        o[i + 3] = active.data[i + 3];
      } else o[i + 3] = 0;
    }
    g.putImageData(out, 0, 0);
  };
  let dragging: number | null = null;
  // The seek region is a big rectangle (K-Jöfol's default skin: 209 × 105 px, over the analyzer
  // and the text windows), but only its map pixels seek. The canvas ignores the mouse; presses
  // on the bare background that land on a map pixel seek, everything else reaches its control.
  g.canvas.style.pointerEvents = 'none';
  const local = (e: MouseEvent) => {
    const b = g.canvas.getBoundingClientRect();
    return [e.clientX - b.left, e.clientY - b.top] as const;
  };
  const onDown = (e: MouseEvent) => {
    const onBackground = e.target instanceof HTMLImageElement && e.target.parentElement === app;
    if (e.button !== 0 || !onBackground || levelAt(map, ...local(e)) < 0) return;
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
  };
  app.addEventListener('mousedown', onDown);
  cleanups.push(() => app.removeEventListener('mousedown', onDown));
  onState(() => {
    if (dragging === null) paint(state?.duration ? (state.position / state.duration) * 255 : 0);
  });
}

// ───────────── volume and pitch knobs ─────────────

const PITCH_MIN = 0.8;
const PITCH_MAX = 1.2;
const setRate = (r: number) => (typeof sk.player.setRate === 'function' ? sk.player.setRate(r) : flash('Pitch: not supported'));

/** A knob or bar: `value` / `set` work in 0…1. */
async function setupKnob(gen: number, v: KjKnob, title: string, value: () => number, set: (x: number) => void, wheelStep: number): Promise<void> {
  const map = v.map ? await pixels(v.map) : null;
  if (stale(gen)) return;
  let paint: (x: number) => void = () => {};
  if (v.frames) {
    const f = v.frames;
    const knob = div([v.rect[0], v.rect[1], f.w, f.h]);
    knob.className = 'frames';
    knob.style.backgroundImage = `url("${f.url}")`;
    paint = (x) => (knob.style.backgroundPosition = `${-Math.floor(Math.max(0, Math.min(1, x)) * (f.count - 1) + 1e-6) * f.w}px 0`);
  } else if (v.bar) {
    const bar = v.bar;
    const slider = div([v.rect[0], v.rect[1], bar.w, bar.h]);
    slider.className = 'frames';
    slider.style.backgroundImage = `url("${bar.url}")`;
    paint = (x) => (slider.style.left = `${v.rect[0] + Math.round(x * v.rect[2])}px`);
  }
  const hit = div(v.rect);
  hit.className = 'hit';
  hit.title = title;
  hit.dataset.drag = '';
  hit.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (map && levelAt(map, e.offsetX, e.offsetY) < 0) return;
    track(hit, e, (x, y) => {
      const l = map ? levelAt(map, x, y) : (Math.max(0, Math.min(v.rect[2], x)) / v.rect[2]) * 255;
      if (l < 0) return;
      paint(l / 255);
      set(l / 255);
    });
  });
  hit.addEventListener('wheel', (e) => {
    e.preventDefault();
    set(Math.max(0, Math.min(1, value() - Math.sign(e.deltaY) * wheelStep)));
  });
  onState(() => paint(value()));
}

// ───────────── equalizer ─────────────

function setupEq(m: KjMode): void {
  const q = m.eq!;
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

// ───────────── analyzer / oscilloscope ─────────────

type VisMode = 'spectrum' | 'scope' | 'off';
let visMode: VisMode = 'spectrum';

function setupAnalyzer(m: KjMode): void {
  const { rect: r, color } = m.analyzer!;
  const g = canvas(r);
  g.canvas.title = 'Click: spectrum / oscilloscope / off';
  const grad = g.createLinearGradient(0, 0, 0, r[3]);
  const shade = (k: number) => `rgb(${color.map((c) => Math.round(Math.max(0, Math.min(255, c * k)))).join(',')})`;
  grad.addColorStop(0, shade(1.4));
  grad.addColorStop(1, shade(0.6));
  const bars = Math.max(1, Math.floor(r[2] / 2));
  const peaks = new Array<number>(bars).fill(0);
  let off: (() => void) | null = null;
  const start = () => {
    off?.();
    off = null;
    g.clearRect(0, 0, r[2], r[3]);
    peaks.fill(0);
    if (visMode === 'spectrum') {
      off = sk.spectrum(bars, (data) => {
        g.clearRect(0, 0, r[2], r[3]);
        if (state?.playState !== 'playing') return peaks.fill(0);
        g.fillStyle = grad;
        for (let i = 0; i < bars; i++) {
          peaks[i] = Math.max(data[i], peaks[i] - 0.05);
          const h = Math.round(peaks[i] * r[3]);
          g.fillRect(i * 2, r[3] - h, 1, h);
        }
      });
    } else if (visMode === 'scope' && typeof sk.waveform === 'function') {
      // One-pixel trace in the analyzer colour, joined vertically like K-Jöfol's scope.
      off = sk.waveform(r[2], (data) => {
        g.clearRect(0, 0, r[2], r[3]);
        if (state?.playState !== 'playing') return;
        g.fillStyle = shade(1.2);
        const mid = (r[3] - 1) / 2;
        let prev = -1;
        for (let x = 0; x < r[2]; x++) {
          const y = Math.max(0, Math.min(r[3] - 1, Math.round(mid - (data[x] ?? 0) * mid)));
          const a = prev < 0 ? y : Math.min(prev, y);
          const b = prev < 0 ? y : Math.max(prev, y);
          g.fillRect(x, a, 1, b - a + 1);
          prev = y;
        }
      });
    }
  };
  g.canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    visMode = visMode === 'spectrum' ? 'scope' : visMode === 'scope' ? 'off' : 'spectrum';
    start();
    flash(visMode === 'spectrum' ? 'Spectrum analyzer' : visMode === 'scope' ? 'Oscilloscope' : 'Visualization off');
  });
  start();
  cleanups.push(() => off?.());
}

// ───────────── playlist window ─────────────

function setupPlaylist(p: KjPlaylist): void {
  Object.assign(plRoot.style, { width: `${p.width}px`, height: `${p.height}px` });
  background(p.background, p.width, p.height, plRoot);
  const css = (c: RGB) => `rgb(${c.join(',')})`;
  const g = canvas(p.list, plRoot);
  g.canvas.className = 'hit';
  const rowH = p.fontSize + p.rowGap;
  const rows = Math.max(1, Math.floor(p.list[3] / rowH));
  let scroll = 0;
  let selected = -1;
  const count = () => state?.playlist.length ?? 0;
  const clampScroll = () => (scroll = Math.max(0, Math.min(Math.max(0, count() - rows), scroll)));
  const paint = () => {
    const [, , w, h] = p.list;
    g.clearRect(0, 0, w, h);
    clampScroll();
    g.font = `${p.fontSize}px "${p.font}", Arial, sans-serif`;
    g.textBaseline = 'top';
    const items = state?.playlist ?? [];
    for (let r = 0; r < rows; r++) {
      const i = scroll + r;
      const it = items[i];
      if (!it) break;
      const y = r * rowH + Math.floor(p.rowGap / 2);
      if (i === selected) {
        g.fillStyle = css(p.selection);
        g.fillRect(0, y - Math.floor(p.rowGap / 2), w, rowH);
      }
      g.fillStyle = css(i === state?.index ? p.current : p.color);
      let label = `${i + 1}. ${it.artist ? `${it.artist} - ` : ''}${it.title}`;
      if (g.measureText(label).width > w - 2) {
        while (label.length > 1 && g.measureText(`${label}…`).width > w - 2) label = label.slice(0, -1);
        label += '…';
      }
      g.fillText(label, 1, y);
    }
  };
  plListeners.push(paint);
  g.canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const i = scroll + Math.floor(e.offsetY / rowH);
    selected = i < count() ? i : -1;
    paint();
  });
  g.canvas.addEventListener('dblclick', (e) => {
    const i = scroll + Math.floor(e.offsetY / rowH);
    if (i < count()) sk.player.playIndex(i);
  });
  g.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    scroll += Math.sign(e.deltaY) * 3;
    paint();
  });

  // Selected / total counts, in the main window's time font.
  for (const [r, value] of [[p.selectedCount, () => (selected >= 0 ? String(selected + 1) : '0')], [p.totalCount, () => String(count())]] as const) {
    if (!r) continue;
    const c = canvas(r, plRoot);
    void textDrawer(c, r, cfg.fonts.time).then((draw) => {
      let shown = '';
      const update = () => {
        const s = value();
        if (s !== shown) draw((shown = s));
      };
      plListeners.push(update);
      update();
    });
  }

  const all = () => Array.from({ length: count() }, (_, i) => i);
  const sortBy = (dir: 1 | -1) => {
    const items = state?.playlist ?? [];
    const key = (i: number) => `${items[i].artist} ${items[i].title}`;
    sk.playlist.reorder(all().sort((a, b) => dir * key(a).localeCompare(key(b), undefined, { numeric: true, sensitivity: 'base' }) || a - b));
  };
  const moveSelection = (d: -1 | 1) => {
    if (selected < 0) return;
    const to = selected + d;
    if (to < 0 || to >= count()) return;
    const order = all();
    [order[selected], order[to]] = [order[to], order[selected]];
    sk.playlist.reorder(order);
    selected = to;
  };
  const PL: Record<string, () => void> = {
    close: () => setPlaylist(false),
    link: () => setPlaylist(false),
    minimize: () => sk.window.minimize(),
    up: () => {
      scroll -= rows;
      paint();
    },
    down: () => {
      scroll += rows;
      paint();
    },
    shuffle: () => {
      const order = all();
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      sk.playlist.reorder(order);
    },
    sort: () => sortBy(1),
    sortinverse: () => sortBy(-1),
    add: () => sk.player.openFiles(),
    open: () => sk.player.openFiles(),
    del: () => {
      if (selected >= 0) sk.playlist.remove([selected]);
      selected = -1;
    },
    reset: () => sk.playlist.clear(),
    loadplaylist: () => (typeof sk.playlist.load === 'function' ? sk.playlist.load() : flash('Load playlist: not supported')),
    saveplaylist: () => (typeof sk.playlist.save === 'function' ? sk.playlist.save() : flash('Save playlist: not supported')),
    selectionup: () => moveSelection(-1),
    selectiondown: () => moveSelection(1),
    about: ACTIONS.about,
    play: () => (selected >= 0 ? sk.player.playIndex(selected) : sk.player.play()),
    previous: () => sk.player.previous(),
    next: () => sk.player.next(),
    pause: ACTIONS.pause,
    stop: () => sk.player.stop(),
  };
  const TITLES: Record<string, string> = {
    link: 'Close the playlist', up: 'Page up', down: 'Page down', sortinverse: 'Sort, reversed', del: 'Remove the selected track',
    reset: 'Clear the playlist', loadplaylist: 'Load a playlist', saveplaylist: 'Save the playlist', selectionup: 'Move the selection up',
    selectiondown: 'Move the selection down',
  };
  for (const b of p.buttons) {
    const title = TITLES[b.id] ?? b.id.charAt(0).toUpperCase() + b.id.slice(1);
    makeButton(b, plRoot, PL[b.id], title, () => b.id === 'pause' && state?.playState === 'paused', (fn) => plListeners.push(fn));
  }
}

function setPlaylist(open: boolean): void {
  plOpen = open && !!cfg.playlist && modeName === 'main';
  layout();
  listeners.forEach((fn) => fn());
}

// ───────────── modes ─────────────

/** Sizes the host window to the layout on screen (and the playlist below it, when open). */
function layout(): void {
  const p = cfg.playlist;
  const showPl = plOpen && !!p;
  plRoot.style.display = showPl ? '' : 'none';
  plRoot.style.top = `${mode.height}px`;
  Object.assign(app.style, { width: `${mode.width}px`, height: `${mode.height}px` });
  const w = showPl ? Math.max(mode.width, p.width) : mode.width;
  const h = mode.height + (showPl ? p.height : 0);
  sk.window.setSize(w, h);
  if (showPl) plListeners.forEach((fn) => fn());
}

function build(m: KjMode): void {
  background(m.background, m.width, m.height, app).addEventListener('dblclick', () => {
    // Double-click: window shade on and off (K-Jöfol's .wsh layout).
    if (modeName === 'main' && cfg.shade) setMode('shade');
    else if (modeName === 'shade') setMode('main');
  });
  setupButtons(m);
  if (m.analyzer) setupAnalyzer(m);
  if (m.eq) setupEq(m);
  const gen = generation;
  const parts: Promise<void>[] = [setupText(m, gen)];
  if (m.seek) parts.push(setupSeek(m, gen));
  if (m.volume) parts.push(setupKnob(gen, m.volume, 'Volume', () => (state?.muted ? 0 : state?.volume ?? 0), (v) => sk.player.setVolume(v), 0.05));
  if (m.pitch) {
    const toKnob = (rate: number) => (rate - PITCH_MIN) / (PITCH_MAX - PITCH_MIN);
    parts.push(setupKnob(gen, m.pitch, 'Pitch', () => toKnob(state?.rate ?? 1), (v) => setRate(PITCH_MIN + v * (PITCH_MAX - PITCH_MIN)), 0.025));
  }
  void Promise.allSettled(parts).then((r) => r.forEach((x) => x.status === 'rejected' && console.error('[kjofol]', x.reason)));
}

function setMode(next: 'main' | 'dock' | 'shade'): void {
  const m = next === 'main' ? cfg : cfg[next];
  if (!m) return;
  generation++;
  cleanups.forEach((fn) => fn());
  cleanups = [];
  listeners = [];
  refreshTitle = () => {};
  app.replaceChildren();
  modeName = next;
  mode = m;
  if (next !== 'main') plOpen = false;
  build(m);
  layout();
  if (state) listeners.forEach((fn) => fn());
}

// ───────────── start ─────────────

cfg.fonts ??= {};
if (cfg.playlist) setupPlaylist(cfg.playlist);
setMode('main');
sk.on('state', (s) => {
  state = s;
  listeners.forEach((fn) => fn());
  if (plOpen) plListeners.forEach((fn) => fn());
});
