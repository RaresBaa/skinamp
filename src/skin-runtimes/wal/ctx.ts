// Shared state of the modern-skin runtime: the imported config, the skin's definitions,
// the running scripts, and small helpers (images, colours, warnings).
import type { PlayerSnapshot } from '../../shared/skinProtocolTypes';
import type {} from '../../skin-sdk/sdk';
import type { WalBitmap, WalConfig, WalNode } from './config';
import type { MakiScript } from './makiParser';
import type { ScriptInstance } from './makiVm';
import type { GuiObj } from './gui';
import { fallbackBitmap } from './fallbackArt';

declare global {
  interface Window {
    WAL: WalConfig;
  }
}

export const cfg = window.WAL;
export const sk = window.skinamp;

/** <groupdef>s by lower-cased id (a later definition replaces an earlier one). */
export const groupdefs = new Map<string, WalNode>();
/** XUI tags (<groupdef xuitag="Wasabi:Frame">) → groupdef id. */
export const xuitags = new Map<string, string>();
/** Parsed scripts by their package key. */
export const scripts = new Map<string, MakiScript>();
/** Every running script, in load order. */
export const instances: ScriptInstance[] = [];

const warned = new Set<string>();
export function warnOnce(msg: string): void {
  if (warned.has(msg)) return;
  warned.add(msg);
  console.warn(`[wal] ${msg}`);
}

/** Sends an event to every script listening for it on `obj`; returns the last answer. */
export function dispatch(obj: object, event: string, args: unknown[] = []): unknown {
  let r: unknown;
  for (const inst of instances.slice()) {
    if (!inst.listens(event)) continue;
    const v = inst.dispatch(obj, event, args);
    if (v !== undefined) r = v;
  }
  return r;
}

/** Does a script handle one of these events on `obj`? */
export const handles = (obj: object, ...events: string[]) => instances.some((i) => events.some((e) => i.binds(obj, e)));

/** Does any script listen for `event`? */
export const listened = (event: string) => instances.some((i) => i.listens(event));

export const state = (): PlayerSnapshot | null => sk.state;

/**
 * Double size: every layout is drawn at this scale (a CSS transform) in a window that much
 * bigger. Objects keep their own coordinates, so mouse positions are divided by it.
 */
export let uiScale = 1;
export function setUiScale(s: number): void {
  uiScale = s;
}

/** Filled in by the modules that provide them (kept here to avoid import cycles). */
export const uiHooks: {
  /** Opens one of Winamp's own menus (menu="WA5:File"…) at screen x, y; false: no such menu. */
  openMenu: (name: string, at: [number, number] | null, closed?: () => void) => boolean;
  /** Double size on / off. */
  setScale: (s: number) => void;
  /** What display="componentbucket" texts show (the thinger item under the mouse). */
  bucketHint: string;
  /** CB_PREV / CB_NEXT / CB_PREVPAGE / CB_NEXTPAGE from a button. */
  bucketAction: (action: string, from: GuiObj | null) => void;
} = { openMenu: () => false, setScale: () => {}, bucketHint: '', bucketAction: () => {} };

export function bitmap(id: string | undefined): WalBitmap | undefined {
  if (!id) return undefined;
  const k = id.toLowerCase();
  const b = cfg.bitmaps[k];
  if (b || !k.startsWith('wasabi.')) return b;
  // One of Winamp's own Wasabi pictures the skin expects but doesn't ship: a drawn stand-in.
  const f = fallbackBitmap(k);
  if (f) cfg.bitmaps[k] = f;
  return f;
}

export const num = (v: string | undefined | null, d = 0): number => {
  if (v == null) return d;
  const n = Number(String(v).trim());
  return String(v).trim() !== '' && Number.isFinite(n) ? n : d;
};
export const bool = (v: string | undefined | null, d = false): boolean => {
  if (v == null || v === '') return d;
  const s = String(v).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'yes' || s === 'on';
};

