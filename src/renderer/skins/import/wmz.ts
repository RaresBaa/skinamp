// Imports a Windows Media Player .wmz into the native .skinamp format.
//
// The skin keeps running on the "wmp" engine, but in normalized form:
//   - the .wms (often UTF-16, sloppy XML) becomes wmp/theme.json (the parsed tree)
//   - script files become UTF-8 wmp/scripts/*.js
//   - BMP/GIF art becomes lossless PNG (exact colours: colour keys and mapping images
//     depend on them); PNG/JPEG and other files are copied as they are
//   - a static preview.png is drawn from the layout alone
// Nothing from the skin is executed during import.
import { unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import { decodeImage, parseColor, type Bitmap } from '../wmp/resources';
import { decodeText, findFirst, IMPLICIT_SCRIPT_ATTR, implicitScriptFor, parseWms, type WmsNode } from '../wmp/wmsParser';

export const WMZ_IMPORTER = 'skinamp-wmz@2';

/** JSON form of a WmsNode (no parent links). */
export interface WmsJson {
  tag: string;
  attrs: Record<string, string>;
  attrNames: Record<string, string>;
  children: WmsJson[];
}

export function toJson(n: WmsNode): WmsJson {
  return { tag: n.tag, attrs: n.attrs, attrNames: n.attrNames, children: n.children.map(toJson) };
}
export function fromJson(j: WmsJson, parent?: WmsNode): WmsNode {
  const n: WmsNode = { tag: j.tag, attrs: j.attrs ?? {}, attrNames: j.attrNames ?? {}, children: [], parent };
  n.children = (j.children ?? []).map((c) => fromJson(c, n));
  return n;
}

const norm = (p: string) => p.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+/g, '/').toLowerCase();
const safePath = (p: string) => norm(p).replace(/[^a-z0-9._/-]/g, '_');

export interface ImportResult {
  bytes: Uint8Array;
  manifest: SkinManifest;
  warnings: string[];
}

export async function importWmz(fileName: string, wmz: Uint8Array): Promise<ImportResult> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(wmz);
  } catch (err) {
    throw new Error(`not a valid .wmz archive (${(err as Error).message})`);
  }
  const byNorm = new Map<string, Uint8Array>();
  for (const [p, data] of Object.entries(entries)) if (!p.endsWith('/')) byNorm.set(norm(p), data);
  const wmsKey = [...byNorm.keys()].find((k) => k.endsWith('.wms'));
  if (!wmsKey) throw new Error('this .wmz has no .wms skin definition');

  const warnings: string[] = [];
  const doc = parseWms(decodeText(byNorm.get(wmsKey)!));
  const theme = findFirst(doc, 'THEME') ?? doc;
  const files = new Map<string, Uint8Array>();

  // Scripts referenced by the theme and its views.
  const scripts: Record<string, string> = {};
  const scriptRefs = new Set<string>();
  const collect = (n: WmsNode) => {
    if (n.attrs.scriptfile) n.attrs.scriptfile.split(/[;,]/).map((s) => s.trim()).filter(Boolean).forEach((s) => scriptRefs.add(s));
    n.children.forEach(collect);
  };
  collect(theme);
  const implicit = implicitScriptFor(wmsKey, (n) => byNorm.has(norm(n)) || [...byNorm.keys()].some((k) => k.endsWith('/' + norm(n))));
  if (implicit) {
    theme.attrs[IMPLICIT_SCRIPT_ATTR] = implicit;
    scriptRefs.add(implicit);
  }
  files.set('wmp/theme.json', textFile(JSON.stringify(toJson(theme))));
  const usedAsScript = new Set<string>();
  for (const ref of scriptRefs) {
    if (/^res:/i.test(ref)) continue;
    const key = byNorm.has(norm(ref)) ? norm(ref) : [...byNorm.keys()].find((k) => k.endsWith('/' + norm(ref)));
    if (!key) {
      warnings.push(`missing script file: ${ref}`);
      continue;
    }
    const path = `wmp/scripts/${safePath(key)}`;
    files.set(path, textFile(decodeText(byNorm.get(key)!)));
    scripts[norm(ref)] = path;
    usedAsScript.add(key);
  }

  // Everything else is an asset, addressed by its original (normalized) name.
  const assets: Record<string, string> = {};
  const bitmaps = new Map<string, Bitmap>();
  for (const [key, data] of byNorm) {
    if (key === wmsKey || usedAsScript.has(key)) continue;
    if (/\.(bmp|gif)$/i.test(key)) {
      try {
        const bmp = await decodeImage(key, data);
        bitmaps.set(key, bmp);
        const path = `wmp/assets/${safePath(key).replace(/\.(bmp|gif)$/i, '.png')}`;
        files.set(path, await encodePng(bmp));
        assets[key] = path;
        continue;
      } catch {
        warnings.push(`could not convert ${key}; kept as is`);
      }
    }
    const path = `wmp/assets/${safePath(key)}`;
    files.set(path, data);
    assets[key] = path;
    if (/\.(png|jpe?g)$/i.test(key)) {
      try {
        bitmaps.set(key, await decodeImage(key, data));
      } catch {
        /* preview only */
      }
    }
  }

  const base = fileName.replace(/\.wmz$/i, '');
  const manifest: SkinManifest = {
    format: SKIN_FORMAT_ID,
    formatVersion: SKIN_FORMAT_VERSION,
    name: theme.attrs.title?.trim() || base,
    author: theme.attrs.author?.trim() || undefined,
    copyright: theme.attrs.copyright?.trim() || undefined,
    version: theme.attrs.version?.trim() || undefined,
    engine: 'wmp',
    entry: 'wmp/theme.json',
    assets,
    scripts,
    source: { type: 'wmz', file: fileName, importer: WMZ_IMPORTER, importedAt: new Date().toISOString() },
  };

  try {
    const preview = await renderPreview(theme, (name) => {
      const k = norm(name);
      return bitmaps.get(k) ?? bitmaps.get([...bitmaps.keys()].find((b) => b.endsWith('/' + k)) ?? '');
    });
    if (preview) {
      files.set('preview.png', preview);
      manifest.preview = 'preview.png';
    }
  } catch (err) {
    warnings.push(`no preview: ${(err as Error).message}`);
  }

  return { bytes: writeSkinPackage({ manifest, files }), manifest, warnings };
}

