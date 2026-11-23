import { readdirSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Track } from '../shared/api';
import {
  decodePlaylist, isPlaylistName, parsePlaylist, writeM3u, writePls, youTubeVideoId, type PlaylistWriteEntry,
} from '../shared/playlistFile';
import { ytmUrl, ytmVideoId } from '../shared/ytmusic';
import { ndPlaylistLocation, ndTrackFromLocation } from './navidrome';
import { isMediaPath, pathForUrl, registerMedia } from './mediaProtocol';
import { services } from './settings';

const MAX_TRACKS = 20_000;

/** Registers one file with the media protocol and reads its tags. */
async function trackFromFile(path: string, mm: typeof import('music-metadata'), hint?: { title?: string; artist?: string; duration?: number }): Promise<Track> {
  const fileName = basename(path);
  const track: Track = {
    url: registerMedia(path),
    title: hint?.title || basename(path, extname(path)),
    artist: hint?.artist ?? '',
    album: '',
    duration: hint?.duration ?? 0,
    fileName,
  };
  try {
    const meta = await mm.parseFile(path, { duration: false, skipCovers: false });
    const c = meta.common;
    if (c.title) track.title = c.title;
    track.artist = c.artist ?? c.albumartist ?? track.artist;
    track.album = c.album ?? '';
    track.duration = meta.format.duration ?? track.duration;
    const f = meta.format;
    if (f.bitrate && Number.isFinite(f.bitrate)) track.bitrate = Math.round(f.bitrate / 1000);
    if (f.sampleRate) track.sampleRate = f.sampleRate;
    if (f.numberOfChannels) track.channels = f.numberOfChannels;
    const pic = c.picture?.[0];
    if (pic && pic.data.length < 4_000_000) {
      track.cover = `data:${pic.format};base64,${Buffer.from(pic.data).toString('base64')}`;
    }
  } catch {
    // Untagged or unreadable tags: keep the playlist's or the file name's info.
  }
  return track;
}

/**
 * Registers files with the media protocol and reads their tags. Playlist files (.m3u, .m3u8,
 * .pls, .xspf) are expanded in place; folders are scanned.
 */
export async function tracksFromPaths(paths: string[]): Promise<Track[]> {
  const mm = await import('music-metadata');
  const tracks: Track[] = [];
  for (const path of paths) {
    if (tracks.length >= MAX_TRACKS) break;
    if (isPlaylistName(path)) tracks.push(...(await tracksFromPlaylist(path)));
    else if (isDirectory(path)) tracks.push(...(await tracksFromPaths(scanFolder(path))));
    else if (isMediaPath(path)) tracks.push(await trackFromFile(path, mm));
  }
  return tracks.slice(0, MAX_TRACKS);
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Media files under a folder, sorted the way a file manager would (folders and names, numerically). */
export function scanFolder(dir: string): string[] {
  const out: string[] = [];
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const walk = (d: string, depth: number) => {
    if (depth > 12 || out.length >= MAX_TRACKS) return;
    let names: import('node:fs').Dirent[];
    try {
      names = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    names.sort((a, b) => cmp(a.name, b.name));
    for (const n of names) if (n.isFile() && isMediaPath(n.name) && out.length < MAX_TRACKS) out.push(join(d, n.name));
    for (const n of names) if (n.isDirectory() && !n.name.startsWith('.')) walk(join(d, n.name), depth + 1);
  };
  walk(dir, 0);
  return out;
}

/** The tracks of a playlist file, in order. Missing files and unsupported links are skipped. */
export async function tracksFromPlaylist(path: string): Promise<Track[]> {
  let text: string;
  try {
    text = decodePlaylist(await readFile(path));
  } catch {
    return [];
  }
  const mm = await import('music-metadata');
  const base = dirname(path);
  const out: Track[] = [];
  const ytOn = services().ytMusic;
  for (const e of parsePlaylist(text, path).slice(0, MAX_TRACKS)) {
    const id = youTubeVideoId(e.location) ?? ytmVideoId(e.location);
    // YouTube links are skipped while YouTube Music is turned off (the cover would come from YouTube).
    if (id && !ytOn) continue;
    if (id) {
      const [artist, title] = splitLabel(e.title);
      out.push({
        url: ytmUrl(id),
        title: title || `YouTube ${id}`,
        artist,
        album: '',
        duration: e.duration ?? 0,
        fileName: e.title || id,
        art: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      });
      continue;
    }
    const [ndArtist, ndTitle] = splitLabel(e.title);
    const nd = await ndTrackFromLocation(e.location, ndTitle, ndArtist, e.duration ?? 0);
    if (nd) {
      out.push(nd);
      continue;
    }
    const file = localPath(e.location, base);
    if (!file || !isMediaPath(file)) continue;
    try {
      if (!statSync(file).isFile()) continue;
    } catch {
      continue;
    }
    const [artist, title] = splitLabel(e.title);
    out.push(await trackFromFile(file, mm, { title, artist, duration: e.duration }));
  }
  return out;
}

/** "Artist - Title" → [artist, title]; anything else is all title. */
function splitLabel(label: string | undefined): [string, string] {
  if (!label) return ['', ''];
  const i = label.indexOf(' - ');
  return i > 0 ? [label.slice(0, i).trim(), label.slice(i + 3).trim()] : ['', label.trim()];
}

function localPath(location: string, base: string): string | null {
  if (/^file:/i.test(location)) {
    try {
      return fileURLToPath(location);
    } catch {
      return null;
    }
  }
  // Other URL schemes (http, rtsp…) aren't playable here. A drive letter isn't a scheme.
  if (/^[a-z][\w+.-]+:/i.test(location) && !/^[a-z]:[\\/]/i.test(location)) return null;
  // Playlists written on Windows use backslashes; elsewhere they are path separators too.
  const p = process.platform === 'win32' ? location : location.replace(/\\/g, '/');
  return isAbsolute(p) ? p : resolve(base, p);
}

/** Writes a playlist of the player's tracks. Local files, YouTube Music and Navidrome tracks are written. */
export async function savePlaylist(path: string, items: { url: string; title: string; artist: string; duration: number }[]): Promise<number> {
  const entries: PlaylistWriteEntry[] = [];
  for (const it of items) {
    const file = pathForUrl(it.url);
    const id = ytmVideoId(it.url);
    const location = file ?? (id ? `https://music.youtube.com/watch?v=${id}` : await ndPlaylistLocation(it.url));
    if (location) entries.push({ location, title: it.title, artist: it.artist, duration: it.duration });
  }
  const text = extname(path).toLowerCase() === '.pls' ? writePls(entries) : writeM3u(entries);
  await writeFile(path, text, 'utf8');
  return entries.length;
}
