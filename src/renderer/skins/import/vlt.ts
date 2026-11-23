// Imports a VLC skins2 theme (.vlt: a tar.gz, tar or zip with a theme.xml and its images and
// fonts) into the native .skinamp format, as an html-engine skin:
//   - every <Bitmap> and <SubBitmap> becomes its own PNG, with its alphacolor made transparent
//   - <Font> files are packaged and loaded with @font-face
//   - the <Window> trees, bitmaps, fonts and popup menus become html/config.js (window.VLT)
//   - html/vlc.js is the shared runtime (src/skin-runtimes/vlc.ts)
//   - preview.png is drawn from the first window's layout at its design size
// Nothing from the skin is executed: a theme is XML plus pictures and fonts.
import { gunzipSync, unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import { isTar, untar } from '../../../shared/tar';
import runtimeSource from '../../../skin-runtimes/vlc.ts?bundle';
import {
  bitmapFontMetrics, bool, DEFAULT_FONT, evalBool, readIniConstants, num, parsePoints, Bezier, Placement,
  type Box, type VltBitmap, type VltConfig, type VltFont, type VltMenuItem, type VltNode,
} from '../../../skin-runtimes/vlcCore';
import { decodeImage, type Bitmap } from '../wmp/resources';
import { decodeText, findFirst, parseWms, type WmsNode } from '../wmp/wmsParser';
import { encodePng, type ImportResult } from './wmz';

export const VLT_IMPORTER = 'skinamp-vlt@1';

/** VLC themes are well-formed XML: no tag is implicitly empty. */
const NO_LEAVES = /^$/;
/** VLC shows this window only in fullscreen; we use our own fullscreen controls. */
const FULLSCREEN_CONTROLLER = 'fullscreencontroller';

const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;
const THEME_TAG = /<theme[\s>]/i;

/** The archive's files (path → bytes), whatever the container. */
function unpack(bytes: Uint8Array, limit = Infinity): Record<string, Uint8Array> | null {
  try {
    if (isZip(bytes)) return unzipSync(bytes, { filter: (f) => f.originalSize <= limit || /\.xml$/i.test(f.name) });
    const raw = isGzip(bytes) ? gunzipSync(bytes) : bytes;
    return isTar(raw) ? untar(raw) : null;
  } catch {
    return null;
  }
}

const isThemeXml = (path: string, data: Uint8Array) => /\.xml$/i.test(path) && data.length < 4 << 20 && THEME_TAG.test(decodeText(data)) && /<window[\s>]/i.test(decodeText(data));

/** Is this a VLC skins2 theme? */
export function isVlt(bytes: Uint8Array): boolean {
  if (!isGzip(bytes) && !isZip(bytes) && !isTar(bytes)) return false;
  const files = unpack(bytes, 0);
  return !!files && Object.entries(files).some(([p, d]) => isThemeXml(p, d));
}

const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+/g, '/');

