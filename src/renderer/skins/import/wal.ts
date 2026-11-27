// Imports a Winamp 3 / 5 "modern" skin (.wal: a zip with skin.xml, more XML pulled in by
// <include>, images, fonts and compiled MAKI scripts) into the native .skinamp format, as an
// html-engine skin:
//   - <include>s are expanded (paths relative to the including file) into one element tree
//   - every image file an <elements> entry uses is packaged once, as PNG (BMPs: magenta keyed out)
//   - <bitmap>, <bitmapfont>, <color> and <truetypefont> become tables in html/config.js (window.WAL)
//   - .maki scripts are packaged as they are (html/maki/*); the runtime interprets the bytecode
//     in the skin sandbox (src/skin-runtimes/wal/makiVm.ts), nothing is run at import
//   - html/modern.js is the shared runtime (src/skin-runtimes/winampModern.ts)
//   - preview.png is the skin's own screenshot when it has one
import { unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import type { WalConfig, WalNode } from '../../../skin-runtimes/wal/config';
import runtimeSource from '../../../skin-runtimes/winampModern.ts?bundle';
import { decodeImage, type Bitmap } from '../wmp/resources';
import { decodeText, parseWms, type WmsNode } from '../wmp/wmsParser';
import { encodePng, type ImportResult } from './wmz';

export const WAL_IMPORTER = 'skinamp-wal@1';

/** Skin XML is well-formed: no tag is implicitly empty. */
const NO_LEAVES = /^$/;
const ROOT_TAG = /<(winampabstractionlayer|wasabixml)[\s>]/i;
const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;
const normPath = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '').replace(/\/+/g, '/');
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');

/** Collapses "a/b/../c" to "a/c". */
function resolvePath(p: string): string {
  const out: string[] = [];
  for (const part of normPath(p).split('/')) {
    if (part === '..') out.pop();
    else if (part !== '.' && part !== '') out.push(part);
  }
  return out.join('/');
}

function skinXmlPath(names: string[]): string | undefined {
  return names
    .filter((n) => /(^|\/)skin\.xml$/i.test(normPath(n)))
    .sort((a, b) => normPath(a).split('/').length - normPath(b).split('/').length)[0];
}

/** Is this a zip holding a modern skin's skin.xml? */
export function isWal(bytes: Uint8Array): boolean {
  if (!isZip(bytes)) return false;
  try {
    let found = false;
    const files = unzipSync(bytes, { filter: (f) => /(^|[\\/])skin\.xml$/i.test(f.name) && f.originalSize < 4 << 20 });
    for (const data of Object.values(files)) if (ROOT_TAG.test(decodeText(data).slice(0, 4096))) found = true;
    return found;
  } catch {
    return false;
  }
}

const num = (v: string | undefined, d = 0) => {
  const n = Number(v);
  return v != null && v.trim() !== '' && Number.isFinite(n) ? n : d;
};

