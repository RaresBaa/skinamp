// Imports a K-Jöfol skin (.kjofol or .zip: bitmaps plus an .rc text file) into the native
// .skinamp format, as an html-engine skin:
//   - the main .rc file becomes html/config.js (window.KJ, see KjConfig)
//   - bitmaps become PNGs; pure magenta (255, 0, 255) becomes transparent, which also
//     shapes the window
//   - each button's pressed look is cropped from its BackgroundImagePressedN
//   - the seek and volume "value maps" (grey levels) are cropped to their controls
//   - html/kjofol.js is the shared runtime (src/skin-runtimes/kjofol.ts)
// Nothing from the skin is executed: it is only pictures and coordinates.
// The .rc format is described in kjofolRc.ts.
import { unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import type { KjConfig, KjFont, KjFrames, Rect } from '../../../skin-runtimes/kjofol';
import runtimeSource from '../../../skin-runtimes/kjofol.ts?bundle';
import { decodeImage, type Bitmap } from '../wmp/resources';
import { decodeText } from '../wmp/wmsParser';
import { baseName, parseRc, rcPressed, rcRect, type Rc } from './kjofolRc';
import { encodePng, type ImportResult } from './wmz';

export const KJOFOL_IMPORTER = 'skinamp-kjofol@2';

/** Character rows of K-Jöfol's bitmap fonts. */
const TEXT_ROWS = ['abcdefghijklmnopqrstuvwxyz"@', "0123456789;_:()-'!_+\\/[]*&%.=$#", 'åöä?*,'];
const TIME_ROWS = ['0123456789: '];
const VOLUME_ROWS = ['0123456789% '];

/** Buttons the runtime acts on; others are kept and say "not supported" when clicked. */
const SUPPORTED = new Set([
  'play', 'pause', 'stop', 'nextsong', 'previoussong', 'forward', 'rewind', 'openfile', 'minimize', 'close', 'repeat',
  'shuffle', 'equalizeron', 'equalizeroff', 'equalizerreset', 'preferences', 'about',
]);
/** Not buttons, or areas K-Jöfol itself draws nothing for. */
const NOT_BUTTONS = new Set(['volumecontrolbutton', 'pitchcontrolbutton', 'spectrumanalyzerbutton', 'oscilloscopebutton']);

/** Does this zip hold a K-Jöfol .rc file? */
export function isKjofol(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  try {
    const rcs = unzipSync(bytes, { filter: (f) => /\.rc$/i.test(f.name) && f.originalSize < 256 * 1024 });
    return Object.values(rcs).some((b) => parseRc(decodeText(b)).lines.has('backgroundimage'));
  } catch {
    return false;
  }
}

function keyOut(b: Bitmap, match: (r: number, g: number, bl: number) => boolean): Bitmap {
  const d = new Uint8ClampedArray(b.data);
  for (let i = 0; i < d.length; i += 4) if (match(d[i], d[i + 1], d[i + 2])) d[i + 3] = 0;
  return { ...b, data: d };
}
const isMagenta = (r: number, g: number, b: number) => r >= 250 && g <= 8 && b >= 250;

function crop(b: Bitmap, [x, y, w, h]: Rect): ImageData {
  const out = new ImageData(w, h);
  for (let row = 0; row < h; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= b.height) continue;
    const x0 = Math.max(0, x);
    const x1 = Math.min(b.width, x + w);
    if (x1 <= x0) continue;
    out.data.set(b.data.subarray((sy * b.width + x0) * 4, (sy * b.width + x1) * 4), (row * w + (x0 - x)) * 4);
  }
  return out;
}

/** K-Jöfol's "grey" (channels within 1 of each other) → level in red, alpha 0 elsewhere. */
function valueMap(b: Bitmap, r: Rect): ImageData {
  const src = crop(b, r);
  const d = src.data;
  for (let i = 0; i < d.length; i += 4) {
    const [R, G, B] = [d[i], d[i + 1], d[i + 2]];
    const grey = d[i + 3] > 0 && Math.abs(R - G) <= 1 && Math.abs(R - B) <= 1;
    // Qt's qGray: (11 R + 16 G + 5 B) / 32
    d[i] = grey ? Math.floor((R * 11 + G * 16 + B * 5) / 32) : 0;
    d[i + 1] = d[i + 2] = 0;
    d[i + 3] = grey ? 255 : 0;
  }
  return src;
}

