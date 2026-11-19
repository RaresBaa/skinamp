// Runtime for imported K-Jöfol skins (.kjofol / .zip).
//
// The importer (src/renderer/skins/import/kjofol.ts) reads the skin's .rc file, turns
// the bitmaps into PNGs (magenta = transparent), crops every control's pressed image and
// writes window.KJ (KjConfig). This file, bundled, draws it and talks to the player only
// through the skinamp SDK, like any hand-written native skin.
import type { PlayerSnapshot } from '../shared/skinProtocolTypes';
import type {} from '../skin-sdk/sdk';

/** x, y, width, height in background pixels. */
export type Rect = [number, number, number, number];

export interface KjButton {
  /** Player action: play, pause, stop, next, previous, open, minimize, close, repeat, shuffle, mute, about… */
  action: string;
  rect: Rect;
  /** Cropped pressed image (same size as rect), if the skin has one. */
  pressed?: string;
  tip?: string;
}

export interface KjConfig {
  name: string;
  width: number;
  height: number;
  background: string;
  about: string;
  buttons: KjButton[];
  /** Seek bar: dragging inside rect seeks; `image` (cropped to rect) is revealed up to the position. */
  seek?: { rect: Rect; image?: string };
  volume?: {
    rect: Rect;
    /** A bar like the seek bar… */
    image?: string;
    /** …or a strip of `count` frames, each `w`×`h`, drawn at x, y. */
    frames?: { url: string; w: number; h: number; count: number; x: number; y: number };
  };
  filename?: { rect: Rect; color: string };
  time?: { rect: Rect; color: string; font?: { url: string; w: number; h: number; spacing: number; chars: string } };
  analyzer?: { rect: Rect; color: string };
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

function box(r: Rect, tag: 'div' | 'img' | 'canvas' = 'div'): HTMLElement {
  const d = document.createElement(tag);
  Object.assign(d.style, { left: `${r[0]}px`, top: `${r[1]}px`, width: `${r[2]}px`, height: `${r[3]}px` });
  app.appendChild(d);
  return d;
}

// Background: an <img> so the SDK hit-tests by its alpha (transparent = click-through).
const bg = box([0, 0, cfg.width, cfg.height], 'img') as HTMLImageElement;
bg.src = cfg.background;
bg.alt = '';
bg.draggable = false;
bg.dataset.shape = 'alpha';
bg.dataset.drag = '';

// A short message in the filename window (or the tooltip area when there is none).
let flashText = '';
let flashTimer = 0;
function flash(msg: string): void {
  flashText = msg;
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flashText = '';
    renderTitle();
  }, 2000);
  renderTitle();
}

// ───────────── buttons ─────────────

const ACTIONS: Record<string, () => void> = {
  play: () => sk.player.play(),
  pause: () => (state?.playState === 'paused' ? sk.player.play() : sk.player.pause()),
  stop: () => sk.player.stop(),
  next: () => sk.player.next(),
  previous: () => sk.player.previous(),
  open: () => sk.player.openFiles(),
  minimize: () => sk.window.minimize(),
  close: () => sk.window.close(),
  repeat: () => sk.player.setRepeat(!state?.repeat),
  shuffle: () => sk.player.setShuffle(!state?.shuffle),
  mute: () => sk.player.setMuted(!state?.muted),
  volumeup: () => sk.player.setVolume(Math.min(1, (state?.volume ?? 0) + 0.05)),
  volumedown: () => sk.player.setVolume(Math.max(0, (state?.volume ?? 0) - 0.05)),
  about: () => flash(cfg.about || cfg.name),
  menu: () => sk.window.menu(),
};
/** Buttons that stay pressed while their mode is on. */
const LIT: Record<string, (s: PlayerSnapshot) => boolean> = {
  repeat: (s) => s.repeat,
  shuffle: (s) => s.shuffle,
  mute: (s) => s.muted,
  pause: (s) => s.playState === 'paused',
};

