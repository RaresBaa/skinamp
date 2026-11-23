// Imports a K-Jöfol skin (.kjofol or .zip: bitmaps plus .rc text files) into the native
// .skinamp format, as an html-engine skin:
//   - the main .rc file, and the dock-mode (.dck) and window-shade (.wsh) files it names,
//     become html/config.js (window.KJ, see KjConfig); `IncludeRCFile` is followed
//   - bitmaps become PNGs; pure magenta (255, 0, 255) becomes transparent, which also
//     shapes the window
//   - each button's pressed look is cropped from its BackgroundImagePressedN
//   - the seek, volume and pitch "value maps" (grey levels) are cropped to their controls
//   - the playlist window (PlaylistBmp, PlaylistWindow…) keeps its own background and buttons
//   - html/kjofol.js is the shared runtime (src/skin-runtimes/kjofol.ts)
// Nothing from the skin is executed: it is only pictures and coordinates.
// The .rc format is described in kjofolRc.ts.
import { unzipSync } from 'fflate';
import { SKIN_FORMAT_ID, SKIN_FORMAT_VERSION, type SkinManifest } from '../../../shared/skinFormat';
import { textFile, writeSkinPackage } from '../../../shared/skinPackage';
import type { KjButton, KjConfig, KjFont, KjFonts, KjFrames, KjMode, KjPlaylist, Rect } from '../../../skin-runtimes/kjofol';
import runtimeSource from '../../../skin-runtimes/kjofol.ts?bundle';
import { decodeImage, type Bitmap } from '../wmp/resources';
import { decodeText } from '../wmp/wmsParser';
import { baseName, parseRc, rcPressed, rcRect, type Rc } from './kjofolRc';
import { encodePng, type ImportResult } from './wmz';

export const KJOFOL_IMPORTER = 'skinamp-kjofol@3';

/** Character rows of K-Jöfol's bitmap fonts (as Noatun's kjfont.cpp lays them out). */
const TEXT_ROWS = ['abcdefghijklmnopqrstuvwxyz"@', "0123456789;_:()-'!_+\\/[]*&%.=$#", 'åöä?*,'];
const TIME_ROWS = ['0123456789: '];
const VOLUME_ROWS = ['0123456789% '];

