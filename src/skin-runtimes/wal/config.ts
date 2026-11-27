// What the .wal importer (src/renderer/skins/import/wal.ts) hands the modern-skin runtime
// (src/skin-runtimes/winampModern.ts), as window.WAL in html/config.js.

/** An XML element: lower-cased tag and attribute names, children in order. */
export interface WalNode {
  t: string;
  a: Record<string, string>;
  c?: WalNode[];
}

/** A <bitmap>: a rectangle of an image file packaged as `url`. */
export interface WalBitmap {
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The whole image's size. */
  iw: number;
  ih: number;
  gammagroup?: string;
}

export type WalFont =
  /**
   * A <bitmapfont>: a grid of characters cut from `bitmap` (a bitmap id): letters on the first
   * row, digits and signs on the second. `digits`: a number font, whose only row is the second.
   */
  | { kind: 'bitmap'; bitmap: string; cw: number; ch: number; hs: number; vs: number; digits?: boolean }
  /** A <truetypefont> packaged as a font file, loaded with @font-face under `family`. */
  | { kind: 'ttf'; family: string };

export interface WalConfig {
  name: string;
  about: string;
  /** Bitmap ids are lower-cased. */
  bitmaps: Record<string, WalBitmap>;
  fonts: Record<string, WalFont>;
  /** <color> definitions: id → "r,g,b" (and its gamma group). */
  colors: Record<string, { value: string; gammagroup?: string }>;
  /** Compiled scripts: the skin's path (lower-cased, "/"-separated) → packaged file. */
  scripts: Record<string, string>;
  /** The skin's top-level XML after <include>s are expanded, without <elements>. */
  root: WalNode[];
  /** The skin's XML / text files (path in the skin, lower-cased → packaged file), for File / XmlDoc. */
  files?: Record<string, string>;
  /** Includes the import couldn't find (paths as the skin wrote them), e.g. a plugin's engine. */
  missingIncludes?: string[];
}
