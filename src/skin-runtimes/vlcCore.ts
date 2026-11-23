// Pure parts of the VLC skins2 engine, shared by the .vlt importer (static preview) and the
// runtime (src/skin-runtimes/vlc.ts): the package config types, VLC's control-placement
// rules, boolean variable expressions, Bézier slider paths and text variables.
// Behaviour follows VLC's skins2 module (builder.cpp, position.cpp, bezier.cpp, var_text.cpp).

// ───────────── package config (window.VLT) ─────────────

export interface VltBitmap {
  url: string;
  /** Size of one frame. Frames are stacked vertically in the image. */
  w: number;
  h: number;
  frames: number;
  fps: number;
  loop: boolean;
}

export interface VltFont {
  /** CSS font-family (a packaged font, or a generic fallback). */
  family: string;
  /** Pixel size. */
  size: number;
  /** Packaged font file, loaded with @font-face under `family`. */
  url?: string;
  /** A <BitmapFont>: glyphs cut from a Winamp-style image (see bitmapFontMetrics). */
  bitmap?: { url: string; kind: BitmapFontKind };
}

export type BitmapFontKind = 'digits' | 'text';

export interface BitmapFontMetrics {
  height: number;
  /** Glyph width drawn, and the pen advance after it. */
  glyphW: number;
  advance: number;
  /** Advance for characters the font has no glyph for. */
  skip: number;
  glyphs: Map<string, [number, number]>;
}

/**
 * VLC's bitmap fonts (skins2 bitmap_font.cpp), made for Winamp images: "digits" reads
 * numbers.bmp / nums_ex.bmp (9×13 digits on a 12 px pitch, 6 px for anything else, so "01:03"
 * lands where Winamp draws it), "text" reads text.bmp (5×6 letters, digits on the second row).
 * VLC knows only the letters, digits and "-" there; the rest of text.bmp's punctuation is
 * added from Winamp's layout.
 */
export function bitmapFontMetrics(kind: BitmapFontKind): BitmapFontMetrics {
  const glyphs = new Map<string, [number, number]>();
  if (kind === 'digits') {
    for (let i = 0; i <= 9; i++) glyphs.set(String(i), [i * 9, 0]);
    glyphs.set('-', [99, 0]);
    return { height: 13, glyphW: 9, advance: 12, skip: 6, glyphs };
  }
  for (let i = 0; i < 26; i++) {
    glyphs.set(String.fromCharCode(65 + i), [i * 5, 0]);
    glyphs.set(String.fromCharCode(97 + i), [i * 5, 0]);
  }
  const row1 = "0123456789….:()-'!_+\\/[]^&%,=$#";
  [...row1].forEach((ch, i) => glyphs.set(ch, [i * 5, 6]));
  glyphs.set('"', [26 * 5, 0]);
  glyphs.set('@', [27 * 5, 0]);
  return { height: 6, glyphW: 5, advance: 5, skip: 5, glyphs };
}

/** Pixel width of a string in a bitmap font. */
export function bitmapTextWidth(text: string, m: BitmapFontMetrics): number {
  let w = 0;
  for (const ch of text) w += m.glyphs.has(ch) ? m.advance : m.skip;
  return w;
}

/** An element of a Window subtree, with lower-cased attribute names. */
export interface VltNode {
  tag: string;
  a: Record<string, string>;
  c?: VltNode[];
}

export interface VltMenuItem {
  label: string;
  action: string;
}

export interface VltConfig {
  name: string;
  about: string;
  bitmaps: Record<string, VltBitmap>;
  fonts: Record<string, VltFont>;
  menus: Record<string, VltMenuItem[]>;
  /** <Window> nodes, in theme order. */
  windows: VltNode[];
}

/** Font every theme may use without declaring it. */
export const DEFAULT_FONT: VltFont = { family: 'Arial, Helvetica, sans-serif', size: 12 };

// ───────────── placement (builder.cpp makePosition + position.cpp) ─────────────

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

type Ref = 'lt' | 'rt' | 'lb' | 'rb';
const REFS: Record<string, Ref> = { lefttop: 'lt', righttop: 'rt', leftbottom: 'lb', rightbottom: 'rb' };
const fromRight = (r: Ref) => r === 'rt' || r === 'rb';
const fromBottom = (r: Ref) => r === 'lb' || r === 'rb';

/**
 * Where a control sits inside its parent box, and how it follows the box when the layout is
 * resized. Each corner is anchored to a corner of the parent ("lefttop" / "rightbottom"
 * attributes); with x/ykeepratio the control keeps the ratio of the space on each side instead.
 */
export class Placement {
  private constructor(
    private l: number,
    private t: number,
    private r: number,
    private b: number,
    private refLT: Ref,
    private refRB: Ref,
    private xRatio: number | null,
    private yRatio: number | null,
  ) {}

