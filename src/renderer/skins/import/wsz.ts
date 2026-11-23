// Imports a Winamp 2 classic skin (.wsz, a zip of BMPs and text files) into the native
// .skinamp format, as an html-engine skin:
//   - every sprite sheet becomes a lossless PNG in html/img/
//   - viscolor.txt, pledit.txt and region.txt become html/config.js (window.WSZ)
//   - html/classic.js is the shared classic-skin runtime (src/skin-runtimes/winampClassic.ts)
//   - a static preview.png is composed from the main window's sprites
// Nothing from the skin is executed: a classic skin is only pictures and colour lists.
import { unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import type { RGB, WszConfig } from '../../../skin-runtimes/winampClassic';
import runtimeSource from '../../../skin-runtimes/winampClassic.ts?bundle';
import { decodeImage, type Bitmap } from '../wmp/resources';
import { decodeText } from '../wmp/wmsParser';
import { encodePng, type ImportResult } from './wmz';
import { decodeCursor } from './cursor';

export const WSZ_IMPORTER = 'skinamp-wsz@1';

/** The sprite sheets the runtime uses. main.bmp is the only one a skin must have. */
const SHEETS = [
  'main', 'titlebar', 'cbuttons', 'posbar', 'volume', 'balance', 'shufrep', 'monoster', 'playpaus',
  'numbers', 'nums_ex', 'text', 'eqmain', 'pledit', 'gen',
];

/** The cursors Winamp 2 reads (Skinners Atlas; Webamp's list). */
const CURSORS = [
  'close', 'eqclose', 'eqnormal', 'eqslid', 'eqtitle', 'mainmenu', 'mmenu', 'min', 'normal', 'pclose', 'pnormal',
  'posbar', 'psize', 'ptbar', 'pvscroll', 'pwinbut', 'pwsnorm', 'pwssize', 'songname', 'titlebar', 'volbal',
  'winbut', 'wsnormal', 'wsposbar',
];

// Winamp's defaults, used when a skin has no viscolor.txt / pledit.txt.
const DEFAULT_VISCOLOR: RGB[] = [
  [0, 0, 0], [24, 33, 41], [239, 49, 16], [206, 41, 16], [214, 90, 0], [214, 102, 0], [214, 115, 0], [198, 123, 8],
  [222, 165, 24], [214, 181, 33], [189, 222, 41], [148, 222, 33], [41, 206, 16], [50, 190, 16], [57, 181, 16],
  [49, 156, 8], [41, 148, 0], [24, 132, 8], [255, 255, 255], [214, 214, 222], [181, 189, 189], [160, 170, 175],
  [148, 156, 165], [150, 150, 150],
];
const DEFAULT_PLEDIT = { normal: '#00ff00', current: '#ffffff', normalBg: '#000000', selectedBg: '#0000c6', font: 'Arial' };

/** Is this a zip that looks like a classic Winamp skin (has main.bmp, no .wms)? */
export function isWsz(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  try {
    let main = false;
    let wms = false;
    unzipSync(bytes, {
      filter: (f) => {
        const base = f.name.toLowerCase().split(/[\\/]/).pop() ?? '';
        if (base === 'main.bmp') main = true;
        if (base.endsWith('.wms')) wms = true;
        return false;
      },
    });
    return main && !wms;
  } catch {
    return false;
  }
}

export async function importWsz(fileName: string, wsz: Uint8Array): Promise<ImportResult> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(wsz);
  } catch (err) {
    throw new Error(`not a valid .wsz archive (${(err as Error).message})`);
  }
  // Classic skins are case-insensitive and sometimes sit in a sub-folder: index by base name,
  // preferring the shallowest copy.
  const byBase = new Map<string, Uint8Array>();
  for (const p of Object.keys(entries).sort((a, b) => a.split('/').length - b.split('/').length)) {
    if (p.endsWith('/')) continue;
    const base = p.toLowerCase().split(/[\\/]/).pop()!;
    if (!byBase.has(base)) byBase.set(base, entries[p]);
  }
  if (!byBase.has('main.bmp')) throw new Error('this .wsz has no main.bmp');

  const warnings: string[] = [];
  const files = new Map<string, Uint8Array>();
  const images: WszConfig['images'] = {};
  const bitmaps = new Map<string, Bitmap>();
  for (const name of SHEETS) {
    const key = [`${name}.bmp`, `${name}.png`].find((k) => byBase.has(k));
    if (!key) continue;
    try {
      const bmp = await decodeImage(key, byBase.get(key)!);
      bitmaps.set(name, bmp);
      const path = `img/${name}.png`;
      files.set(`html/${path}`, await encodePng(bmp));
      images[name] = { url: path, w: bmp.width, h: bmp.height };
    } catch {
      warnings.push(`could not decode ${key}`);
    }
  }
  if (!images.main) throw new Error('main.bmp could not be decoded');
  for (const n of ['titlebar', 'cbuttons', 'posbar', 'volume', 'text']) if (!images[n]) warnings.push(`missing ${n}.bmp`);

  const cursors: WszConfig['cursors'] = {};
  for (const name of CURSORS) {
    const key = [`${name}.cur`, `${name}.ani`].find((k) => byBase.has(k));
    const cur = key ? decodeCursor(byBase.get(key)!) : null;
    if (!key) continue;
    if (!cur) {
      warnings.push(`could not decode ${key}`);
      continue;
    }
    const path = `cur/${name}.png`;
    files.set(`html/${path}`, await encodePng({ name, width: cur.width, height: cur.height, data: cur.data }));
    cursors[name] = { url: path, x: cur.hotX, y: cur.hotY };
  }

  const text = (name: string) => (byBase.has(name) ? decodeText(byBase.get(name)!) : undefined);
  const config: WszConfig = {
    cursors,
    name: fileName.replace(/\.(wsz|zip)$/i, ''),
    images,
    viscolor: parseViscolor(text('viscolor.txt')),
    pledit: parsePledit(text('pledit.txt')),
    region: parseRegion(text('region.txt')),
  };

  files.set('html/config.js', textFile(`window.WSZ = ${JSON.stringify(config)};\n`));
  files.set('html/classic.js', textFile(runtimeSource));
  files.set('html/style.css', textFile(STYLE));
  files.set(
    'html/index.html',
    textFile(
      `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(config.name)}</title>` +
        `<link rel="stylesheet" href="style.css"></head>\n<body><script src="config.js"></script><script src="classic.js"></script></body></html>\n`,
    ),
  );
  // Keep the skin's readme, if any: it usually holds the author and credits.
  const readme = [...byBase.keys()].find((k) => /\.txt$/.test(k) && !['viscolor.txt', 'pledit.txt', 'region.txt'].includes(k));
  const readmeText = readme ? text(readme) : undefined;
  if (readme && readmeText) files.set('readme.txt', textFile(readmeText));

  const manifest: SkinManifest = {
    format: SKIN_FORMAT_ID,
    formatVersion: SKIN_FORMAT_VERSION,
    name: config.name,
    description: 'Winamp classic skin',
    engine: 'html',
    entry: 'html/index.html',
    window: { width: 275, height: 116 + (images.eqmain ? 116 : 0) + (images.pledit ? 232 : 0) },
    source: { type: 'wsz', file: fileName, importer: WSZ_IMPORTER, importedAt: new Date().toISOString() },
  };

  try {
    files.set('preview.png', await renderPreview(bitmaps));
    manifest.preview = 'preview.png';
  } catch (err) {
    warnings.push(`no preview: ${(err as Error).message}`);
  }
  return { bytes: writeSkinPackage({ manifest, files }), manifest, warnings };
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `html { overflow: hidden; }
html, body { margin: 0; padding: 0; background: transparent; }
body { user-select: none; -webkit-user-select: none; cursor: default; }
#app { position: relative; width: 275px; }
#app div, #app canvas { position: absolute; background-repeat: no-repeat; image-rendering: pixelated; }
.win { left: 0; overflow: hidden; }
`;