/** Buttons the runtime acts on; others are kept and say "not supported" when clicked. */
const SUPPORTED = new Set([
  'play', 'pause', 'stop', 'nextsong', 'previoussong', 'forward', 'rewind', 'openfile', 'minimize', 'close', 'repeat',
  'shuffle', 'equalizer', 'equalizeron', 'equalizeroff', 'equalizerreset', 'preferences', 'about', 'dockmode', 'undockmode',
  'playlist',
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

const rgb = (args: string[] | undefined, fallback: [number, number, number]): [number, number, number] => {
  const c = args?.slice(0, 3).map(Number);
  return c?.length === 3 && c.every((v) => Number.isFinite(v)) ? (c.map((v) => Math.max(0, Math.min(255, v))) as [number, number, number]) : fallback;
};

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
  const text = (name: string) => (byBase.has(name) ? decodeText(byBase.get(name)!) : undefined);
  const readRc = (name: string) => {
    const src = text(baseName(name));
    return src === undefined ? undefined : parseRc(src, text);
  };

  // The main window's .rc (dock and window-shade modes are named by it: .dck / .wsh files).
  const rc = [...byBase.keys()].filter((k) => k.endsWith('.rc')).map((k) => readRc(k)!).find((r) => r.lines.has('backgroundimage'));
  if (!rc) throw new Error('no K-Jöfol .rc file with a BackgroundImage');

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
  const saved = new Map<Bitmap, string>();
  const save = async (img: Bitmap | ImageData, hint: string): Promise<string> => {
    const known = !(img instanceof ImageData) && saved.get(img);
    if (known) return known;
    const path = `img/${String(n++).padStart(2, '0')}-${hint.replace(/[^a-z0-9]+/gi, '').slice(0, 24) || 'img'}.png`;
    files.set(`html/${path}`, await encodePng(img));
    if (!(img instanceof ImageData)) saved.set(img, path);
    return path;
  };

  /** One window layout: the main .rc, or a dock / window-shade one. */
  const readMode = async (rc: Rc, label: string, inherit?: KjFonts): Promise<KjMode | null> => {
    const item = (k: string) => rc.lines.get(k);
    const arg = (k: string, i = 0) => item(k)?.args[i];
    const num = (k: string, i = 0) => Number(arg(k, i));
    const bg = await bitmap(arg('backgroundimage'));
    if (!bg) return null;
    const pressedBg = (k: number) => bitmap(arg(`backgroundimagepressed${k}`));
    const mode: KjMode = { width: bg.width, height: bg.height, background: await save(bg, `${label}bg`), buttons: [], fonts: {} };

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
      mode.buttons.push({ id, rect: r, tip, pressed: pressed && (await save(pressed, `${label}${id}`)) });
    }
    if (unsupported.length) warnings.push(`${label}: buttons without a player action yet: ${unsupported.join(', ')}`);

    // Seek bar: lit from BackgroundImagePressed1 where the value map is below the position.
    const seekRect = rcRect(item('seekregion'));
    const seekMap = await bitmap(arg('seekimage'));
    if (seekRect && seekMap) {
      const active = (await pressedBg(1)) ?? bg;
      mode.seek = { rect: seekRect, map: await save(valueMap(seekMap, seekRect), `${label}seekmap`), active: await save(crop(active, seekRect), `${label}seeklit`) };
    }

    // Volume and pitch knobs: frames + value map ("BMP"), or (volume) a slider image along a bar ("BAR").
    const knob = async (prefix: string) => {
      const rect = rcRect(item(`${prefix}button`));
      const img = await bitmap(arg(`${prefix}image`));
      if (!rect || !img) return undefined;
      const count = num(`${prefix}imagenb`);
      const posMap = await bitmap(arg(`${prefix}imageposition`));
      if (arg(`${prefix}type`) !== 'bar' && count > 1 && posMap) {
        const w = num(`${prefix}imagexsize`) || Math.floor(img.width / count);
        const frames: KjFrames = { url: await save(img, `${label}${prefix}`), w, h: img.height, count: Math.min(count, Math.floor(img.width / w)) };
        return { rect, map: await save(valueMap(posMap, rect), `${label}${prefix}map`), frames };
      }
      return { rect, bar: { url: await save(img, `${label}${prefix}slider`), w: img.width, h: img.height } };
    };
    mode.volume = await knob('volumecontrol');
    const pitch = await knob('pitchcontrol');
    if (pitch?.frames) mode.pitch = pitch;

    // Equalizer sliders: `EqualizerWindow x1 y1 x2 y2 tip bands spacing` + `EqualizerBmp width frames file`.
    const eqRect = rcRect(item('equalizerwindow'));
    const eqImg = await bitmap(item('equalizerbmp')?.args[2]);
    if (eqRect && eqImg) {
      const bands = num('equalizerwindow', 5);
      const space = num('equalizerwindow', 6);
      const w = num('equalizerbmp', 0);
      const count = num('equalizerbmp', 1);
      if (bands > 0 && space > 0 && w > 0 && count > 1) {
        const frames: KjFrames = { url: await save(eqImg, `${label}eq`), w, h: eqImg.height, count: Math.min(count, Math.floor(eqImg.width / w)) };
        mode.eq = { rect: eqRect, bands, space, frames };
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
      return { url: await save(img, `${label}${prefix}`), w, h, spacing: num(`${prefix}spacing`) || 0, rows };
    };
    mode.fonts = {
      text: (await font('font', TEXT_ROWS)) ?? inherit?.text,
      time: (await font('timefont', TIME_ROWS)) ?? inherit?.time,
      volume: (await font('volumefont', VOLUME_ROWS)) ?? inherit?.volume,
    };
    // Pitch text without a pitch font uses the time font (Noatun does the same).
    mode.fonts.pitch = (await font('pitchfont', VOLUME_ROWS)) ?? inherit?.pitch ?? mode.fonts.time;
    mode.filename = rcRect(item('filenamewindow'));
    mode.time = rcRect(item('mp3timewindow'));
    mode.volumeText = rcRect(item('volumetext'));
    mode.pitchText = rcRect(item('pitchtext'));
    mode.kbps = rcRect(item('mp3kbpswindow'));
    mode.khz = rcRect(item('mp3khzwindow'));

    const anRect = rcRect(item('analyzerwindow'));
    if (anRect) mode.analyzer = { rect: anRect, color: rgb(item('analyzercolor')?.args, [255, 255, 255]) };
    return mode;
  };

  const main = await readMode(rc, 'main');
  if (!main) throw new Error('the background image could not be read');
  const name = fileName.replace(/\.(kjofol|zip)$/i, '');
  const config: KjConfig = { ...main, name, about: rc.about };

  // Dock and window-shade modes: whole layouts of their own, in the files the main .rc names.
  for (const [key, field] of [['dockmodercfile', 'dock'], ['winshademodercfile', 'shade']] as const) {
    const file = rc.lines.get(key)?.args.join(' ');
    if (!file) continue;
    const sub = readRc(file);
    const mode = sub && (await readMode(sub, field, main.fonts));
    if (mode) config[field] = mode;
    else warnings.push(`could not read ${field === 'dock' ? 'dock mode' : 'window-shade mode'} (${file})`);
  }

  config.playlist = await readPlaylist(rc, bitmap, save, warnings);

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
    window: { width: main.width, height: main.height },
    preview: 'preview.png',
    source: { type: 'kjofol', file: fileName, importer: KJOFOL_IMPORTER, importedAt: new Date().toISOString() },
  };
  files.set('preview.png', files.get(`html/${main.background}`)!);
  return { bytes: writeSkinPackage({ manifest, files }), manifest, warnings };
}