  /**
   * `x, y, w, h`: the control's rectangle at design time, relative to the parent box, whose
   * design-time size is `box`.
   */
  static make(lefttop: string | undefined, rightbottom: string | undefined, x: number, y: number, w: number, h: number, box: { width: number; height: number }, xKeep: boolean, yKeep: boolean): Placement {
    const refLT = REFS[(lefttop ?? 'lefttop').toLowerCase()] ?? 'lt';
    const refRB = REFS[(rightbottom ?? 'lefttop').toLowerCase()] ?? 'lt';
    const bw = box.width;
    const bh = box.height;
    let l = fromRight(refLT) ? x - bw + 1 : x;
    let t = fromBottom(refLT) ? y - bh + 1 : y;
    let r = fromRight(refRB) ? x + w - bw : x + w - 1;
    let b = fromBottom(refRB) ? y + h - bh : y + h - 1;
    let xRatio: number | null = null;
    let yRatio: number | null = null;
    // Keep-ratio mode: the free space on the left (top) stays a constant share of all free space.
    // With no free space at design time there is no ratio to keep: centre it.
    if (xKeep) {
      l = x;
      r = x + w;
      const free = bw - w;
      xRatio = free > 0 ? x / free : 0.5;
    }
    if (yKeep) {
      t = y;
      b = y + h;
      const free = bh - h;
      yRatio = free > 0 ? y / free : 0.5;
    }
    return new Placement(l, t, r, b, refLT, refRB, xRatio, yRatio);
  }

  /** The control's rectangle inside `box` (absolute coordinates, like `box`). */
  resolve(box: Box): Box {
    let left: number;
    let width: number;
    if (this.xRatio !== null) {
      width = this.r - this.l;
      left = box.left + Math.round(this.xRatio * (box.width - width));
    } else {
      left = fromRight(this.refLT) ? box.left + box.width + this.l - 1 : box.left + this.l;
      const right = fromRight(this.refRB) ? box.left + box.width + this.r - 1 : box.left + this.r;
      width = right - left + 1;
    }
    let top: number;
    let height: number;
    if (this.yRatio !== null) {
      height = this.b - this.t;
      top = box.top + Math.round(this.yRatio * (box.height - height));
    } else {
      top = fromBottom(this.refLT) ? box.top + box.height + this.t - 1 : box.top + this.t;
      const bottom = fromBottom(this.refRB) ? box.top + box.height + this.b - 1 : box.top + this.b;
      height = bottom - top + 1;
    }
    return { left, top, width: Math.max(0, width), height: Math.max(0, height) };
  }
}

export const num = (v: string | undefined, d = 0): number => {
  const n = parseFloat(v ?? '');
  return Number.isFinite(n) ? n : d;
};
export const bool = (v: string | undefined, d = false): boolean => (v === undefined ? d : /^(true|1|yes)$/i.test(v.trim()));

/** Layout size limits; -1 (the default) means "the design size". */
export function layoutLimits(a: Record<string, string>) {
  const w = num(a.width);
  const h = num(a.height);
  const lim = (v: string | undefined, d: number) => (num(v, -1) < 0 ? d : num(v));
  return { width: w, height: h, minW: lim(a.minwidth, w), maxW: lim(a.maxwidth, w), minH: lim(a.minheight, h), maxH: lim(a.maxheight, h) };
}

// ───────────── boolean expressions ("not vlc.isStopped and plwin.isVisible") ─────────────

type BoolAst = { k: 'var'; name: string } | { k: 'not'; e: BoolAst } | { k: 'and' | 'or'; a: BoolAst; b: BoolAst } | { k: 'const'; v: boolean };

const astCache = new Map<string, BoolAst>();

function parseBool(src: string): BoolAst {
  const toks = src.match(/\(|\)|[^\s()]+(?:\(\s*\))?/g) ?? [];
  let i = 0;
  const peek = () => toks[i]?.toLowerCase();
  const atom = (): BoolAst => {
    const t = toks[i++];
    if (t === undefined) return { k: 'const', v: false };
    if (t === '(') {
      const e = or();
      if (peek() === ')') i++;
      return e;
    }
    const lt = t.toLowerCase();
    if (lt === 'true' || lt === 'false') return { k: 'const', v: lt === 'true' };
    return { k: 'var', name: t.replace(/\(\s*\)$/, '') };
  };
  const not = (): BoolAst => (peek() === 'not' ? (i++, { k: 'not', e: not() }) : atom());
  const and = (): BoolAst => {
    let a = not();
    while (peek() === 'and') {
      i++;
      a = { k: 'and', a, b: not() };
    }
    return a;
  };
  const or = (): BoolAst => {
    let a = and();
    while (peek() === 'or') {
      i++;
      a = { k: 'or', a, b: and() };
    }
    return a;
  };
  return or();
}

/** Evaluates a skins2 boolean expression; `lookup` answers variable names such as "vlc.isPlaying". */
export function evalBool(src: string | undefined, lookup: (name: string) => boolean, d = true): boolean {
  if (src === undefined || src.trim() === '') return d;
  let ast = astCache.get(src);
  if (!ast) astCache.set(src, (ast = parseBool(src)));
  const ev = (n: BoolAst): boolean => {
    switch (n.k) {
      case 'const': return n.v;
      case 'var': return lookup(n.name);
      case 'not': return !ev(n.e);
      case 'and': return ev(n.a) && ev(n.b);
      case 'or': return ev(n.a) || ev(n.b);
    }
  };
  return ev(ast);
}