/** The text inside the first <tag>…</tag> of skin.xml's <skininfo>. */
function infoText(xml: string, tag: string): string {
  const info = /<skininfo[\s>]([\s\S]*?)<\/skininfo>/i.exec(xml)?.[1] ?? '';
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(info);
  return (m?.[1] ?? '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/\s+/g, ' ').trim();
}

export async function importWal(fileName: string, bytes: Uint8Array): Promise<ImportResult> {
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(bytes);
  } catch {
    throw new Error('not a valid .wal (it should be a zip)');
  }
  const files = new Map<string, Uint8Array>();
  const lower = new Map<string, string>();
  for (const [p, d] of Object.entries(raw)) {
    const n = normPath(p);
    if (n.endsWith('/')) continue;
    files.set(n, d);
    lower.set(n.toLowerCase(), n);
  }
  const skinXml = skinXmlPath([...files.keys()]);
  if (!skinXml) throw new Error('this archive has no skin.xml');
  const base = dirOf(skinXml);
  const warnings: string[] = [];

  /**
   * A file of the skin, case-insensitive. Includes are relative to the including file's folder
   * (`dir`); images, fonts and scripts to the skin's root, then to `dir`.
   */
  const find = (ref: string | undefined, dir = '', include = false): string | undefined => {
    if (!ref) return undefined;
    for (const cand of include ? [dir + ref, base + ref] : [base + ref, dir + ref, ref]) {
      const r = resolvePath(cand);
      if (files.has(r)) return r;
      const k = lower.get(r.toLowerCase());
      if (k) return k;
    }
    return undefined;
  };

  // ── XML: skin.xml with its includes spliced in ──
  const toNode = (n: WmsNode): WalNode => {
    const node: WalNode = { t: n.tag.toLowerCase(), a: { ...n.attrs } };
    if (n.children.length) node.c = n.children.map(toNode);
    return node;
  };
  const skipped = new Set<string>();
  const expand = (nodes: WmsNode[], dir: string, depth: number): WalNode[] => {
    const out: WalNode[] = [];
    for (const n of nodes) {
      if (n.tag === 'INCLUDE') {
        const ref = n.attrs.file ?? '';
        const path = /@[a-z]+@/i.test(ref) ? undefined : find(ref, dir, true);
        if (!path || depth > 16) {
          skipped.add(ref);
          continue;
        }
        const doc = parseWms(decodeText(files.get(path)!), NO_LEAVES);
        // An included file may have its own root element (<WasabiXML>, <WinampAbstractionLayer>).
        const kids = doc.children.flatMap((k) => (/^(WASABIXML|WINAMPABSTRACTIONLAYER)$/.test(k.tag) ? k.children : [k]));
        out.push(...expand(kids, dirOf(path), depth + 1));
        continue;
      }
      const node = toNode({ ...n, children: [] });
      node.a['#dir'] = dir;
      if (n.children.length) node.c = expand(n.children, dir, depth);
      out.push(node);
    }
    return out;
  };
  const xmlText = decodeText(files.get(skinXml)!);
  const doc = parseWms(xmlText, NO_LEAVES);
  const top = doc.children.find((k) => /^(WASABIXML|WINAMPABSTRACTIONLAYER)$/.test(k.tag));
  if (!top) throw new Error('skin.xml has no <WasabiXML> or <WinampAbstractionLayer>');
  const tree = expand(top.children, base, 0);
  if (skipped.size) warnings.push(`includes not in the skin (Winamp's default skin or missing): ${[...skipped].slice(0, 10).join(', ')}`);

  // ── elements ──
  const out = new Map<string, Uint8Array>();
  const config: WalConfig = { name: '', about: '', bitmaps: {}, fonts: {}, colors: {}, scripts: {}, root: [] };
  if (skipped.size) config.missingIncludes = [...skipped];
  const images = new Map<string, { url: string; bmp: Bitmap } | null>();
  const byUrl = new Map<string, Bitmap>();
  let imgN = 0;
  const loadImage = async (path: string) => {
    if (images.has(path)) return images.get(path)!;
    let entry: { url: string; bmp: Bitmap } | null = null;
    try {
      const data = files.get(path)!;
      let bmp = await decodeImage(path, data);
      const isPng = data[0] === 0x89 && data[1] === 0x50;
      if (!isPng) {
        // Wasabi draws pure magenta in images without alpha as transparent.
        const d = new Uint8ClampedArray(bmp.data);
        for (let i = 0; i < d.length; i += 4) if (d[i] === 255 && d[i + 1] === 0 && d[i + 2] === 255) d[i + 3] = 0;
        bmp = { ...bmp, data: d };
      }
      const name = path.split('/').pop()!.replace(/\.[^.]*$/, '').replace(/[^a-z0-9_-]+/gi, '').slice(0, 32) || 'img';
      const url = `img/${String(imgN++).padStart(3, '0')}-${name}.png`;
      out.set(`html/${url}`, isPng ? data : await encodePng(bmp));
      entry = { url, bmp };
      byUrl.set(url, bmp);
    } catch {
      warnings.push(`could not decode ${path}`);
    }
    images.set(path, entry);
    return entry;
  };

  const elements: WalNode[] = [];
  const takeElements = (nodes: WalNode[]): WalNode[] =>
    nodes.filter((n) => {
      if (n.t === 'elements') {
        elements.push(...(n.c ?? []));
        return false;
      }
      if (n.c) n.c = takeElements(n.c);
      return true;
    });
  config.root = takeElements(tree);

  const fontFaces: string[] = [];
  let fontN = 0;
  const fontsLater: WalNode[] = [];
  const aliases: [string, string][] = [];
  for (const el of elements) {
    const a = el.a;
    const id = (a.id ?? '').toLowerCase();
    if (!id) continue;
    const dir = a['#dir'] ?? base;
    if (el.t === 'bitmap') {
      const path = find(a.file, dir);
      const img = path ? await loadImage(path) : null;
      if (!img) {
        if (a.file) warnings.push(`missing image ${a.file}`);
        continue;
      }
      const { width: iw, height: ih } = img.bmp;
      const x = num(a.x);
      const y = num(a.y);
      config.bitmaps[id] = {
        url: img.url, x, y, w: a.w != null ? num(a.w) : iw - x, h: a.h != null ? num(a.h) : ih - y, iw, ih,
        ...(a.gammagroup ? { gammagroup: a.gammagroup } : {}),
      };
    } else if (el.t === 'bitmapfont') {
      fontsLater.push(el);
    } else if (el.t === 'truetypefont') {
      const path = find(a.file, dir);
      if (!path) {
        warnings.push(`missing font ${a.file}`);
        continue;
      }
      const ext = (path.split('.').pop() ?? 'ttf').toLowerCase().replace(/[^a-z0-9]/g, '') || 'ttf';
      const url = `fonts/f${fontN}.${ext}`;
      out.set(`html/${url}`, files.get(path)!);
      const family = `wal-font-${fontN++}`;
      fontFaces.push(`@font-face { font-family: ${family}; src: url("${url}"); }`);
      config.fonts[id] = { kind: 'ttf', family };
    } else if (el.t === 'color') {
      config.colors[id] = { value: a.value ?? '0,0,0', ...(a.gammagroup ? { gammagroup: a.gammagroup } : {}) };
    } else if (el.t === 'elementalias') {
      if (a.target) aliases.push([id, a.target.toLowerCase()]);
    }
  }
  // Bitmap fonts: `file` is an image, or the id of a <bitmap>.
  for (const el of fontsLater) {
    const a = el.a;
    const id = a.id!.toLowerCase();
    let bitmap = (a.file ?? '').toLowerCase();
    if (!config.bitmaps[bitmap]) {
      const path = find(a.file, a['#dir'] ?? base);
      const img = path ? await loadImage(path) : null;
      if (!img) {
        warnings.push(`missing bitmap font ${a.file}`);
        continue;
      }
      bitmap = `#font:${id}`;
      config.bitmaps[bitmap] = { url: img.url, x: 0, y: 0, w: img.bmp.width, h: img.bmp.height, iw: img.bmp.width, ih: img.bmp.height };
    }
    const font = { kind: 'bitmap' as const, bitmap, cw: num(a.charwidth, 8), ch: num(a.charheight, 8), hs: num(a.hspacing), vs: num(a.vspacing) };
    const b = config.bitmaps[bitmap];
    const pix = byUrl.get(b.url);
    // Number fonts (numfont.png) have only the digits row, drawn as their first row.
    if (pix && !rowHasInk(pix, b.x, b.y + font.ch, b.w, Math.min(font.ch, b.h - font.ch))) config.fonts[id] = { ...font, digits: true };
    else config.fonts[id] = font;
  }
  for (const [id, target] of aliases) {
    if (config.bitmaps[target] && !config.bitmaps[id]) config.bitmaps[id] = config.bitmaps[target];
  }

  // ── scripts ──
  let makiN = 0;
  const walkScripts = (nodes: WalNode[]) => {
    for (const n of nodes) {
      if (n.t === 'script' && n.a.file) {
        const path = find(n.a.file, n.a['#dir'] ?? base) ?? find(n.a.file.replace(/^\.\.\/[^/]+\//, ''), base);
        if (!path) {
          warnings.push(`missing script ${n.a.file}`);
        } else {
          const key = path.slice(base.length).toLowerCase();
          if (!config.scripts[key]) {
            const url = `maki/s${makiN++}.maki`;
            out.set(`html/${url}`, files.get(path)!);
            config.scripts[key] = url;
          }
          n.a.file = key;
        }
      }
      if (n.c) walkScripts(n.c);
    }
  };
  walkScripts(config.root);
  // The folder each element came from isn't needed at run time.
  const strip = (nodes: WalNode[]) => nodes.forEach((n) => {
    delete n.a['#dir'];
    if (n.c) strip(n.c);
  });
  strip(config.root);

  // The skin's own text files, for scripts' File / XmlDoc (capped: they're usually a few kB).
  let textBytes = 0;
  let textN = 0;
  for (const [path, data] of files) {
    if (!path.startsWith(base) || !/\.(xml|txt|ini)$/i.test(path) || textBytes + data.length > 2 << 20) continue;
    const url = `files/t${textN++}.${path.split('.').pop()!.toLowerCase()}`;
    out.set(`html/${url}`, data);
    (config.files ??= {})[path.slice(base.length).toLowerCase()] = url;
    textBytes += data.length;
  }

  const name = infoText(xmlText, 'name') || fileName.replace(/\.(wal|zip)$/i, '');
  const author = infoText(xmlText, 'author');
  config.name = name;
  config.about = [name, author && `by ${author}`, infoText(xmlText, 'comment'), infoText(xmlText, 'homepage')].filter(Boolean).join('\n');

  // Preview: the skin's screenshot (most skins ship one).
  const shotRef = infoText(xmlText, 'screenshot');
  const shot = (shotRef && find(shotRef)) || find('screenshot.png');
  let size = { width: 275, height: 116 };
  if (shot) {
    try {
      const bmp = await decodeImage(shot, files.get(shot)!);
      out.set('preview.png', await encodePng(bmp));
      size = { width: bmp.width, height: bmp.height };
    } catch {
      warnings.push('could not read the screenshot for the preview');
    }
  }

  out.set('html/config.js', textFile(`window.WAL = ${JSON.stringify(config)};\n`));
  out.set('html/modern.js', textFile(runtimeSource));
  // The rest of the styling comes with the runtime (modern.js), so it updates with it.
  out.set('html/style.css', textFile(`${fontFaces.join('\n')}\n`));
  const readme = [...files.keys()].find((p) => p.startsWith(base) && /\.txt$/i.test(p) && !p.slice(base.length).includes('/'));
  if (readme) out.set('readme.txt', files.get(readme)!);
  out.set(
    'html/index.html',
    textFile(
      `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(name)}</title>` +
        `<link rel="stylesheet" href="style.css"></head>\n<body><script src="config.js"></script><script src="modern.js"></script></body></html>\n`,
    ),
  );

  const manifest: SkinManifest = {
    format: SKIN_FORMAT_ID,
    formatVersion: SKIN_FORMAT_VERSION,
    name,
    ...(author ? { author } : {}),
    description: 'Winamp modern skin',
    engine: 'html',
    entry: 'html/index.html',
    window: size,
    ...(out.has('preview.png') ? { preview: 'preview.png' } : {}),
    source: { type: 'wal', file: fileName, importer: WAL_IMPORTER, importedAt: new Date().toISOString() },
  };
  return { bytes: writeSkinPackage({ manifest, files: out }), manifest, warnings };
}

/**
 * Does this rectangle hold glyphs? With transparency: any visible pixel. Opaque images: more
 * than one colour (glyphs on a flat background).
 */
function rowHasInk(b: Bitmap, x: number, y: number, w: number, h: number): boolean {
  if (h <= 0 || w <= 0) return false;
  let transparent = false;
  for (let i = 3; i < b.data.length && !transparent; i += 4) transparent = b.data[i] < 255;
  let first = -1;
  for (let yy = y; yy < Math.min(b.height, y + h); yy++) {
    for (let xx = x; xx < Math.min(b.width, x + w); xx++) {
      const i = (yy * b.width + xx) * 4;
      if (b.data[i + 3] === 0) continue;
      if (transparent) return true;
      const v = (b.data[i] << 16) | (b.data[i + 1] << 8) | b.data[i + 2];
      if (first < 0) first = v;
      else if (v !== first) return true;
    }
  }
  return false;
}

/** The runtime files every imported .wal carries (refreshed on load, see runtimes.ts). */
export const walRuntimeFiles = (): [string, Uint8Array][] => [['html/modern.js', textFile(runtimeSource)]];

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

