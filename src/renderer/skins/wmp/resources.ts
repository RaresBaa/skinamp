// Unpacks a .wmz and pre-decodes every image so the rest of the engine can be synchronous.
import { unzipSync } from 'fflate';
import { decodeText } from './wmsParser';

export interface Bitmap {
  name: string;
  width: number;
  height: number;
  /** RGBA, not premultiplied, no colour-space conversion (exact colours matter for keys/maps). */
  data: Uint8ClampedArray<ArrayBuffer>;
}

export type RGB = [number, number, number];

const IMAGE_EXT = /\.(bmp|png|jpe?g|gif)$/i;

const normalize = (p: string) =>
  p.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+/g, '/').toLowerCase();
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

export class SkinResources {
  private files = new Map<string, Uint8Array>();
  private byBase = new Map<string, string>();
  private bitmaps = new Map<string, Bitmap>();
  private keyedCache = new Map<string, Bitmap>();
  private urlCache = new Map<string, string>();

  static async fromWmz(bytes: Uint8Array): Promise<SkinResources> {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(bytes);
    } catch (err) {
      throw new Error(`Not a valid .wmz archive (${(err as Error).message})`);
    }
    return SkinResources.fromFiles(Object.entries(entries));
  }

  /**
   * From (original name → bytes) pairs. For .skinamp packages the names are the original
   * WMP asset names (manifest.assets / scripts), so skins find files exactly as before.
   */
  static async fromFiles(entries: Iterable<[string, Uint8Array]>): Promise<SkinResources> {
    const res = new SkinResources();
    for (const [path, data] of entries) {
      if (path.endsWith('/')) continue;
      const key = normalize(path);
      res.files.set(key, data);
      const base = basename(key);
      if (!res.byBase.has(base)) res.byBase.set(base, key);
    }
    await Promise.all(
      [...res.files.keys()].filter((k) => IMAGE_EXT.test(k)).map(async (k) => {
        try {
          res.bitmaps.set(k, await decodeImage(k, res.files.get(k)!));
        } catch (err) {
          console.warn(`[wmp] could not decode ${k}`, err);
        }
      }),
    );
    return res;
  }

  /** All paths in the archive (normalised). */
  list(): string[] {
    return [...this.files.keys()];
  }

  private resolve(name: string): string | undefined {
    const key = normalize(name);
    if (this.files.has(key)) return key;
    return this.byBase.get(basename(key));
  }

  bytes(name: string): Uint8Array | undefined {
    const k = this.resolve(name);
    return k ? this.files.get(k) : undefined;
  }

  text(name: string): string | undefined {
    const b = this.bytes(name);
    return b ? decodeText(b) : undefined;
  }

  /** Returns a decoded image, or undefined (unknown, built-in "res://" images, etc). */
  image(name: string | undefined | null): Bitmap | undefined {
    if (!name) return undefined;
    const dyn = this.dynamic.get(name.trim().toLowerCase());
    if (dyn || isDynamicImageName(name)) return dyn;
    if (/^(res|http|https|file):/i.test(name.trim())) return undefined;
    const k = this.resolve(name);
    return k ? this.bitmaps.get(k) : undefined;
  }

  /** Built-in images that change at runtime (album art). */
  private dynamic = new Map<string, Bitmap>();
  private dynamicSeq = 0;
  setDynamic(name: string, bmp: Bitmap | undefined): void {
    const k = name.toLowerCase();
    if (bmp) this.dynamic.set(k, { ...bmp, name: `dyn:${k}:${++this.dynamicSeq}` });
    else this.dynamic.delete(k);
  }

  /** Image with the given colours made fully transparent. */
  keyed(name: string | undefined | null, keys: (RGB | null)[]): Bitmap | undefined {
    const img = this.image(name);
    const real = keys.filter((k): k is RGB => !!k);
    if (!img || !real.length) return img;
    const cacheKey = `${img.name}|${real.map((k) => k.join(',')).join('|')}`;
    let out = this.keyedCache.get(cacheKey);
    if (!out) {
      const data = new Uint8ClampedArray(img.data);
      for (let i = 0; i < data.length; i += 4) {
        for (const [r, g, b] of real) {
          if (data[i] === r && data[i + 1] === g && data[i + 2] === b) {
            data[i + 3] = 0;
            break;
          }
        }
      }
      out = { name: cacheKey, width: img.width, height: img.height, data };
      this.keyedCache.set(cacheKey, out);
    }
    return out;
  }

  /** Object URL for non-image assets (e.g. sounds). */
  url(name: string, type = ''): string | undefined {
    const k = this.resolve(name);
    if (!k) return undefined;
    let u = this.urlCache.get(k);
    if (!u) {
      u = URL.createObjectURL(new Blob([this.files.get(k)! as Uint8Array<ArrayBuffer>], { type }));
      this.urlCache.set(k, u);
    }
    return u;
  }

  dispose(): void {
    this.urlCache.forEach((u) => URL.revokeObjectURL(u));
    this.urlCache.clear();
  }
}