// ───────────── actions ("playlist.setLoop(false);playlist.setRepeat(true)") ─────────────

export interface ActionCall {
  /** Lower-cased "object.method", e.g. "vlc.play", "plwin.show". */
  name: string;
  /** Original object and method spelling (window ids are case-sensitive). */
  object: string;
  method: string;
  arg?: string;
}

export function parseActions(src: string | undefined): ActionCall[] {
  if (!src) return [];
  const out: ActionCall[] = [];
  for (const part of src.split(';')) {
    const m = /^\s*([^\s(]+)\.([A-Za-z_][\w]*)\s*(?:\(\s*([^)]*?)\s*\))?\s*$/.exec(part);
    if (!m) continue;
    out.push({ name: `${m[1]}.${m[2]}`.toLowerCase(), object: m[1], method: m[2], arg: m[3] || undefined });
  }
  return out;
}

// ───────────── Bézier paths (slider "points") ─────────────

export type Pt = [number, number];

export function parsePoints(src: string | undefined): Pt[] {
  const pts: Pt[] = [];
  for (const m of (src ?? '').matchAll(/\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/g)) pts.push([Number(m[1]), Number(m[2])]);
  return pts.length ? pts : [[0, 0]];
}

/** A Bézier curve through VLC's control points (a single segment of degree n-1). */
export class Bezier {
  readonly samples: Pt[];
  readonly width: number;
  readonly height: number;
  constructor(readonly points: Pt[], n = 128) {
    this.samples = [];
    for (let k = 0; k <= n; k++) this.samples.push(this.at(k / n));
    this.width = Math.max(...points.map((p) => p[0])) + 1;
    this.height = Math.max(...points.map((p) => p[1])) + 1;
  }

  /** The point at parameter t (0…1). */
  at(t: number): Pt {
    const p = this.points;
    const n = p.length - 1;
    if (n <= 0) return [p[0][0], p[0][1]];
    let x = 0;
    let y = 0;
    let c = 1; // binomial coefficient C(n, k)
    for (let k = 0; k <= n; k++) {
      const w = c * t ** k * (1 - t) ** (n - k);
      x += w * p[k][0];
      y += w * p[k][1];
      c = (c * (n - k)) / (k + 1);
    }
    return [x, y];
  }

  /** Parameter of the curve point nearest to (x, y), and its distance (curve coordinates). */
  nearest(x: number, y: number, sx = 1, sy = 1): { t: number; dist: number } {
    let best = 0;
    let bestD = Infinity;
    this.samples.forEach(([px, py], k) => {
      const d = Math.hypot(px * sx - x, py * sy - y);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    });
    return { t: best / (this.samples.length - 1), dist: bestD };
  }
}

// ───────────── text variables ("$N", "$T / $D", "Volume: $V%") ─────────────

export interface TextVars {
  name: string;
  path: string;
  /** Seconds; null when nothing is playing. */
  time: number | null;
  duration: number | null;
  volume: number;
  help: string;
  rate: number;
}

/** VLC's time format: h:mm:ss, or mm:ss in the short form while under an hour. */
export function vlcTime(sec: number | null, short: boolean): string {
  if (sec === null || !Number.isFinite(sec)) return short ? '--:--' : '-:--:--';
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  if (short && h === 0) return `${String(m).padStart(2, '0')}:${ss}`;
  return `${h}:${String(m).padStart(2, '0')}:${ss}`;
}

export function formatText(tpl: string, v: TextVars): string {
  const left = v.time !== null && v.duration ? Math.max(0, v.duration - v.time) : null;
  const dur = v.duration || null;
  return tpl.replace(/\$([A-Za-z])/g, (all, c: string) => {
    switch (c) {
      case 'N': return v.name;
      case 'F': return v.path;
      case 'T': return vlcTime(v.time, false);
      case 't': return vlcTime(v.time, true);
      case 'D': return vlcTime(dur, false);
      case 'd': return vlcTime(dur, true);
      case 'L': return vlcTime(left, false);
      case 'l': return vlcTime(left, true);
      case 'V': return String(Math.round(v.volume * 100));
      case 'H': return v.help;
      case 'R': return String(v.rate);
      case 'B': case 'S': return '';
      default: return all;
    }
  });
}

/**
 * <IniFile id="pledit" file="pledit.txt"/>: every key becomes a constant "pledit.<section>.<key>",
 * lower-cased, as VLC's ini_file.cpp registers them.
 */
export function readIniConstants(id: string, text: string, out: Map<string, string>): void {
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '').trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      section = sec[1].trim();
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) out.set(`${id}.${section}.${line.slice(0, eq).trim()}`.toLowerCase(), line.slice(eq + 1).trim());
  }
}
