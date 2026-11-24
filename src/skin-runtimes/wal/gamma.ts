// Colour themes: a <gammaset> tints every bitmap and <color> of a gamma group by its
// <gammagroup value="r,g,b" boost gray>: each channel is scaled by 1 + value / 4096, after an
// optional grey conversion (gray = 1: the brightest channel, 2: the average) and brightness
// boost. The choice is remembered; COLORTHEMES_NEXT / _PREVIOUS / _SWITCH change it, and so does
// the colour-theme list some skins show.
import type { WalBitmap, WalNode } from './config';
import { cfg, loadImage, sk } from './ctx';
import { setColorThemeAction } from './actions';

interface Gamma {
  r: number;
  g: number;
  b: number;
  boost: number;
  gray: number;
}
const STORE = 'wal:colortheme';

const sets: { id: string; name: string; groups: Map<string, Gamma> }[] = [];
const origBitmaps = new Map<string, WalBitmap>();
const origColors = new Map<string, string>();
let current = -1;
/** Called after a theme is applied (the runtime redraws everything). */
export let onThemeApplied: () => void = () => {};
export function setOnThemeApplied(fn: () => void): void {
  onThemeApplied = fn;
}

function collect(nodes: WalNode[]): void {
  for (const n of nodes) {
    if (n.t === 'gammaset') {
      const groups = new Map<string, Gamma>();
      for (const g of n.c ?? []) {
        if (g.t !== 'gammagroup' || !g.a.id) continue;
        const [r, gg, b] = (g.a.value ?? '0,0,0').split(',').map((v) => Number(v) || 0);
        groups.set(g.a.id.toLowerCase(), { r, g: gg, b, boost: Number(g.a.boost) || 0, gray: Number(g.a.gray) || 0 });
      }
      sets.push({ id: n.a.id ?? `set${sets.length}`, name: n.a.id ?? `Theme ${sets.length + 1}`, groups });
    } else if (n.c && n.t !== 'groupdef' && n.t !== 'container') collect(n.c);
  }
}

const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
function tint(g: Gamma, r: number, gr: number, b: number): [number, number, number] {
  if (g.gray) {
    const v = g.gray === 2 ? (r + gr + b) / 3 : Math.max(r, gr, b);
    r = gr = b = v;
  }
  const mult = g.boost === 2 ? 4 : 1;
  const add = g.boost === 1 ? 128 : g.boost === 2 ? 32 : 0;
  return [clamp((r + add) * mult * (1 + g.r / 4096)), clamp((gr + add) * mult * (1 + g.g / 4096)), clamp((b + add) * mult * (1 + g.b / 4096))];
}
const identity = (g: Gamma) => !g.r && !g.g && !g.b && !g.boost && !g.gray;

async function apply(index: number): Promise<void> {
  const set = sets[index];
  if (!set) return;
  current = index;
  sk.storage.set(STORE, set.id);
  // Colours.
  for (const [id, c] of Object.entries(cfg.colors)) {
    if (!origColors.has(id)) origColors.set(id, c.value);
    const g = c.gammagroup ? set.groups.get(c.gammagroup.toLowerCase()) : undefined;
    const base = origColors.get(id)!;
    if (!g || identity(g)) c.value = base;
    else {
      const [r, gg, b] = base.split(',').map((v) => Number(v) || 0);
      c.value = tint(g, r, gg, b).join(',');
    }
  }
  // Bitmaps: tinted copies of the rectangles that need it.
  const jobs: Promise<void>[] = [];
  for (const [id, b] of Object.entries(cfg.bitmaps)) {
    if (!origBitmaps.has(id)) origBitmaps.set(id, { ...b });
    const orig = origBitmaps.get(id)!;
    const g = orig.gammagroup ? set.groups.get(orig.gammagroup.toLowerCase()) : undefined;
    if (!g || identity(g)) {
      Object.assign(b, orig);
      continue;
    }
    jobs.push(
      loadImage(orig.url).then((img) => {
        const c = document.createElement('canvas');
        c.width = Math.max(1, orig.w);
        c.height = Math.max(1, orig.h);
        const ctx = c.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(img, -orig.x, -orig.y);
        const d = ctx.getImageData(0, 0, c.width, c.height);
        for (let i = 0; i < d.data.length; i += 4) {
          const [r, gg, bb] = tint(g, d.data[i], d.data[i + 1], d.data[i + 2]);
          d.data[i] = r;
          d.data[i + 1] = gg;
          d.data[i + 2] = bb;
        }
        ctx.putImageData(d, 0, 0);
        Object.assign(b, { url: c.toDataURL(), x: 0, y: 0, iw: c.width, ih: c.height });
      }, () => {}),
    );
  }
  await Promise.all(jobs);
  onThemeApplied();
}

export function themeNames(): string[] {
  return sets.map((s) => s.name);
}
export function currentTheme(): number {
  return current;
}
export function selectTheme(i: number): void {
  if (i >= 0 && i < sets.length) void apply(i);
}

export function setupColorThemes(): void {
  collect(cfg.root);
  setColorThemeAction((action, param) => {
    if (!sets.length) return;
    if (action === 'COLORTHEMES_NEXT') selectTheme((current + 1) % sets.length);
    else if (action === 'COLORTHEMES_PREVIOUS') selectTheme((current - 1 + sets.length) % sets.length);
    else if (action === 'COLORTHEMES_SWITCH') {
      const i = sets.findIndex((s) => s.id.toLowerCase() === param.toLowerCase());
      if (i >= 0) selectTheme(i);
    }
  });
  if (!sets.length) return;
  const saved = sk.storage.get(STORE);
  const i = saved ? sets.findIndex((s) => s.id === saved) : -1;
  void apply(i >= 0 ? i : 0);
}