export async function importVlt(fileName: string, bytes: Uint8Array): Promise<ImportResult> {
  const raw = unpack(bytes);
  if (!raw) throw new Error('not a valid VLC skin archive (.vlt is a tar.gz, tar or zip)');
  const files = new Map<string, Uint8Array>();
  const lower = new Map<string, string>();
  for (const [p, d] of Object.entries(raw)) {
    const n = normPath(p);
    files.set(n, d);
    lower.set(n.toLowerCase(), n);
  }
  // theme.xml (VLC's name for it), else any XML that holds a theme; the shallowest wins.
  const byDepth = [...files.keys()].sort((a, b) => a.split('/').length - b.split('/').length);
  const themePath = byDepth.find((p) => /(^|\/)theme\.xml$/i.test(p)) ?? byDepth.find((p) => isThemeXml(p, files.get(p)!));
  if (!themePath) throw new Error('this archive has no theme.xml');
  const baseDir = themePath.includes('/') ? themePath.slice(0, themePath.lastIndexOf('/') + 1) : '';

  /** A file referenced by the theme (relative to theme.xml; case-insensitive, \ or /). */
  const find = (ref: string | undefined): Uint8Array | undefined => {
    if (!ref) return undefined;
    const r = normPath(ref);
    const exact = files.get(baseDir + r) ?? files.get(r);
    if (exact) return exact;
    const k = lower.get((baseDir + r).toLowerCase()) ?? lower.get(r.toLowerCase());
    if (k) return files.get(k);
    const base = r.split('/').pop()!.toLowerCase();
    const any = [...lower.keys()].find((p) => p.split('/').pop() === base);
    return any ? files.get(lower.get(any)!) : undefined;
  };

  const warnings: string[] = [];
  const doc = parseWms(decodeText(files.get(themePath)!), NO_LEAVES);
  const theme = findFirst(doc, 'THEME');
  if (!theme) throw new Error('theme.xml has no <Theme>');
  expandIncludes(theme, find, warnings, 0);

  const out = new Map<string, Uint8Array>();
  const config: VltConfig = { name: '', about: '', bitmaps: {}, fonts: {}, menus: {}, windows: [] };
  const decoded = new Map<string, Bitmap>(); // bitmap id → its pixels (frames stacked), for the preview
  const constants = new Map<string, string>(); // <IniFile> values, "<id>.<section>.<key>" lower-cased

  // Bitmaps and sub-bitmaps: one PNG each, alphacolor keyed out.
  let n = 0;
  const savePng = async (img: Bitmap | ImageData, id: string) => {
    const path = `img/${String(n++).padStart(3, '0')}-${id.replace(/[^a-z0-9]+/gi, '').slice(-24) || 'bmp'}.png`;
    out.set(`html/${path}`, await encodePng(img));
    return path;
  };
  for (const node of theme.children.filter((c) => c.tag === 'BITMAP')) {
    const a = node.attrs;
    if (!a.id) continue;
    const data = find(a.file);
    if (!data) {
      warnings.push(`missing image ${a.file}`);
      continue;
    }
    let img: Bitmap;
    try {
      img = keyOut(await decodeImage(a.file ?? a.id, data), a.alphacolor);
    } catch {
      warnings.push(`could not decode ${a.file}`);
      continue;
    }
    const add = async (id: string, b: Bitmap, attrs: Record<string, string>) => {
      const frames = Math.max(1, Math.floor(num(attrs.nbframes, 1)));
      config.bitmaps[id] = { url: await savePng(b, id), w: b.width, h: Math.floor(b.height / frames), frames, fps: num(attrs.fps, 0), loop: bool(attrs.loop) };
      decoded.set(id, b);
    };
    await add(a.id, img, a);
    for (const sub of node.children.filter((c) => c.tag === 'SUBBITMAP')) {
      const s = sub.attrs;
      if (!s.id) continue;
      await add(s.id, crop(img, num(s.x), num(s.y), num(s.width), num(s.height)), s);
    }
  }

  // Fonts: TrueType / OpenType files are packaged; bitmap fonts fall back to the default font.
  let fontN = 0;
  for (const node of theme.children) {
    const a = node.attrs;
    if (node.tag === 'FONT' && a.id) {
      const data = find(a.file);
      const size = num(a.size, 12);
      if (!data) {
        warnings.push(`missing font ${a.file}; using the default font`);
        config.fonts[a.id] = { ...DEFAULT_FONT, size };
        continue;
      }
      const ext = (a.file!.split('.').pop() ?? 'ttf').toLowerCase().replace(/[^a-z0-9]/g, '') || 'ttf';
      const url = `fonts/f${fontN}.${ext}`;
      out.set(`html/${url}`, data);
      config.fonts[a.id] = { family: `vlt-font-${fontN++}, ${DEFAULT_FONT.family}`, size, url };
    } else if (node.tag === 'BITMAPFONT' && a.id) {
      const data = find(a.file);
      const kind = (a.type ?? 'digits').toLowerCase() === 'text' ? 'text' : 'digits';
      let img: Bitmap | null = null;
      try {
        img = data ? await decodeImage(a.file ?? a.id, data) : null;
      } catch {
        img = null;
      }
      if (!img) {
        // VLC drops a bitmap font it can't load; a font list (font="a;b") then tries the next one.
        warnings.push(`could not load bitmap font ${a.file ?? a.id}`);
        continue;
      }
      const url = await savePng(img, `font${a.id}`);
      config.fonts[a.id] = { ...DEFAULT_FONT, size: bitmapFontMetrics(kind).height, bitmap: { url, kind } };
    } else if (node.tag === 'POPUPMENU' && a.id) {
      config.menus[a.id] = node.children.map((c): VltMenuItem => (c.tag === 'MENUSEPARATOR' ? { label: '-', action: 'none' } : { label: c.attrs.label ?? '', action: c.attrs.action ?? 'none' }));
    } else if (node.tag === 'INIFILE') {
      const data = find(a.file);
      if (!data || !a.id) {
        warnings.push(`missing IniFile ${a.file ?? ''}`);
        continue;
      }
      readIniConstants(a.id, decodeText(data), constants);
    }
  }

  // Windows (the fullscreen controller is VLC-specific: our fullscreen mode has its own controls).
  for (const w of theme.children.filter((c) => c.tag === 'WINDOW')) {
    if ((w.attrs.id ?? '').toLowerCase() === FULLSCREEN_CONTROLLER) continue;
    if (!w.children.some((c) => c.tag === 'LAYOUT')) continue;
    config.windows.push(toNode(w));
  }
  if (!config.windows.length) throw new Error('the theme has no window with a layout');
  resolveLists(config, constants);
  checkReferences(config, warnings);

  const info = theme.children.find((c) => c.tag === 'THEMEINFO')?.attrs ?? {};
  const name = info.name?.trim() || fileName.replace(/\.vlt$/i, '');
  config.name = name;
  config.about = [info.name, info.author && `by ${info.author}`, info.email, info.webpage].filter(Boolean).join('\n');

  // Static preview: the first initially visible window's first layout.
  const mainWin = config.windows.find((w) => bool(w.a.visible, true)) ?? config.windows[0];
  const mainLayout = mainWin.c!.find((c) => c.tag === 'LAYOUT')!;
  const preview = drawPreview(mainLayout, config, decoded);
  out.set('preview.png', await encodePng(preview));

  const fontCss = Object.values(config.fonts)
    .filter((f): f is VltFont & { url: string } => !!f.url)
    .map((f) => `@font-face { font-family: ${f.family.split(',')[0]}; src: url("${f.url}"); }`)
    .join('\n');
  out.set('html/config.js', textFile(`window.VLT = ${JSON.stringify(config)};\n`));
  out.set('html/vlc.js', textFile(runtimeSource));
  out.set('html/style.css', textFile(`${fontCss}\n${STYLE}`));
  out.set(
    'html/index.html',
    textFile(
      `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(name)}</title>` +
        `<link rel="stylesheet" href="style.css"></head>\n<body><script src="config.js"></script><script src="vlc.js"></script></body></html>\n`,
    ),
  );

  const manifest: SkinManifest = {
    format: SKIN_FORMAT_ID,
    formatVersion: SKIN_FORMAT_VERSION,
    name,
    ...(info.author?.trim() ? { author: info.author.trim() } : {}),
    description: info.webpage?.trim() ? `VLC skin (${info.webpage.trim()})` : 'VLC skin',
    engine: 'html',
    entry: 'html/index.html',
    window: { width: preview.width, height: preview.height },
    preview: 'preview.png',
    source: { type: 'vlt', file: fileName, importer: VLT_IMPORTER, importedAt: new Date().toISOString() },
  };
  return { bytes: writeSkinPackage({ manifest, files: out }), manifest, warnings };
}

