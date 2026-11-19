// Subtitle parsing: SubRip (.srt), WebVTT (.vtt) and the text of SubStation Alpha (.ass/.ssa).
// ASS styling (fonts, colours, karaoke, positioning beyond top/bottom) is not rendered.
import type { SubtitleFormat } from '../../shared/api';

export interface Cue {
  start: number;
  end: number;
  /** WebVTT cue text: plain text plus <i>, <b> and <u>. */
  text: string;
  /** Shown at the top of the picture instead of the bottom. */
  top?: boolean;
}

export function parseSubtitles(text: string, format: SubtitleFormat): Cue[] {
  const cues = format === 'ass' ? parseAss(text) : parseTimed(text);
  return cues.filter((c) => c.end > c.start && c.text.trim()).sort((a, b) => a.start - b.start);
}

/** "01:02:03,456", "02:03.456" or "1:02:03.45" (ASS centiseconds) → seconds */
function time(s: string): number {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?/.exec(s.trim());
  if (!m) return NaN;
  const frac = m[4] ? Number(m[4]) / Math.pow(10, m[4].length) : 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

/** SRT and VTT share their shape: blocks with a "start --> end" line followed by text. */
function parseTimed(text: string): Cue[] {
  const out: Cue[] = [];
  const blocks = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0 || /^(NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const [a, b] = lines[i].split('-->');
    const start = time(a);
    const end = time(b);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    let body = lines.slice(i + 1).join('\n');
    // SRT files sometimes carry ASS position tags ({\an8} = top).
    const top = /\{\\an[789]\}/.test(body) || /\bline:\s*[0-3]?\d%/.test(b) || /\bline:0\b/.test(b);
    body = body.replace(/\{\\[^}]*\}/g, '');
    out.push({ start, end, text: cleanMarkup(body), top: top || undefined });
  }
  return out;
}

function parseAss(text: string): Cue[] {
  const out: Cue[] = [];
  let fields: string[] = [];
  let inEvents = false;
  for (const raw of text.replace(/^﻿/, '').split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (/^\[.*\]$/.test(line)) {
      inEvents = /^\[events\]$/i.test(line);
      continue;
    }
    if (!inEvents) continue;
    if (/^format\s*:/i.test(line)) {
      fields = line.slice(line.indexOf(':') + 1).split(',').map((f) => f.trim().toLowerCase());
      continue;
    }
    if (!/^dialogue\s*:/i.test(line) || !fields.length) continue;
    const parts = line.slice(line.indexOf(':') + 1).split(',');
    // Text is the last field and may itself contain commas.
    const values = [...parts.slice(0, fields.length - 1), parts.slice(fields.length - 1).join(',')].map((v) => v.trim());
    const get = (name: string) => values[fields.indexOf(name)] ?? '';
    let body = get('text');
    if (/\\p[1-9]/.test(body)) continue; // vector drawings
    const top = /\\an[789]|\\a[567]\b/.test(body);
    body = body
      .replace(/\{\\[^}]*\}/g, (tags) => {
        // Keep italics/bold as VTT tags, drop everything else.
        let keep = '';
        for (const t of tags.match(/\\[ib][01]/g) ?? []) keep += t[2] === '1' ? `<${t[1]}>` : `</${t[1]}>`;
        return keep;
      })
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\N|\\n/g, '\n')
      .replace(/\\h/g, ' ');
    out.push({ start: time(get('start')), end: time(get('end')), text: balance(cleanMarkup(body)), top: top || undefined });
  }
  return out;
}

/** Keeps only <i>, <b> and <u> (as WebVTT allows) and escapes everything else. */
function cleanMarkup(s: string): string {
  return s
    .replace(/<\/?(?:font|span|c|v|ruby|rt|lang)[^>]*>/gi, '')
    .replace(/&(?!(?:amp|lt|gt|nbsp|lrm|rlm);)/g, '&amp;')
    .replace(/<(?!\/?[ibu]>)/gi, '&lt;')
    .replace(/<(\/?)([IBU])>/g, (_m, slash: string, tag: string) => `<${slash}${tag.toLowerCase()}>`)
    .replace(/-->/g, '--&gt;')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** Closes tags an ASS line left open (common: {\i1} without {\i0}). */
function balance(s: string): string {
  for (const t of ['i', 'b', 'u']) {
    const opens = (s.match(new RegExp(`<${t}>`, 'g')) ?? []).length;
    const closes = (s.match(new RegExp(`</${t}>`, 'g')) ?? []).length;
    s += `</${t}>`.repeat(Math.max(0, opens - closes));
  }
  return s;
}

/** Cue text without markup, for skins that draw subtitles themselves. */
export function plainCueText(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}