export async function encodePng(bmp: Bitmap | ImageData): Promise<Uint8Array> {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext('2d')!.putImageData(bmp instanceof ImageData ? bmp : new ImageData(bmp.data, bmp.width, bmp.height), 0, 0);
  const blob = await c.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

// ───── static preview: the first view's art, without running any script ─────

const literalNum = (v: string | undefined): number | undefined => (v && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : undefined);

async function renderPreview(theme: WmsNode, image: (name: string) => Bitmap | undefined): Promise<Uint8Array | undefined> {
  // The first view with any art (skip invisible controller views).
  const views = theme.children.filter((n) => n.tag === 'VIEW');
  const view = views.find((v) => image(v.attrs.backgroundimage ?? '') || image(v.attrs.clippingimage ?? '') || hasArt(v, image));
  if (!view) return undefined;
  const bgImg = image(view.attrs.backgroundimage ?? '') ?? image(view.attrs.clippingimage ?? '');
  const w = literalNum(view.attrs.width) ?? bgImg?.width ?? 300;
  const h = literalNum(view.attrs.height) ?? bgImg?.height ?? 200;
  if (w < 8 || h < 8) return undefined;
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d')!;
  const keysOf = (n: WmsNode) => [parseColor(n.attrs.transparencycolor), parseColor(n.attrs.clippingcolor)];

  const draw = (img: Bitmap | undefined, x: number, y: number, keys: ReturnType<typeof parseColor>[]) => {
    if (!img) return;
    const data = new Uint8ClampedArray(img.data);
    const real = keys.filter(Boolean) as [number, number, number][];
    for (let i = 0; i < data.length; i += 4) {
      for (const [r, gg, b] of real) {
        if (data[i] === r && data[i + 1] === gg && data[i + 2] === b) {
          data[i + 3] = 0;
          break;
        }
      }
    }
    const tmp = new OffscreenCanvas(img.width, img.height);
    tmp.getContext('2d')!.putImageData(new ImageData(data, img.width, img.height), 0, 0);
    g.drawImage(tmp, x, y);
  };

  const walk = (n: WmsNode, ox: number, oy: number, inherited: ReturnType<typeof parseColor>[]) => {
    if (/^false$/i.test(n.attrs.visible ?? '')) return;
    const x = ox + (literalNum(n.attrs.left) ?? 0);
    const y = oy + (literalNum(n.attrs.top) ?? 0);
    const keys = [...keysOf(n), ...inherited];
    const fill = parseColor(n.attrs.backgroundcolor);
    if (fill && n.tag !== 'VIEW' && n.tag !== 'TEXT') {
      const fw = literalNum(n.attrs.width);
      const fh = literalNum(n.attrs.height);
      if (fw && fh) {
        g.fillStyle = `rgb(${fill.join(',')})`;
        g.fillRect(x, y, fw, fh);
      }
    }
    const art = n.attrs.backgroundimage ?? n.attrs.image;
    if (art && !/^(wmpprop|jscript):/i.test(art)) draw(image(art), x, y, keys);
    const childKeys = n.tag === 'SUBVIEW' || n.tag === 'VIEW' ? [parseColor(n.attrs.clippingcolor), ...inherited] : inherited;
    for (const c of n.children) walk(c, n.tag === 'VIEW' ? 0 : x, n.tag === 'VIEW' ? 0 : y, childKeys);
  };
  walk(view, 0, 0, []);

  // Scale down large previews.
  const max = 256;
  const s = Math.min(1, max / Math.max(w, h));
  const out = new OffscreenCanvas(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
  const og = out.getContext('2d')!;
  og.imageSmoothingQuality = 'high';
  og.drawImage(canvas, 0, 0, out.width, out.height);
  return new Uint8Array(await (await out.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

function hasArt(n: WmsNode, image: (name: string) => Bitmap | undefined): boolean {
  return n.children.some((c) => !!image(c.attrs.backgroundimage ?? c.attrs.image ?? '') || hasArt(c, image));
}