/** Replaces <Include file="…"/> with the included file's elements (VLC allows nesting). */
function expandIncludes(node: WmsNode, find: (r: string) => Uint8Array | undefined, warnings: string[], depth: number): void {
  for (let i = 0; i < node.children.length; i++) {
    const c = node.children[i];
    if (c.tag !== 'INCLUDE') {
      if (c.children.length) expandIncludes(c, find, warnings, depth);
      continue;
    }
    const data = c.attrs.file ? find(c.attrs.file) : undefined;
    if (!data || depth > 8) {
      warnings.push(`missing include ${c.attrs.file}`);
      node.children.splice(i--, 1);
      continue;
    }
    const inc = parseWms(decodeText(data), NO_LEAVES);
    const root = findFirst(inc, 'THEME') ?? inc;
    expandIncludes(root, find, warnings, depth + 1);
    root.children.forEach((k) => (k.parent = node));
    node.children.splice(i, 1, ...root.children);
    i += root.children.length - 1;
  }
}

function toNode(n: WmsNode): VltNode {
  const node: VltNode = { tag: n.tag, a: { ...n.attrs } };
  if (n.children.length) node.c = n.children.map(toNode);
  return node;
}

/** Colour "#RRGGBB" → pixels of exactly that colour become transparent. */
function keyOut(b: Bitmap, color: string | undefined): Bitmap {
  const m = /^#?([0-9a-f]{6})$/i.exec((color ?? '').trim());
  if (!m) return b;
  const v = parseInt(m[1], 16);
  const [r, g, bl] = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  const d = new Uint8ClampedArray(b.data);
  for (let i = 0; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === bl) d[i + 3] = 0;
  return { ...b, data: d };
}

function crop(b: Bitmap, x: number, y: number, w: number, h: number): Bitmap {
  w = Math.max(1, Math.floor(w));
  h = Math.max(1, Math.floor(h));
  const d = new Uint8ClampedArray(w * h * 4);
  for (let row = 0; row < h; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= b.height) continue;
    const x0 = Math.max(0, x);
    const x1 = Math.min(b.width, x + w);
    if (x1 > x0) d.set(b.data.subarray((sy * b.width + x0) * 4, (sy * b.width + x1) * 4), (row * w + (x0 - x)) * 4);
  }
  return { name: b.name, width: w, height: h, data: d };
}

