// Playlist files: M3U / M3U8 (with #EXTINF), PLS and XSPF in; M3U8 or PLS out.
// Pure text handling. The main process resolves the locations (playlists.ts).

export interface PlaylistEntry {
  /** As written in the file: a path (absolute or relative), a file:// URL or a web URL. */
  location: string;
  title?: string;
  /** Seconds; undefined when the file doesn't say. */
  duration?: number;
}

export const PLAYLIST_EXTENSIONS = ['m3u', 'm3u8', 'pls', 'xspf'];

export function isPlaylistName(name: string): boolean {
  const m = /\.([a-z0-9]+)$/i.exec(name);
  return !!m && PLAYLIST_EXTENSIONS.includes(m[1].toLowerCase());
}

/** Decodes a playlist file: UTF-8 (with or without BOM), UTF-16 with BOM, else Windows-1252. */
export function decodePlaylist(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Reads a playlist; the format comes from the content, falling back to the extension. */
export function parsePlaylist(text: string, name = ''): PlaylistEntry[] {
  const head = text.trimStart().slice(0, 200).toLowerCase();
  if (head.startsWith('<?xml') || head.startsWith('<playlist')) return parseXspf(text);
  if (head.startsWith('[playlist]') || /\.pls$/i.test(name)) return parsePls(text);
  return parseM3u(text);
}

function parseM3u(text: string): PlaylistEntry[] {
  const out: PlaylistEntry[] = [];
  let pending: { title?: string; duration?: number } = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      // #EXTINF:<seconds>[ attributes],<title>
      const m = /^#EXTINF:\s*(-?[\d.]+)[^,]*,(.*)$/i.exec(line);
      if (m) {
        const d = Number(m[1]);
        pending = { duration: d > 0 ? d : undefined, title: m[2].trim() || undefined };
      }
      continue;
    }
    out.push({ location: line, ...pending });
    pending = {};
  }
  return out;
}

function parsePls(text: string): PlaylistEntry[] {
  const files = new Map<number, PlaylistEntry>();
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*(file|title|length)(\d+)\s*=(.*)$/i.exec(raw);
    if (!m) continue;
    const n = Number(m[2]);
    const value = m[3].trim();
    const e = files.get(n) ?? { location: '' };
    const key = m[1].toLowerCase();
    if (key === 'file') e.location = value;
    else if (key === 'title') e.title = value || undefined;
    else {
      const d = Number(value);
      e.duration = d > 0 ? d : undefined;
    }
    files.set(n, e);
  }
  return [...files.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => e).filter((e) => e.location);
}

const xmlUnescape = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function parseXspf(text: string): PlaylistEntry[] {
  const out: PlaylistEntry[] = [];
  for (const m of text.matchAll(/<track\b[^>]*>([\s\S]*?)<\/track>/gi)) {
    const body = m[1];
    const tag = (name: string) => {
      const t = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(body);
      return t ? xmlUnescape(t[1].trim()) : undefined;
    };
    const location = tag('location');
    if (!location) continue;
    const title = tag('title');
    const creator = tag('creator');
    const ms = Number(tag('duration'));
    out.push({
      location,
      title: title ? (creator ? `${creator} - ${title}` : title) : undefined,
      duration: ms > 0 ? ms / 1000 : undefined,
    });
  }
  return out;
}

/** What the writer needs about each track: where it is, and how to label it. */
export interface PlaylistWriteEntry {
  location: string;
  title: string;
  artist: string;
  duration: number;
}

const label = (e: PlaylistWriteEntry) => (e.artist ? `${e.artist} - ${e.title}` : e.title).replace(/[\r\n]+/g, ' ');

/** An extended M3U, which Winamp, VLC, foobar2000 and others read. Written as UTF-8. */
export function writeM3u(entries: PlaylistWriteEntry[]): string {
  const lines = ['#EXTM3U'];
  for (const e of entries) {
    lines.push(`#EXTINF:${e.duration > 0 ? Math.round(e.duration) : -1},${label(e)}`);
    lines.push(e.location);
  }
  return lines.join('\r\n') + '\r\n';
}

export function writePls(entries: PlaylistWriteEntry[]): string {
  const lines = ['[playlist]'];
  entries.forEach((e, i) => {
    const n = i + 1;
    lines.push(`File${n}=${e.location}`, `Title${n}=${label(e)}`, `Length${n}=${e.duration > 0 ? Math.round(e.duration) : -1}`);
  });
  lines.push(`NumberOfEntries=${entries.length}`, 'Version=2');
  return lines.join('\r\n') + '\r\n';
}

/** A YouTube or YouTube Music link → its video id. */
export function youTubeVideoId(location: string): string | null {
  let u: URL;
  try {
    u = new URL(location);
  } catch {
    return null;
  }
  const host = u.hostname.replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com') {
    id = u.pathname === '/watch' ? u.searchParams.get('v') : (/^\/(?:shorts|embed|live)\/([\w-]+)/.exec(u.pathname)?.[1] ?? null);
  }
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}
