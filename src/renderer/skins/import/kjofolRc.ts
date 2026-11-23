// Parser for K-Jöfol .rc files (see kjofol.ts). Kept apart so tests can load it without
// the bundled skin runtime.
//
// The format, as K-Jöfol and Noatun's K-Jöfol loader read it: one `Key arg arg…` per line,
// case-insensitive, `#` starts a comment line, and a repeated key replaces the earlier one
// (except `About`, whose lines are joined). Controls are `XxxButton x1 y1 x2 y2 Tooltip BMPn`
// where BMPn picks BackgroundImagePressedN for the pressed look (DARKEN: a brightened copy).

export interface RcLine {
  key: string;
  /** The words after the key, lower-cased. */
  args: string[];
}

export interface Rc {
  lines: Map<string, RcLine>;
  about: string;
}

/**
 * Parses an .rc file. `IncludeRCFile name` reads another file in place (K-Jöfol's default skin
 * keeps its playlist window in kjofol.pl); `include` returns that file's text.
 */
export function parseRc(src: string, include?: (name: string) => string | undefined, depth = 0): Rc {
  const lines = new Map<string, RcLine>();
  const about: string[] = [];
  for (const raw of src.split(/\r?\n/)) {
    const line = raw.replace(/^﻿/, '').replace(/\s+/g, ' ').trim();
    if (!line || line.startsWith('#')) continue;
    const words = line.split(' ');
    const key = words[0].toLowerCase();
    if (key === 'about') {
      about.push(line.slice(6));
      continue;
    }
    if (key === 'includercfile' && include && depth < 4 && words[1]) {
      const text = include(baseName(words.slice(1).join(' ')));
      if (text !== undefined) {
        const sub = parseRc(text, include, depth + 1);
        sub.lines.forEach((v, k) => lines.set(k, v));
        if (sub.about) about.push(sub.about);
      }
      continue;
    }
    lines.set(key, { key, args: words.slice(1).map((w) => w.toLowerCase()) });
  }
  return { lines, about: about.join('\n').trim() };
}

/** A control's rectangle (x, y, width, height) from its first four arguments. */
export function rcRect(l: RcLine | undefined): [number, number, number, number] | undefined {
  if (!l || l.args.length < 4) return undefined;
  const [x1, y1, x2, y2] = l.args.slice(0, 4).map(Number);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return undefined;
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  return w > 0 && h > 0 ? [x, y, w, h] : undefined;
}

/** How a button looks pressed: BackgroundImagePressed<n>, a brightened background, or nothing. */
export function rcPressed(l: RcLine): number | 'darken' | undefined {
  for (const a of l.args.slice(4)) {
    const m = /^bmp(\d+)$/.exec(a);
    if (m) return Number(m[1]);
    if (a === 'darken') return 'darken';
  }
  return undefined;
}

export const baseName = (p: string) => p.toLowerCase().replace(/^["']|["']$/g, '').split(/[\\/]/).pop()!;
