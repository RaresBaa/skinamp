// Imports a K-Jöfol skin (.kjofol or .zip: bitmaps plus an .rc text file) into the native
// .skinamp format, as an html-engine skin:
//   - the .rc file's control lines become html/config.js (window.KJ, see KjConfig)
//   - bitmaps become PNGs; pure magenta (255, 0, 255) becomes transparent, which also
//     shapes the window
//   - every control's pressed image is cropped to the control, so the runtime only shows
//     or hides it
//   - html/kjofol.js is the shared runtime (src/skin-runtimes/kjofol.ts)
// Nothing from the skin is executed: it is only pictures and coordinates.
//
// .rc lines look like `Key value…`, e.g. `PlayButton 10 20 40 35 BUTTON1 #Play# play2.bmp`.
// The parser is tolerant: a control's first four numbers are its x1 y1 x2 y2, the last
// image file name is its pressed image and `#…#` is its tooltip, wherever they appear.
import { unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import type { KjButton, KjConfig, Rect } from '../../../skin-runtimes/kjofol';
import runtimeSource from '../../../skin-runtimes/kjofol.ts?bundle';
import { decodeImage, type Bitmap } from '../wmp/resources';
import { decodeText } from '../wmp/wmsParser';
import { baseName, parseRc, type RcLine } from './kjofolRc';
import { encodePng, type ImportResult } from './wmz';

export const KJOFOL_IMPORTER = 'skinamp-kjofol@1';

/** .rc button key (without "button") → runtime action. Unknown buttons keep their own name. */
const BUTTON_ACTIONS: Record<string, string> = {
  play: 'play', pause: 'pause', stop: 'stop', nextsong: 'next', next: 'next', previoussong: 'previous', previous: 'previous',
  prevsong: 'previous', openfile: 'open', open: 'open', minimize: 'minimize', close: 'close', exit: 'close',
  repeat: 'repeat', loop: 'repeat', shuffle: 'shuffle', random: 'shuffle', mute: 'mute', about: 'about',
  volumeup: 'volumeup', volumedown: 'volumedown', menu: 'menu', options: 'menu',
};

/** Does this zip hold a K-Jöfol .rc file? */
export function isKjofol(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  try {
    const rcs = unzipSync(bytes, { filter: (f) => /\.rc$/i.test(f.name) && f.originalSize < 256 * 1024 });
    return Object.values(rcs).some((b) => parseRc(decodeText(b)).has('backgroundimage'));
  } catch {
    return false;
  }
}

/** Magenta (and near-magenta, from lossy editors) becomes transparent. */
function keyOutMagenta(b: Bitmap): Bitmap {
  const d = new Uint8ClampedArray(b.data);
  for (let i = 0; i < d.length; i += 4) if (d[i] >= 250 && d[i + 1] <= 8 && d[i + 2] >= 250) d[i + 3] = 0;
  return { ...b, data: d };
}

function crop(b: Bitmap, [x, y, w, h]: Rect): ImageData | null {
  if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > b.width || y + h > b.height) return null;
  const out = new ImageData(w, h);
  for (let row = 0; row < h; row++) {
    const s = ((y + row) * b.width + x) * 4;
    out.data.set(b.data.subarray(s, s + w * 4), row * w * 4);
  }
  return out;
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('')}`;

/** The glyph colour of a font bitmap: its most common opaque colour other than the background. */
function fontColor(b: Bitmap): string | undefined {
  const counts = new Map<number, number>();
  const d = b.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const c = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const bgColor = d[3] === 0 ? -1 : (d[0] << 16) | (d[1] << 8) | d[2];
  let best = -1;
  let n = 0;
  for (const [c, k] of counts) if (c !== bgColor && k > n) [best, n] = [c, k];
  return best < 0 ? undefined : hex(best >> 16, (best >> 8) & 255, best & 255);
}

export async function importKjofol(fileName: string, zip: Uint8Array): Promise<ImportResult> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(zip);
  } catch (err) {
    throw new Error(`not a valid K-Jöfol archive (${(err as Error).message})`);
  }
  // Index by lower-case base name, preferring the shallowest copy.
  const byBase = new Map<string, Uint8Array>();
  for (const p of Object.keys(entries).sort((a, b) => a.split('/').length - b.split('/').length)) {
    if (p.endsWith('/')) continue;
    const base = baseName(p);
    if (!byBase.has(base)) byBase.set(base, entries[p]);
  }

  // The main .rc: has a background and isn't another .rc's dock / window-shade mode.
  const rcs = [...byBase.keys()].filter((k) => k.endsWith('.rc')).map((k) => ({ name: k, rc: parseRc(decodeText(byBase.get(k)!)) }));
  const modes = new Set(rcs.flatMap(({ rc }) => ['dockmodercfile', 'winshademodercfile'].map((k) => rc.get(k)?.rest && baseName(rc.get(k)!.rest.trim()))));
  const main = rcs.find(({ name, rc }) => rc.has('backgroundimage') && !modes.has(name)) ?? rcs.find(({ rc }) => rc.has('backgroundimage'));
  if (!main) throw new Error('no K-Jöfol .rc file with a BackgroundImage');
  const rc = main.rc;

  const warnings: string[] = [];
  const files = new Map<string, Uint8Array>();
  const decoded = new Map<string, Bitmap | null>();
  const bitmap = async (name: string | undefined): Promise<Bitmap | null> => {
    if (!name) return null;
    if (decoded.has(name)) return decoded.get(name)!;
    let b: Bitmap | null = null;
    const bytes = byBase.get(name);
    if (!bytes) warnings.push(`missing ${name}`);
    else {
      try {
        b = keyOutMagenta(await decodeImage(name, bytes));
      } catch {
        warnings.push(`could not decode ${name}`);
      }
    }
    decoded.set(name, b);
    return b;
  };
  let n = 0;
  const save = async (img: Bitmap | ImageData, hint: string): Promise<string> => {
    const path = `img/${String(n++).padStart(2, '0')}-${hint.replace(/[^a-z0-9]+/gi, '').slice(0, 24) || 'img'}.png`;
    files.set(`html/${path}`, await encodePng(img));
    return path;
  };

  const bg = await bitmap(rc.get('backgroundimage')!.files[0]);
  if (!bg) throw new Error('the background image could not be read');
  const W = bg.width;
  const H = bg.height;
  const rectOf = (l: RcLine | undefined): Rect | undefined => {
    if (!l || l.nums.length < 4) return undefined;
    const [x1, y1, x2, y2] = l.nums;
    const x = Math.max(0, Math.min(x1, x2));
    const y = Math.max(0, Math.min(y1, y2));
    const r: Rect = [x, y, Math.min(W, Math.max(x1, x2)) - x, Math.min(H, Math.max(y1, y2)) - y];
    return r[2] > 0 && r[3] > 0 ? r : undefined;
  };
  /** An image for a control: cropped from a full-size bitmap, or used whole if it is the control's size. */
  const controlImage = async (file: string | undefined, r: Rect, hint: string): Promise<string | undefined> => {
    const b = await bitmap(file);
    if (!b) return undefined;
    const img = b.width === r[2] && b.height === r[3] ? b : crop(b, r);
    if (!img) {
      warnings.push(`${file} does not cover ${hint}`);
      return undefined;
    }
    return save(img, hint);
  };

  const name = fileName.replace(/\.(kjofol|zip)$/i, '');
  const config: KjConfig = {
    name,
    width: W,
    height: H,
    background: await save(bg, 'background'),
    about: (rc.get('about')?.rest ?? '').replace(/\s+/g, ' ').trim(),
    buttons: [],
  };
  const color = (l: RcLine | undefined, fallback: string) => (l && l.nums.length >= 3 ? hex(l.nums[0], l.nums[1], l.nums[2]) : fallback);

  // Buttons.
  const unsupported: string[] = [];
  for (const [key, line] of rc) {
    if (!key.endsWith('button') || key === 'volumecontrolbutton') continue;
    const r = rectOf(line);
    if (!r) continue;
    const id = key.slice(0, -'button'.length);
    const action = BUTTON_ACTIONS[id] ?? id;
    if (!BUTTON_ACTIONS[id]) unsupported.push(line.key);
    const b: KjButton = { action, rect: r, tip: line.tip };
    const pressed = line.files.at(-1);
    if (pressed) b.pressed = await controlImage(pressed, r, id);
    config.buttons.push(b);
  }
  if (unsupported.length) warnings.push(`buttons without a player action: ${unsupported.join(', ')}`);

  // Seek bar.
  const seekRect = rectOf(rc.get('seekregion'));
  if (seekRect) config.seek = { rect: seekRect, image: await controlImage(rc.get('seekimage')?.files[0], seekRect, 'seek') };

  // Volume: a strip of knob frames, or a bar.
  const volRect = rectOf(rc.get('volumecontrolbutton'));
  if (volRect) {
    config.volume = { rect: volRect };
    const file = rc.get('volumecontrolimage')?.files[0];
    const img = await bitmap(file);
    const count = rc.get('volumecontrolimagenb')?.nums[0] ?? 0;
    if (img && count > 1) {
      const w = rc.get('volumecontrolimagexsize')?.nums[0] || Math.floor(img.width / count);
      const pos = rc.get('volumecontrolimageposition')?.nums;
      config.volume.frames = {
        url: await save(img, 'volume'),
        w,
        h: img.height,
        count: Math.min(count, Math.floor(img.width / w)),
        x: pos?.[0] ?? volRect[0],
        y: pos?.[1] ?? volRect[1],
      };
    } else if (file) {
      config.volume.image = await controlImage(file, volRect, 'volume');
    }
  }

  // Text and time.
  const font = await bitmap(rc.get('fontimage')?.files[0]);
  const textColor = (font && fontColor(font)) || '#e0e0e0';
  const fnRect = rectOf(rc.get('filenamewindow'));
  if (fnRect) config.filename = { rect: fnRect, color: textColor };
  const timeRect = rectOf(rc.get('timewindow'));
  if (timeRect) {
    config.time = { rect: timeRect, color: textColor };
    const tf = await bitmap(rc.get('timefontimage')?.files[0]);
    const size = rc.get('timefontsize')?.nums;
    if (tf && size && size[0] > 0 && size[1] > 0 && tf.width >= size[0] * 10) {
      const glyphs = Math.floor(tf.width / size[0]);
      config.time.font = {
        url: await save(tf, 'timefont'),
        w: size[0],
        h: Math.min(size[1], tf.height),
        spacing: rc.get('timefontspacing')?.nums[0] ?? 0,
        // Digits, then the colon, minus and blank when the strip has room for them.
        chars: '0123456789:- '.slice(0, glyphs),
      };
    } else if (tf) {
      config.time.color = fontColor(tf) ?? textColor;
    }
  }

  const anRect = rectOf(rc.get('analyzerwindow'));
  if (anRect) config.analyzer = { rect: anRect, color: color(rc.get('analyzercolor'), '#00ff00') };

  for (const k of ['equalizerwindow', 'dockmodercfile', 'winshademodercfile', 'mp3kbpswindow', 'mp3khzwindow', 'pitchcontrolbutton']) {
    if (rc.has(k)) warnings.push(`not supported yet: ${rc.get(k)!.key}`);
  }

  files.set('html/config.js', textFile(`window.KJ = ${JSON.stringify(config)};\n`));
  files.set('html/kjofol.js', textFile(runtimeSource));
  files.set('html/style.css', textFile(STYLE));
  files.set(
    'html/index.html',
    textFile(
      `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(name)}</title>` +
        `<link rel="stylesheet" href="style.css"></head>\n<body><script src="config.js"></script><script src="kjofol.js"></script></body></html>\n`,
    ),
  );
  const readme = [...byBase.keys()].find((k) => /\.txt$/.test(k));
  const readmeText = readme ? decodeText(byBase.get(readme)!) : undefined;
  if (readmeText) files.set('readme.txt', textFile(readmeText));

  const manifest: SkinManifest = {
    format: SKIN_FORMAT_ID,
    formatVersion: SKIN_FORMAT_VERSION,
    name,
    description: config.about || 'K-Jöfol skin',
    engine: 'html',
    entry: 'html/index.html',
    window: { width: W, height: H },
    preview: 'preview.png',
    source: { type: 'kjofol', file: fileName, importer: KJOFOL_IMPORTER, importedAt: new Date().toISOString() },
  };
  files.set('preview.png', files.get(`html/${config.background}`)!);
  return { bytes: writeSkinPackage({ manifest, files }), manifest, warnings };
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `html { overflow: hidden; }
html, body { margin: 0; padding: 0; background: transparent; }
body { user-select: none; -webkit-user-select: none; cursor: default; }
#app { position: relative; }
#app > * { position: absolute; display: block; background-repeat: no-repeat; image-rendering: pixelated; }
#app .text { overflow: hidden; white-space: nowrap; font-family: Tahoma, Verdana, sans-serif; }
#app .text span { display: inline-block; }
#app .glyph { position: absolute; background-repeat: no-repeat; image-rendering: pixelated; }
`;