// ───────────── text files ─────────────

export function parseViscolor(src: string | undefined): RGB[] {
  if (!src) return DEFAULT_VISCOLOR;
  const out: RGB[] = [];
  for (const line of src.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(line);
    if (m) out.push([+m[1], +m[2], +m[3]].map((v) => Math.min(255, v)) as RGB);
    if (out.length === 24) break;
  }
  return out.length >= 24 ? out : [...out, ...DEFAULT_VISCOLOR.slice(out.length)];
}

/** Reads an .ini-style file into section → key → value (all lower-case keys). */
function parseIni(src: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let section = '';
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, '').trim();
    if (!line || line.startsWith(';') || line.startsWith('//')) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      section = sec[1].trim().toLowerCase();
      out[section] ??= {};
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) (out[section] ??= {})[line.slice(0, eq).trim().toLowerCase()] = line.slice(eq + 1).trim();
  }
  return out;
}

const hexColor = (v: string | undefined, fallback: string) => {
  const m = /#?([0-9a-f]{6})/i.exec(v ?? '');
  return m ? `#${m[1].toLowerCase()}` : fallback;
};

export function parsePledit(src: string | undefined): WszConfig['pledit'] {
  if (!src) return DEFAULT_PLEDIT;
  const t = parseIni(src).text ?? {};
  return {
    normal: hexColor(t.normal, DEFAULT_PLEDIT.normal),
    current: hexColor(t.current, DEFAULT_PLEDIT.current),
    normalBg: hexColor(t.normalbg, DEFAULT_PLEDIT.normalBg),
    selectedBg: hexColor(t.selectedbg, DEFAULT_PLEDIT.selectedBg),
    font: (t.font ?? '').replace(/[^\w .-]/g, '').trim() || DEFAULT_PLEDIT.font,
  };
}