const IMAGE_ATTRS: Record<string, string[]> = {
  IMAGE: ['image'], BUTTON: ['up', 'down', 'over'], CHECKBOX: ['up1', 'down1', 'over1', 'up2', 'down2', 'over2'],
  SLIDER: ['up', 'down', 'over'], SLIDERBACKGROUND: ['image'], RADIALSLIDER: ['sequence'],
  PLAYLIST: ['bgimage'], PLAYTREE: ['bgimage', 'itemimage', 'openimage', 'closedimage'],
};

/**
 * Image and font attributes may list fallbacks, "a;b" (VLC's Winamp 2 theme uses them for
 * images some skins lack): each becomes the first id the theme defines.
 */
function resolveLists(cfg: VltConfig, constants: Map<string, string>): void {
  const walk = (n: VltNode) => {
    // Colours may name an <IniFile> constant (VLC's Builder::getColor looks them up first).
    for (const [k, v] of Object.entries(n.a)) {
      if (/color[12]?$/.test(k)) n.a[k] = constants.get(v.trim().toLowerCase()) ?? v;
    }
    for (const attr of [...(IMAGE_ATTRS[n.tag] ?? []), 'font']) {
      const v = n.a[attr];
      if (!v?.includes(';')) continue;
      const ids = v.split(';').map((s) => s.trim()).filter(Boolean);
      const pool: Record<string, unknown> = attr === 'font' ? cfg.fonts : cfg.bitmaps;
      n.a[attr] = ids.find((id) => id in pool) ?? ids[0] ?? 'none';
    }
    n.c?.forEach(walk);
  };
  cfg.windows.forEach(walk);
}

/** Warns once about each bitmap or font the windows use but the theme does not define. */
function checkReferences(cfg: VltConfig, warnings: string[]): void {
  const missing = new Set<string>();
  const walk = (n: VltNode) => {
    for (const attr of IMAGE_ATTRS[n.tag] ?? []) {
      const id = n.a[attr];
      if (id && id !== 'none' && !cfg.bitmaps[id]) missing.add(`image "${id}"`);
    }
    const font = n.a.font;
    const known = (font ?? '').split(';').some((f) => f.trim() === 'defaultfont' || !!cfg.fonts[f.trim()]);
    if (font && !known && (n.tag === 'TEXT' || n.tag === 'PLAYLIST' || n.tag === 'PLAYTREE')) missing.add(`font "${font}"`);
    n.c?.forEach(walk);
  };
  cfg.windows.forEach(walk);
  if (missing.size) warnings.push(`undefined ${[...missing].slice(0, 12).join(', ')}${missing.size > 12 ? '…' : ''}`);
}

// ───────────── static preview ─────────────