function brighten(img: ImageData, k: number): ImageData {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) d[i + c] = Math.min(255, d[i + c] * k);
  return img;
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

  // The main window's .rc (dock and window-shade modes use other extensions, .dck / .wsh).
  const rcs = [...byBase.keys()].filter((k) => k.endsWith('.rc')).map((k) => parseRc(decodeText(byBase.get(k)!)));
  const rc: Rc | undefined = rcs.find((r) => r.lines.has('backgroundimage'));
  if (!rc) throw new Error('no K-Jöfol .rc file with a BackgroundImage');
  const item = (k: string) => rc.lines.get(k);
  const arg = (k: string, i = 0) => item(k)?.args[i];
  const num = (k: string, i = 0) => Number(arg(k, i));

  const warnings: string[] = [];
  const files = new Map<string, Uint8Array>();
  const decoded = new Map<string, Bitmap | null>();
  /** A skin bitmap with magenta keyed out (null if missing or unreadable). */
  const bitmap = async (name: string | undefined): Promise<Bitmap | null> => {
    if (!name) return null;
    name = baseName(name);
    if (decoded.has(name)) return decoded.get(name)!;
    let b: Bitmap | null = null;
    // Skins converted for other players sometimes ship .png copies of the .bmp files.
    const bytes = byBase.get(name) ?? byBase.get(name.replace(/\.bmp$/, '.png')) ?? byBase.get(name.replace(/\.png$/, '.bmp'));
    if (!bytes) warnings.push(`missing ${name}`);
    else {
      try {
        b = keyOut(await decodeImage(name, bytes), isMagenta);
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

  const bg = await bitmap(arg('backgroundimage'));
  if (!bg) throw new Error('the background image could not be read');
  const W = bg.width;
  const H = bg.height;
  const pressedBg = (k: number) => bitmap(arg(`backgroundimagepressed${k}`));

  const name = fileName.replace(/\.(kjofol|zip)$/i, '');
  const config: KjConfig = {
    name,
    width: W,
    height: H,
    background: await save(bg, 'background'),
    about: rc.about,
    buttons: [],
    fonts: {},
  };

  // Buttons.
  const unsupported: string[] = [];
  for (const [key, line] of rc.lines) {
    if (!key.endsWith('button') || NOT_BUTTONS.has(key) || key.startsWith('playlistwindow')) continue;
    const r = rcRect(line);
    if (!r) continue;
    const id = key.slice(0, -'button'.length);
    if (!SUPPORTED.has(id)) unsupported.push(id);
    const p = rcPressed(line);
    let pressed: ImageData | undefined;
    if (p === 'darken') pressed = brighten(crop(bg, r), 1.2);
    else if (p !== undefined) {
      const src = await pressedBg(p);
      if (src) pressed = crop(src, r);
    }
    const tip = line.args[4] && !/^(bmp\d*|darken)$/.test(line.args[4]) ? line.args[4] : undefined;
    config.buttons.push({ id, rect: r, tip, pressed: pressed && (await save(pressed, id)) });
  }
  if (unsupported.length) warnings.push(`buttons without a player action yet: ${unsupported.join(', ')}`);

  // Seek bar: lit from BackgroundImagePressed1 where the value map is below the position.
  const seekRect = rcRect(item('seekregion'));
  const seekMap = await bitmap(arg('seekimage'));
  if (seekRect && seekMap) {
    const active = (await pressedBg(1)) ?? bg;
    config.seek = { rect: seekRect, map: await save(valueMap(seekMap, seekRect), 'seekmap'), active: await save(crop(active, seekRect), 'seeklit') };
  }

  // Volume: knob frames + value map ("BMP"), or a slider image moving along a bar ("BAR").
  const volRect = rcRect(item('volumecontrolbutton'));
  const volImg = await bitmap(arg('volumecontrolimage'));
  if (volRect && volImg) {
    const type = arg('volumecontroltype');
    const count = num('volumecontrolimagenb');
    const posMap = await bitmap(arg('volumecontrolimageposition'));
    if (type !== 'bar' && count > 1 && posMap) {
      const w = num('volumecontrolimagexsize') || Math.floor(volImg.width / count);
      config.volume = {
        rect: volRect,
        map: await save(valueMap(posMap, volRect), 'volmap'),
        frames: { url: await save(volImg, 'volume'), w, h: volImg.height, count: Math.min(count, Math.floor(volImg.width / w)) },
      };
    } else {
      config.volume = { rect: volRect, bar: { url: await save(volImg, 'volslider'), w: volImg.width, h: volImg.height } };
    }
  }

  // Equalizer sliders: `EqualizerWindow x1 y1 x2 y2 tip bands spacing` + `EqualizerBmp width frames file`.
  const eqRect = rcRect(item('equalizerwindow'));
  const eqImg = await bitmap(item('equalizerbmp')?.args[2]);
  if (eqRect && eqImg) {
    const bands = num('equalizerwindow', 5);
    const space = num('equalizerwindow', 6);
    const w = num('equalizerbmp', 0);
    const count = num('equalizerbmp', 1);
    if (bands > 0 && space > 0 && w > 0 && count > 1) {
      const frames: KjFrames = { url: await save(eqImg, 'eq'), w, h: eqImg.height, count: Math.min(count, Math.floor(eqImg.width / w)) };
      config.eq = { rect: eqRect, bands, space, frames };
    }
  }

  // Bitmap fonts. FontTransparent (default on) makes the bottom-right pixel's colour transparent.
  const font = async (prefix: string, rows: string[]): Promise<KjFont | undefined> => {
    let img = await bitmap(arg(`${prefix}image`));
    if (!img) return undefined;
    const raw = img;
    if ((arg(`${prefix}transparent`) ?? '1') !== '0') {
      const i = (raw.width * raw.height - 1) * 4;
      const [r, g, b] = [raw.data[i], raw.data[i + 1], raw.data[i + 2]];
      img = keyOut(raw, (R, G, B) => R === r && G === g && B === b);
    }
    const w = num(`${prefix}size`, 0) || Math.floor(img.width / rows[0].length);
    const h = Math.min(img.height, num(`${prefix}size`, 1) || Math.floor(img.height / rows.length));
    return { url: await save(img, prefix), w, h, spacing: num(`${prefix}spacing`) || 0, rows };
  };
  config.fonts.text = await font('font', TEXT_ROWS);
  config.fonts.time = await font('timefont', TIME_ROWS);
  config.fonts.volume = await font('volumefont', VOLUME_ROWS);
  config.filename = rcRect(item('filenamewindow'));
  config.time = rcRect(item('mp3timewindow'));
  config.volumeText = rcRect(item('volumetext'));

  const anRect = rcRect(item('analyzerwindow'));
  if (anRect) {
    const c = item('analyzercolor')?.args.slice(0, 3).map(Number);
    config.analyzer = { rect: anRect, color: c?.length === 3 && c.every(Number.isFinite) ? (c as [number, number, number]) : [255, 255, 255] };
  }

  const later: Record<string, string> = {
    dockmodercfile: 'dock mode', winshademodercfile: 'window-shade mode', pitchcontrolbutton: 'pitch control',
    mp3kbpswindow: 'bitrate display', mp3khzwindow: 'sample-rate display', playlistwindowtext: 'playlist window',
  };
  for (const [k, what] of Object.entries(later)) if (rc.lines.has(k)) warnings.push(`not supported yet: ${what}`);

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

  const author = /\b(?:made|created|designed|skinned)?\s*by\s+([^\n.,]+)/i.exec(rc.about)?.[1]?.trim();
  const manifest: SkinManifest = {
    format: SKIN_FORMAT_ID,
    formatVersion: SKIN_FORMAT_VERSION,
    name,
    ...(author ? { author } : {}),
    description: rc.about.split('\n').find((l) => l.trim())?.trim() || 'K-Jöfol skin',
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
#app > canvas { z-index: 1; }
#app > .frames { z-index: 1; }
#app > .hit { z-index: 2; }
#app > .btn { z-index: 3; }
`;