/** WMP's built-in runtime images skins may reference by name. */
export const ALBUM_ART_IMAGES = ['wmpimage_albumartsmall', 'wmpimage_albumartlarge'];
export function isDynamicImageName(name: string): boolean {
  return ALBUM_ART_IMAGES.includes(name.trim().toLowerCase());
}

export async function decodeImage(name: string, bytes: Uint8Array): Promise<Bitmap> {
  const bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), {
    premultiplyAlpha: 'none',
    colorSpaceConversion: 'none',
  });
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  bmp.close();
  return { name, width: canvas.width, height: canvas.height, data };
}

// ───────── colours ─────────

const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', lime: '#00ff00', green: '#008000', blue: '#0000ff',
  yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff', gray: '#808080',
  grey: '#808080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000', navy: '#000080', purple: '#800080',
  teal: '#008080', orange: '#ffa500', none: '', transparent: '',
};

/** Parses WMP colour values ("#RRGGBB", "RRGGBB", "#RGB", "rgb(…)" or a few names). */
export function parseColor(v: unknown): RGB | null {
  if (v == null) return null;
  let s = String(v).trim().toLowerCase();
  if (!s) return null;
  if (s in NAMED) s = NAMED[s];
  if (!s) return null;
  let m = /^#?([0-9a-f]{6})$/.exec(s);
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return [...m[1]].map((c) => parseInt(c + c, 16)) as RGB;
  m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

export function cssColor(v: unknown): string {
  const c = parseColor(v);
  return c ? `rgb(${c[0]},${c[1]},${c[2]})` : 'transparent';
}

// ───────── canvases ─────────

/** Canvas → its current pixels, used for per-pixel hit testing. */
export const canvasPixels = new WeakMap<HTMLCanvasElement, ImageData>();
/**
 * Element → the region its CSS mask-image clips it (and its children) to: 1 = inside, at the
 * element's w × h. Masks don't affect the page's hit testing, so ours reads these.
 */
export const regionMasks = new WeakMap<Element, { mask: Uint8Array; w: number; h: number }>();
/**
 * Canvas → the pixels that take the mouse, where that differs from what's drawn: a button's
 * transparencyColor isn't drawn but still takes clicks (only clippingColor lets them through).
 */
export const hitPixels = new WeakMap<HTMLCanvasElement, ImageData>();

/** A bitmap as ImageData of the given size (stretched without smoothing if it differs). */
function fitImage(bmp: Bitmap | ImageData, width: number, height: number): ImageData {
  const img = bmp instanceof ImageData ? bmp : new ImageData(bmp.data, bmp.width, bmp.height);
  if (img.width === width && img.height === height) return img;
  // putImageData can't scale: stretch through temporary canvases.
  const tmp = new OffscreenCanvas(img.width, img.height);
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  const out = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  out.imageSmoothingEnabled = false;
  out.drawImage(tmp, 0, 0, width, height);
  return out.getImageData(0, 0, width, height);
}

export function putBitmap(canvas: HTMLCanvasElement, bmp: Bitmap | ImageData | undefined, w?: number, h?: number): void {
  const width = Math.max(1, Math.round(w ?? bmp?.width ?? 1));
  const height = Math.max(1, Math.round(h ?? bmp?.height ?? 1));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.clearRect(0, 0, width, height);
  hitPixels.delete(canvas);
  if (bmp) ctx.putImageData(fitImage(bmp, width, height), 0, 0);
  canvasPixels.set(canvas, ctx.getImageData(0, 0, width, height));
}

/** Sets the pixels that take the mouse on a canvas putBitmap just drew (see hitPixels). */
export function putHitMask(canvas: HTMLCanvasElement, bmp: Bitmap): void {
  hitPixels.set(canvas, fitImage(bmp, canvas.width, canvas.height));
}

/** Alpha of a canvas pixel under a client-space point (0 when outside). */
export function alphaAt(canvas: HTMLCanvasElement, clientX: number, clientY: number): number {
  const px = hitPixels.get(canvas) ?? canvasPixels.get(canvas);
  if (!px) return 255;
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return 0;
  const x = Math.floor(((clientX - r.left) * px.width) / r.width);
  const y = Math.floor(((clientY - r.top) * px.height) / r.height);
  if (x < 0 || y < 0 || x >= px.width || y >= px.height) return 0;
  return px.data[(y * px.width + x) * 4 + 3];
}

export function pixelAt(bmp: Bitmap, x: number, y: number): RGB & { a?: number } {
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= bmp.width || y >= bmp.height) return [-1, -1, -1];
  const i = (y * bmp.width + x) * 4;
  return [bmp.data[i], bmp.data[i + 1], bmp.data[i + 2]];
}
