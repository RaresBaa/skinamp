// Parser for K-Jöfol .rc files (see kjofol.ts). Kept apart so tests can load it without
// the bundled skin runtime.

export interface RcLine {
  key: string;
  /** Every numeric token, in order. */
  nums: number[];
  /** Image file names (lower case), in order. */
  files: string[];
  /** Text between # marks, if any. */
  tip?: string;
  /** Everything after the key. */
  rest: string;
}

/** Parses an .rc file into lower-cased key → line (the first occurrence wins). */
export function parseRc(src: string): Map<string, RcLine> {
  const out = new Map<string, RcLine>();
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, '').trim();
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue;
    const m = /^(\S+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const rest = m[2];
    const tip = /#([^#]*)#?/.exec(rest)?.[1]?.trim();
    const plain = rest.replace(/#[^#]*#?/g, ' ');
    const tokens = plain.split(/\s+/).filter(Boolean);
    const entry: RcLine = {
      key,
      nums: tokens.filter((t) => /^-?\d+$/.test(t)).map(Number),
      files: tokens.filter((t) => /\.(bmp|png|jpe?g|gif)$/i.test(t)).map((t) => baseName(t)),
      tip: tip || undefined,
      rest,
    };
    if (/^about\d*$/.test(key)) {
      // About lines repeat: keep them all.
      const prev = out.get('about');
      if (prev) prev.rest += `\n${rest}`;
      else out.set('about', { ...entry, key: 'about' });
      continue;
    }
    if (!out.has(key)) out.set(key, entry);
  }
  return out;
}

export const baseName = (p: string) => p.toLowerCase().replace(/^["']|["']$/g, '').split(/[\\/]/).pop()!;