/**
 * The playlist window: `PlaylistBmp` (+ `PlaylistBmpPressed` for its buttons), the list area
 * `PlaylistWindowText` drawn in a system font, and `PlaylistWindow<Name>Button` controls.
 */
async function readPlaylist(
  rc: Rc,
  bitmap: (name: string | undefined) => Promise<Bitmap | null>,
  save: (img: Bitmap | ImageData, hint: string) => Promise<string>,
  warnings: string[],
): Promise<KjPlaylist | undefined> {
  const item = (k: string) => rc.lines.get(k);
  const bg = await bitmap(item('playlistbmp')?.args[0]);
  const list = rcRect(item('playlistwindowtext'));
  if (!bg || !list) {
    if (rc.lines.has('playlistwindowtext')) warnings.push('the playlist window has no PlaylistBmp');
    return undefined;
  }
  const pressed = await bitmap(item('playlistbmppressed')?.args[0]);
  const buttons: KjButton[] = [];
  for (const [key, line] of rc.lines) {
    const m = /^playlistwindow(\w+)button$/.exec(key);
    const r = m && rcRect(line);
    if (!m || !r) continue;
    buttons.push({ id: m[1], rect: r, pressed: pressed ? await save(crop(pressed, r), `pl${m[1]}`) : undefined });
  }
  const size = Number(item('playlistwindowfontsize')?.args[0]);
  const spacing = Number(item('playlistwindowfontyspacing')?.args[0]);
  return {
    width: bg.width,
    height: bg.height,
    background: await save(bg, 'playlist'),
    list,
    // Font names come lower-cased from the .rc reader; CSS font matching ignores case.
    font: (item('playlistwindowfontname')?.args.join(' ') || 'arial').replace(/[^\w .-]/g, ''),
    fontSize: size > 4 && size < 40 ? size : 12,
    // YSpacing is the gap below each row, in pixels (K-Jöfol's default skin: size 12, spacing 10).
    rowGap: Number.isFinite(spacing) && spacing >= 0 && spacing < 40 ? spacing : 2,
    color: rgb(item('playlistwindowcolor')?.args, [0, 0, 0]),
    current: rgb(item('playlistwindowcurrenttrackcolor')?.args, [0, 0, 160]),
    selection: rgb(item('playlistwindowcurrentselectioncolor')?.args, [160, 200, 255]),
    selectedCount: rcRect(item('playlistwindownbselectedtrack')),
    totalCount: rcRect(item('playlistwindownbtotaltracks')),
    buttons,
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `html { overflow: hidden; }
html, body { margin: 0; padding: 0; background: transparent; }
body { user-select: none; -webkit-user-select: none; cursor: default; }
#app, #playlist { position: absolute; left: 0; }
#app > *, #playlist > * { position: absolute; display: block; background-repeat: no-repeat; image-rendering: pixelated; }
#app > canvas, #playlist > canvas { z-index: 1; }
#app > .frames { z-index: 1; }
#app > .hit, #playlist > .hit { z-index: 2; }
#app > .btn, #playlist > .btn { z-index: 3; }
`;