/** A colour attribute: "r,g,b", "#rrggbb" or the id of a <color>. */
export function cssColor(v: string | undefined, d = ''): string {
  if (!v) return d;
  let s = v.trim();
  const def = cfg.colors[s.toLowerCase()];
  if (def) s = def.value.trim();
  const parts = s.split(',').map((p) => Number(p.trim()));
  if (parts.length >= 3 && parts.slice(0, 3).every((p) => Number.isFinite(p))) {
    const [r, g, b] = parts;
    return parts.length >= 4 && Number.isFinite(parts[3]) ? `rgba(${r},${g},${b},${parts[3] / 255})` : `rgb(${r},${g},${b})`;
  }
  if (/^#?[0-9a-f]{6}$/i.test(s)) return s.startsWith('#') ? s : `#${s}`;
  return d;
}

// ───── images ─────

/** Paints a bitmap as an element's background, stretched to w × h (or its own size). */
/** What each element shows as its background (for hit tests that look at its pixels). */
export const painted = new WeakMap<HTMLElement, { b: WalBitmap; w: number; h: number; tile: boolean }>();

/** Is the element's picture opaque at this point (client coordinates)? null: no picture / not known yet. */
export function opaqueAt(el: HTMLElement, cx: number, cy: number): boolean | null {
  const p = painted.get(el);
  if (!p) return null;
  const d = pixels(p.b);
  if (!d) return null;
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  let x = ((cx - r.left) / r.width) * p.w;
  let y = ((cy - r.top) / r.height) * p.h;
  if (p.tile) {
    x %= p.b.w;
    y %= p.b.h;
  } else {
    x *= p.b.w / Math.max(1, p.w);
    y *= p.b.h / Math.max(1, p.h);
  }
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (ix < 0 || iy < 0 || ix >= d.width || iy >= d.height) return false;
  return d.data[(iy * d.width + ix) * 4 + 3] > 0;
}

export function paint(el: HTMLElement, b: WalBitmap | undefined, w?: number, h?: number, tile = false): void {
  const s = el.style;
  if (b) {
    painted.set(el, { b, w: w ?? b.w, h: h ?? b.h, tile });
    pixels(b);
  } else painted.delete(el);
  if (!b) {
    s.backgroundImage = '';
    return;
  }
  const W = w ?? b.w;
  const H = h ?? b.h;
  if (tile && (W !== b.w || H !== b.h)) {
    // A sub-rectangle can't repeat as a CSS background: use a cut-out copy.
    s.backgroundImage = `url("${b.url}")`;
    s.backgroundRepeat = 'no-repeat';
    s.backgroundPosition = `${-b.x}px ${-b.y}px`;
    s.backgroundSize = '';
    void cutOut(b).then((url) => {
      s.backgroundImage = `url("${url}")`;
      s.backgroundPosition = '0 0';
      s.backgroundRepeat = 'repeat';
    });
    return;
  }
  const sx = b.w ? W / b.w : 1;
  const sy = b.h ? H / b.h : 1;
  s.backgroundImage = `url("${b.url}")`;
  s.backgroundRepeat = 'no-repeat';
  s.backgroundPosition = `${-b.x * sx}px ${-b.y * sy}px`;
  s.backgroundSize = sx === 1 && sy === 1 ? '' : `${b.iw * sx}px ${b.ih * sy}px`;
}

const images = new Map<string, Promise<HTMLImageElement>>();
/** Images that have finished loading (for work that can't wait: pixels, regions). */
const loaded = new Map<string, HTMLImageElement>();
export function loadImage(url: string): Promise<HTMLImageElement> {
  let p = images.get(url);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        loaded.set(url, img);
        resolve(img);
      };
      img.onerror = () => reject(new Error(`could not load ${url}`));
      img.src = url;
    });
    images.set(url, p);
  }
  return p;
}

const cutOuts = new Map<string, Promise<string>>();
function cutOut(b: WalBitmap): Promise<string> {
  const key = `${b.url}#${b.x},${b.y},${b.w},${b.h}`;
  let p = cutOuts.get(key);
  if (!p) {
    p = loadImage(b.url).then((img) => {
      const c = document.createElement('canvas');
      c.width = Math.max(1, b.w);
      c.height = Math.max(1, b.h);
      c.getContext('2d')!.drawImage(img, -b.x, -b.y);
      return c.toDataURL();
    });
    cutOuts.set(key, p);
  }
  return p;
}

/** A bitmap's pixels (for <Map> lookups and alpha hit tests), once loaded. */
const pixelCache = new Map<string, ImageData | null>();
export function pixels(b: WalBitmap): ImageData | null {
  const key = `${b.url}#${b.x},${b.y},${b.w},${b.h}`;
  const known = pixelCache.get(key);
  if (known) return known;
  const read = (img: HTMLImageElement) => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, b.w);
    c.height = Math.max(1, b.h);
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, -b.x, -b.y);
    const d = g.getImageData(0, 0, c.width, c.height);
    pixelCache.set(key, d);
    return d;
  };
  // Images are preloaded at start, so this is nearly always at once.
  const img = loaded.get(b.url);
  if (img) return read(img);
  if (!pixelCache.has(key)) {
    pixelCache.set(key, null);
    void loadImage(b.url).then(read);
  }
  return null;
}

/** Loads every image the skin defines (Map lookups and hit tests need their pixels at once). */
export function preloadImages(): Promise<unknown> {
  return Promise.allSettled([...new Set(Object.values(cfg.bitmaps).map((b) => b.url))].map(loadImage));
}

export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** The runtime's own styles (in the page before any window opens: the SDK copies them over). */
export function addStyles(): void {
  const st = document.createElement('style');
  st.textContent = `html { overflow: hidden; }
html, body { margin: 0; padding: 0; background: transparent; }
body { user-select: none; -webkit-user-select: none; cursor: default; }
.wal-layout { position: absolute; left: 0; top: 0; overflow: hidden; }
.wal-o { position: absolute; box-sizing: border-box; pointer-events: auto; }
.wal-text { white-space: pre; overflow: hidden; }
.wal-text > span { display: inline-block; }
.wal-bf { display: inline-block; vertical-align: top; }
.wal-menu { position: fixed; z-index: 10000; background: #f4f4f4; color: #111; border: 1px solid #888; font: 12px Arial, sans-serif; padding: 2px 0; box-shadow: 2px 2px 6px rgba(0,0,0,.35); }
.wal-menu > div { padding: 3px 18px; white-space: nowrap; position: relative; }
.wal-menu > div.checked::before { content: "✓"; position: absolute; left: 5px; }
.wal-menu > div.disabled { color: #999; }
.wal-menu > div:not(.disabled):hover { background: #3a6ea5; color: #fff; }
.wal-menu > hr { border: 0; border-top: 1px solid #bbb; margin: 2px 0; }
.wal-menu > div > .key { float: right; padding-left: 28px; }
.wal-list { overflow: hidden; }
.wal-list > div { white-space: pre; overflow: hidden; text-overflow: ellipsis; padding: 0 3px; }
`;
  document.head.appendChild(st);
}