export function parseRegion(src: string | undefined): WszConfig['region'] {
  const out: WszConfig['region'] = {};
  if (!src) return out;
  for (const [section, kv] of Object.entries(parseIni(src))) {
    const counts = (kv.numpoints ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
    const nums = (kv.pointlist ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
    if (!counts.length || nums.some((n) => !Number.isFinite(n))) continue;
    const polys: [number, number][][] = [];
    let k = 0;
    for (const c of counts) {
      if (!(c > 0) || k + c * 2 > nums.length) break;
      const poly: [number, number][] = [];
      for (let i = 0; i < c; i++, k += 2) poly.push([nums[k], nums[k + 1]]);
      polys.push(poly);
    }
    if (polys.length) out[section] = polys;
  }
  return out;
}

// ───────────── preview ─────────────

async function renderPreview(bitmaps: Map<string, Bitmap>): Promise<Uint8Array> {
  const c = new OffscreenCanvas(275, 116);
  const g = c.getContext('2d')!;
  const sprite = (name: string, sx: number, sy: number, w: number, h: number, x: number, y: number) => {
    const b = bitmaps.get(name);
    if (!b || sx + w > b.width || sy + h > b.height) return;
    const tmp = new OffscreenCanvas(b.width, b.height);
    tmp.getContext('2d')!.putImageData(new ImageData(b.data, b.width, b.height), 0, 0);
    g.drawImage(tmp, sx, sy, w, h, x, y, w, h);
  };
  sprite('main', 0, 0, 275, 116, 0, 0);
  sprite('titlebar', 27, 0, 275, 14, 0, 0);
  sprite('cbuttons', 0, 0, 136, 18, 16, 88);
  sprite('cbuttons', 114, 0, 22, 16, 136, 89);
  sprite('posbar', 0, 0, 248, 10, 16, 72);
  sprite('volume', 0, 15 * 20, 68, 13, 107, 57);
  if (bitmaps.has('balance')) sprite('balance', 9, 0, 38, 13, 177, 57);
  else sprite('volume', 0, 0, 38, 13, 177, 57);
  sprite('shufrep', 28, 0, 47, 15, 164, 89);
  sprite('shufrep', 0, 0, 28, 15, 210, 89);
  sprite('shufrep', 0, 73, 23, 12, 219, 58);
  sprite('shufrep', 23, 73, 23, 12, 242, 58);
  sprite('monoster', 0, 0, 29, 12, 239, 41);
  sprite('monoster', 29, 12, 27, 12, 212, 41);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}

/** The runtime files this version writes, so packages imported by older versions run the current runtime. */
export const wszRuntimeFiles = (): [string, Uint8Array][] => [
  ['html/classic.js', textFile(runtimeSource)],
  ['html/style.css', textFile(STYLE)],
];
