// The native skin package format (.skinamp). See SKIN_FORMAT.md.
//
// A .skinamp file is a zip archive with a `skin.json` manifest at its root. The manifest
// names an *engine* that knows how to run the rest of the package:
//   - "html": a skin written for this player (HTML/CSS/JS + the skinamp SDK)
//   - "wmp":  an imported Windows Media Player skin, stored pre-parsed (JSON + UTF-8 + PNG)
// Importers for other formats add engines, or produce html skins (Winamp .wsz), without
// changing the container.

export const SKIN_EXTENSION = 'skinamp';
export const SKIN_FORMAT_ID = 'skinamp-skin';
export const SKIN_FORMAT_VERSION = 1;
export const MANIFEST_FILE = 'skin.json';

export type SkinEngine = 'html' | 'wmp';

export interface SkinManifest {
  format: typeof SKIN_FORMAT_ID;
  formatVersion: number;
  name: string;
  author?: string;
  copyright?: string;
  description?: string;
  version?: string;
  engine: SkinEngine;
  /** Engine entry point inside the package (e.g. "html/index.html" or "wmp/theme.json"). */
  entry: string;
  /** Static preview image inside the package. */
  preview?: string;
  /** html engine: initial window size. */
  window?: { width: number; height: number };
  /** wmp engine: original asset name (lower-cased, '/' separators) → path inside the package. */
  assets?: Record<string, string>;
  /** wmp engine: script files in load order, as referenced by the theme. */
  scripts?: Record<string, string>;
  /** Where the skin came from, if it was imported. */
  source?: { type: string; file: string; importer: string; importedAt: string };
}

export function validateManifest(m: unknown): SkinManifest {
  const o = m as Partial<SkinManifest> | null;
  if (!o || typeof o !== 'object') throw new Error('skin.json is not an object');
  if (o.format !== SKIN_FORMAT_ID) throw new Error(`not a ${SKIN_FORMAT_ID} package`);
  if (typeof o.formatVersion !== 'number' || o.formatVersion > SKIN_FORMAT_VERSION) {
    throw new Error(`unsupported skin format version ${o.formatVersion} (this player reads up to ${SKIN_FORMAT_VERSION})`);
  }
  if (o.engine !== 'html' && o.engine !== 'wmp') throw new Error(`unknown skin engine "${String(o.engine)}"`);
  if (typeof o.entry !== 'string' || !o.entry) throw new Error('skin.json has no entry');
  if (typeof o.name !== 'string' || !o.name) throw new Error('skin.json has no name');
  return o as SkinManifest;
}