for (const b of cfg.buttons) {
  const d = box(b.rect);
  d.className = 'btn';
  d.title = b.tip || b.action;
  const show = (on: boolean) => (d.style.backgroundImage = on && b.pressed ? `url("${b.pressed}")` : '');
  let down = false;
  const lit = () => !!state && !!LIT[b.action]?.(state);
  d.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    down = true;
    show(true);
    const up = (ev: MouseEvent) => {
      window.removeEventListener('mouseup', up, true);
      down = false;
      const r = d.getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX < r.right && ev.clientY >= r.top && ev.clientY < r.bottom;
      show(lit());
      if (!inside) return;
      const fn = ACTIONS[b.action];
      if (fn) fn();
      else flash(`${b.action}: not supported`);
    };
    window.addEventListener('mouseup', up, true);
  });
  d.addEventListener('mouseleave', () => down && show(false));
  d.addEventListener('mouseenter', () => down && show(true));
  onState(() => !down && show(lit()));
}

// ───────────── sliders ─────────────

/** Calls fn(0…1) while the mouse is held, along the rect's longer side. */
function slider(el: HTMLElement, r: Rect, fn: (v: number) => void, done?: (v: number) => void): void {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const vertical = r[3] > r[2];
    const at = (ev: MouseEvent) => {
      const b = el.getBoundingClientRect();
      const v = vertical ? 1 - (ev.clientY - b.top) / b.height : (ev.clientX - b.left) / b.width;
      return Math.max(0, Math.min(1, v));
    };
    let last = at(e);
    fn(last);
    const move = (ev: MouseEvent) => fn((last = at(ev)));
    const up = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      done?.(last);
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
  });
}

/** Shows `image` (cropped to r) from the start of the bar up to v. */
function revealBar(r: Rect, image: string | undefined): (v: number) => void {
  const fill = box(r);
  fill.className = 'fill';
  if (image) fill.style.backgroundImage = `url("${image}")`;
  const vertical = r[3] > r[2];
  return (v: number) => {
    const p = `${(1 - v) * 100}%`;
    fill.style.clipPath = vertical ? `inset(${p} 0 0 0)` : `inset(0 ${p} 0 0)`;
  };
}

if (cfg.seek) {
  const r = cfg.seek.rect;
  const setFill = revealBar(r, cfg.seek.image);
  const hit = box(r);
  hit.className = 'hit';
  let dragging: number | null = null;
  slider(
    hit,
    r,
    (v) => {
      dragging = v;
      setFill(v);
    },
    (v) => {
      dragging = null;
      if (state?.duration) sk.player.seek(v * state.duration);
    },
  );
  onState(() => {
    if (dragging === null) setFill(state?.duration ? Math.min(1, state.position / state.duration) : 0);
  });
}

if (cfg.volume) {
  const vol = cfg.volume;
  let paint: (v: number) => void = () => {};
  if (vol.frames) {
    const f = vol.frames;
    const knob = box([f.x, f.y, f.w, f.h]);
    knob.className = 'frames';
    knob.style.backgroundImage = `url("${f.url}")`;
    paint = (v) => (knob.style.backgroundPosition = `${-Math.round(v * (f.count - 1)) * f.w}px 0`);
  } else if (vol.image) {
    paint = revealBar(vol.rect, vol.image);
  }
  const hit = box(vol.rect);
  hit.className = 'hit';
  hit.title = 'Volume';
  slider(hit, vol.rect, (v) => {
    paint(v);
    sk.player.setVolume(v);
  });
  hit.addEventListener('wheel', (e) => {
    e.preventDefault();
    sk.player.setVolume(Math.max(0, Math.min(1, (state?.volume ?? 0) - Math.sign(e.deltaY) * 0.05)));
  });
  onState(() => paint(state?.muted ? 0 : state?.volume ?? 0));
}

// ───────────── text ─────────────

