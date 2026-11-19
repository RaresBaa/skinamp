// Subtitle files: finding the ones next to a video, and reading them in whatever encoding
// they were saved in.
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';
import type { SubtitleFile, SubtitleFormat } from '../shared/api';

export const SUBTITLE_EXTENSIONS = ['srt', 'vtt', 'ass', 'ssa'];

const LANGS: Record<string, string> = {
  en: 'English', eng: 'English', ro: 'Romanian', ron: 'Romanian', rum: 'Romanian', fr: 'French', fre: 'French', fra: 'French',
  de: 'German', ger: 'German', deu: 'German', es: 'Spanish', spa: 'Spanish', it: 'Italian', ita: 'Italian',
  pt: 'Portuguese', por: 'Portuguese', ja: 'Japanese', jpn: 'Japanese', zh: 'Chinese', chi: 'Chinese', zho: 'Chinese',
  ru: 'Russian', rus: 'Russian', hu: 'Hungarian', hun: 'Hungarian', nl: 'Dutch', dut: 'Dutch', nld: 'Dutch',
  pl: 'Polish', pol: 'Polish', ko: 'Korean', kor: 'Korean', ar: 'Arabic', ara: 'Arabic', tr: 'Turkish', tur: 'Turkish',
};

export function languageName(code: string): string {
  return LANGS[code.toLowerCase()] ?? code;
}

function formatOf(path: string): SubtitleFormat {
  const ext = extname(path).slice(1).toLowerCase();
  return ext === 'vtt' ? 'vtt' : ext === 'ass' || ext === 'ssa' ? 'ass' : 'srt';
}

export function isSubtitlePath(path: string): boolean {
  return SUBTITLE_EXTENSIONS.includes(extname(path).slice(1).toLowerCase());
}

/** Subtitle files named like the media file: movie.srt, movie.en.srt, movie.English.forced.ass… */
export function findSidecars(mediaPath: string): string[] {
  const dir = dirname(mediaPath);
  const base = basename(mediaPath, extname(mediaPath)).toLowerCase();
  try {
    return readdirSync(dir)
      .filter((f) => {
        if (!isSubtitlePath(f)) return false;
        const name = basename(f, extname(f)).toLowerCase();
        return name === base || name.startsWith(base + '.');
      })
      .sort((a, b) => a.length - b.length || a.localeCompare(b))
      .map((f) => join(dir, f));
  } catch {
    return [];
  }
}

/** "movie.en.forced.srt" next to "movie.mkv" → { label: "English (forced)", lang: "en" } */
export function describeSidecar(mediaPath: string | null, subPath: string): { label: string; lang: string } {
  const name = basename(subPath, extname(subPath));
  const base = mediaPath ? basename(mediaPath, extname(mediaPath)) : '';
  const tags = (base && name.toLowerCase().startsWith(base.toLowerCase()) ? name.slice(base.length) : '')
    .split('.')
    .filter(Boolean);
  const lang = tags.find((t) => /^[a-z]{2,3}$/i.test(t) && LANGS[t.toLowerCase()]) ?? '';
  const rest = tags.filter((t) => t !== lang);
  const label = lang ? languageName(lang) + (rest.length ? ` (${rest.join(', ')})` : '') : rest.join(' ') || (base ? 'External' : name);
  return { label: `${label} · ${extname(subPath).slice(1).toUpperCase()}`, lang };
}

/** Decodes UTF-8 / UTF-16 (BOM) and falls back to Windows-1252 for old ANSI files. */
function decode(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

export async function readSubtitle(path: string, mediaPath: string | null): Promise<SubtitleFile | null> {
  try {
    const buf = await readFile(path);
    if (buf.length > 20_000_000) return null;
    return { ...describeSidecar(mediaPath, path), format: formatOf(path), text: decode(buf) };
  } catch {
    return null;
  }
}