/** Draws a layout at its design size, as the stopped player would show it. */
function drawPreview(layout: VltNode, cfg: VltConfig, bitmaps: Map<string, Bitmap>): ImageData {
  const W = Math.max(1, num(layout.a.width));
  const H = Math.max(1, num(layout.a.height));
  const out = new ImageData(W, H);
  const visibleWindows = new Set(cfg.windows.filter((w) => bool(w.a.visible, true)).map((w) => w.a.id));
  const lookup = (name: string) => {
    const n = name.toLowerCase();
    if (n === 'vlc.isstopped') return true;
    if (n.endsWith('.isvisible')) return visibleWindows.has(name.slice(0, -'.isvisible'.length));
    if (n.endsWith('.isactive')) return true;
    return false;
  };
  const blit = (id: string | undefined, r: Box, mode: 'mosaic' | 'scale' = 'mosaic') => {
    const b = id && id !== 'none' ? bitmaps.get(id) : undefined;
    const meta = id ? cfg.bitmaps[id] : undefined;
    if (!b || !meta || r.width <= 0 || r.height <= 0) return;
    for (let y = 0; y < r.height; y++) {
      const oy = r.top + y;
      if (oy < 0 || oy >= H) continue;
      const sy = mode === 'scale' ? Math.floor((y * meta.h) / r.height) : y % meta.h;
      for (let x = 0; x < r.width; x++) {
        const ox = r.left + x;
        if (ox < 0 || ox >= W) continue;
        const sx = mode === 'scale' ? Math.floor((x * meta.w) / r.width) : x % meta.w;
        const si = (sy * b.width + sx) * 4;
        const a = b.data[si + 3] / 255;
        if (!a) continue;
        const di = (oy * W + ox) * 4;
        for (let c = 0; c < 3; c++) out.data[di + c] = b.data[si + c] * a + out.data[di + c] * (1 - a);
        out.data[di + 3] = Math.max(out.data[di + 3], b.data[si + 3]);
      }
    }
  };
  const size = (id: string | undefined) => (id && cfg.bitmaps[id] ? cfg.bitmaps[id] : { w: 0, h: 0 });

  const walk = (nodes: VltNode[] | undefined, box: Box, ox: number, oy: number) => {
    for (const n of nodes ?? []) {
      const a = n.a;
      if (n.tag === 'GROUP') {
        walk(n.c, box, ox + num(a.x), oy + num(a.y));
        continue;
      }
      if (!evalBool(a.visible, lookup)) continue;
      const x = ox + num(a.x);
      const y = oy + num(a.y);
      let w = num(a.width, -1);
      let h = num(a.height, -1);
      const img = a.image ?? a.up ?? a.up1 ?? a.sequence;
      if (n.tag === 'SLIDER' && (w < 0 || h < 0)) {
        const curve = new Bezier(parsePoints(a.points));
        if (w < 0) w = curve.width;
        if (h < 0) h = curve.height;
      }
      if (w < 0) w = size(img).w;
      if (h < 0) h = n.tag === 'TEXT' ? (cfg.fonts[a.font ?? '']?.size ?? 12) + 2 : size(img).h;
      const r = Placement.make(a.lefttop, a.rightbottom, x, y, w, h, box, bool(a.xkeepratio), bool(a.ykeepratio)).resolve(box);
      switch (n.tag) {
        case 'PANEL':
          walk(n.c, r, 0, 0);
          break;
        case 'IMAGE':
          blit(a.image, r, a.resize === 'scale' || a.resize === 'scale2' ? 'scale' : 'mosaic');
          break;
        case 'BUTTON':
          blit(a.up, { ...r, width: size(a.up).w, height: size(a.up).h });
          break;
        case 'CHECKBOX': {
          const id = evalBool(a.state, lookup, false) ? a.up2 : a.up1;
          blit(id, { ...r, width: size(id).w, height: size(id).h });
          break;
        }
        case 'RADIALSLIDER':
          blit(a.sequence, { ...r, width: size(a.sequence).w, height: Math.floor(size(a.sequence).h / Math.max(1, num(a.nbimages, 1))) });
          break;
        case 'SLIDER': {
          const bg = n.c?.find((c) => c.tag === 'SLIDERBACKGROUND');
          if (bg) {
            const s = size(bg.a.image);
            const fw = Math.floor((s.w + num(bg.a.padhoriz)) / Math.max(1, num(bg.a.nbhoriz, 1)) - num(bg.a.padhoriz));
            const fh = Math.floor((s.h + num(bg.a.padvert)) / Math.max(1, num(bg.a.nbvert, 1)) - num(bg.a.padvert));
            blit(bg.a.image, { left: r.left, top: r.top, width: fw, height: fh });
          }
          const curve = new Bezier(parsePoints(a.points));
          const [cx, cy] = curve.at(0);
          const c = size(a.up);
          blit(a.up, { left: Math.round(r.left + cx - c.w / 2), top: Math.round(r.top + cy - c.h / 2), width: c.w, height: c.h });
          break;
        }
        case 'PLAYLIST':
        case 'PLAYTREE':
          if (a.bgimage && a.bgimage !== 'none') blit(a.bgimage, r);
          break;
      }
    }
  };
  walk(layout.c, { left: 0, top: 0, width: W, height: H }, 0, 0);
  return out;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `html { overflow: hidden; }
html, body { margin: 0; padding: 0; background: transparent; }
body { user-select: none; -webkit-user-select: none; cursor: default; }
.vlt-win, .vlt-panel { position: absolute; pointer-events: none; }
.vlt-c { position: absolute; display: block; }
.vlt-text { white-space: pre; overflow: hidden; line-height: 1.15; }
.vlt-text > span { display: inline-block; }
.vlt-list { overflow: hidden; }
.vlt-list > div { white-space: pre; overflow: hidden; text-overflow: ellipsis; padding: 0 2px; }
.vlt-menu { position: fixed; z-index: 10000; background: #f4f4f4; color: #111; border: 1px solid #888; font: 12px Arial, sans-serif; padding: 2px 0; box-shadow: 2px 2px 6px rgba(0,0,0,.35); }
.vlt-menu > div { padding: 3px 18px; white-space: nowrap; }
.vlt-menu > div:hover { background: #3a6ea5; color: #fff; }
.vlt-menu > hr { border: 0; border-top: 1px solid #bbb; margin: 2px 0; }
`;