function textBox(r: Rect, color: string, align: 'left' | 'center' | 'right' = 'left'): HTMLDivElement {
  const d = box(r) as HTMLDivElement;
  d.className = 'text';
  Object.assign(d.style, {
    color,
    fontSize: `${Math.max(8, Math.min(16, Math.round(r[3] * 0.75)))}px`,
    lineHeight: `${r[3]}px`,
    textAlign: align,
  });
  d.dataset.drag = '';
  return d;
}

let renderTitle = () => {};
if (cfg.filename) {
  const d = textBox(cfg.filename.rect, cfg.filename.color);
  const inner = document.createElement('span');
  d.appendChild(inner);
  let text = '';
  let offset = 0;
  renderTitle = () => {
    const t = state?.track;
    const next = flashText || (t ? (t.artist ? `${t.artist} - ${t.title}` : t.title) : cfg.name);
    if (next !== text) {
      text = next;
      offset = 0;
      inner.textContent = text;
    }
  };
  // Scroll long titles, like the original.
  setInterval(() => {
    const over = inner.offsetWidth - cfg.filename!.rect[2];
    if (over <= 0 || flashText) {
      inner.style.transform = '';
      return;
    }
    offset = (offset + 1) % (over + 40);
    inner.style.transform = `translateX(${-Math.max(0, Math.min(over, offset - 20))}px)`;
  }, 60);
  onState(renderTitle);
}

if (cfg.time) {
  const tc = cfg.time;
  let remaining = false;
  const fmt = (sec: number) => {
    const s = Math.max(0, Math.floor(sec));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  const current = () => {
    if (!state || state.playState === 'stopped') return '00:00';
    return remaining && state.duration ? `-${fmt(state.duration - state.position)}` : fmt(state.position);
  };
  let draw: (s: string) => void;
  if (tc.font) {
    const f = tc.font;
    const holder = box(tc.rect);
    holder.dataset.drag = '';
    let shown = '';
    draw = (s) => {
      if (s === shown) return;
      shown = s;
      holder.replaceChildren();
      let x = 0;
      for (const ch of s) {
        const i = f.chars.indexOf(ch);
        if (i >= 0) {
          const g = document.createElement('div');
          g.className = 'glyph';
          Object.assign(g.style, {
            left: `${x}px`,
            top: `${Math.max(0, Math.floor((tc.rect[3] - f.h) / 2))}px`,
            width: `${f.w}px`,
            height: `${f.h}px`,
            backgroundImage: `url("${f.url}")`,
            backgroundPosition: `${-i * f.w}px 0`,
          });
          holder.appendChild(g);
        }
        x += f.w + f.spacing;
      }
    };
  } else {
    const d = textBox(tc.rect, tc.color, 'center');
    draw = (s) => (d.textContent = s);
  }
  const hit = box(tc.rect);
  hit.className = 'hit';
  hit.title = 'Elapsed / remaining';
  hit.addEventListener('click', () => {
    remaining = !remaining;
    draw(current());
  });
  onState(() => draw(current()));
}

// ───────────── analyzer ─────────────

if (cfg.analyzer) {
  const r = cfg.analyzer.rect;
  const c = box(r, 'canvas') as HTMLCanvasElement;
  c.width = r[2];
  c.height = r[3];
  c.dataset.drag = '';
  const g = c.getContext('2d')!;
  const bars = Math.max(1, Math.floor(r[2] / 3));
  const peaks = new Array<number>(bars).fill(0);
  g.fillStyle = cfg.analyzer.color;
  sk.spectrum(bars, (data) => {
    g.clearRect(0, 0, r[2], r[3]);
    if (state?.playState !== 'playing') return;
    for (let i = 0; i < bars; i++) {
      peaks[i] = Math.max(data[i], peaks[i] - 0.04);
      const h = Math.round(peaks[i] * r[3]);
      g.fillRect(i * 3, r[3] - h, 2, h);
    }
  });
}

sk.window.setSize(cfg.width, cfg.height);
sk.on('state', (s) => {
  state = s;
  listeners.forEach((fn) => fn());
});
