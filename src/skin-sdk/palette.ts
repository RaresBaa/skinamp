// A colour scheme taken from a skin's own pixels, for windows the skin doesn't draw itself
// (the YouTube Music panel in WMP, VLC and K-Jöfol skins). The most common colour becomes the
// background; the text is a light or dark tint of it; the most vivid common colour marks the
// selection.
import type { LibraryTheme } from './libraryPanel';

type RGB = [number, number, number];

const lum = ([r, g, b]: RGB) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const sat = ([r, g, b]: RGB) => {
  const max = Math.max(r, g, b);
  return max ? (max - Math.min(r, g, b)) / max : 0;
};
const css = ([r, g, b]: RGB) => `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** WCAG contrast ratio of two colours. */
export function contrast(a: RGB, b: RGB): number {
  const l = (c: RGB) => {
    const ch = c.map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const [x, y] = [l(a), l(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Opaque pixels of the given images / canvases, each scaled down to at most 48 px. */
export function samplePixels(sources: (HTMLImageElement | HTMLCanvasElement)[]): RGB[] {
  const out: RGB[] = [];
  const c = (sources[0]?.ownerDocument ?? document).createElement('canvas');
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return out;
  for (const s of sources) {
    const w = s instanceof HTMLImageElement ? s.naturalWidth : s.width;
    const h = s instanceof HTMLImageElement ? s.naturalHeight : s.height;
    if (!w || !h) continue;
    const k = Math.min(1, 48 / Math.max(w, h));
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    g.clearRect(0, 0, c.width, c.height);
    try {
      g.drawImage(s, 0, 0, c.width, c.height);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) {
        // Magenta is the usual "transparent" colour of bitmap skins.
        if (d[i + 3] > 200 && !(d[i] > 240 && d[i + 1] < 16 && d[i + 2] > 240)) out.push([d[i], d[i + 1], d[i + 2]]);
      }
    } catch {
      // a tainted canvas: skip it
    }
  }
  return out;
}

/** The scheme for a set of pixels (a dark default when there are none). */
export function paletteFrom(pixels: RGB[]): LibraryTheme {
  if (pixels.length < 16) return { bg: '#101014', fg: '#e8e8ee', muted: '#9090a0', selBg: '#3050a0', selFg: '#ffffff', line: '#303038' };
  // Common colours, 4 bits a channel.
  const bins = new Map<number, { n: number; sum: RGB }>();
  for (const p of pixels) {
    const key = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
    const b = bins.get(key) ?? { n: 0, sum: [0, 0, 0] };
    b.n++;
    b.sum[0] += p[0];
    b.sum[1] += p[1];
    b.sum[2] += p[2];
    bins.set(key, b);
  }
  const colours = [...bins.values()].map((b) => ({ n: b.n, c: [b.sum[0] / b.n, b.sum[1] / b.n, b.sum[2] / b.n] as RGB })).sort((a, b) => b.n - a.n);
  const bg = colours[0].c;
  const dark = lum(bg) < 0.5;
  // Text: near white or near black, tinted with the background's hue; readable on it.
  let fg = mix(bg, dark ? [255, 255, 255] : [0, 0, 0], 0.88);
  if (contrast(fg, bg) < 4.5) fg = dark ? [255, 255, 255] : [0, 0, 0];
  const muted = mix(fg, bg, 0.4);
  // Selection: a vivid colour the skin uses a fair amount, far enough from the background.
  const total = pixels.length;
  const vivid = colours
    .filter((x) => x.n / total > 0.004 && sat(x.c) > 0.35 && contrast(x.c, bg) > 1.6)
    .sort((a, b) => sat(b.c) * Math.sqrt(b.n) - sat(a.c) * Math.sqrt(a.n))[0]?.c;
  const selBg = vivid ?? mix(bg, fg, 0.3);
  const selFg: RGB = contrast([255, 255, 255], selBg) >= contrast([0, 0, 0], selBg) ? [255, 255, 255] : [0, 0, 0];
  return { bg: css(bg), fg: css(fg), muted: css(muted), selBg: css(selBg), selFg: css(selFg), line: css(mix(bg, fg, 0.22)) };
}

/** The scheme of whatever some documents show (a skin's windows): their images and canvases. */
export function paletteOfDocument(...docs: Document[]): LibraryTheme {
  const visible = docs.flatMap((d) => [...d.querySelectorAll<HTMLImageElement | HTMLCanvasElement>('img, canvas')].filter((e) => e.getClientRects().length));
  return paletteFrom(samplePixels(visible));
}
