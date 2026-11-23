// A small Subsonic API client (what Navidrome speaks): token authentication, the browsing calls
// the Navidrome window needs, stars and scrobbles. `fetch` is passed in, so tests can feed it
// recorded answers. https://www.subsonic.org/pages/api.jsp, https://opensubsonic.netlify.app
import { createHash, randomBytes } from 'node:crypto';
import type { NdAlbumList, NdItem, NdLyrics, NdPage } from '../../shared/navidrome';

export const CLIENT_NAME = 'skinamp';
const API_VERSION = '1.16.1';

export interface SubsonicLogin {
  /** Base URL, e.g. https://music.example.com (no /rest). */
  server: string;
  user: string;
  /** md5(password + salt), with its salt: the password itself is never kept. */
  token: string;
  salt: string;
}

export class SubsonicError extends Error {
  constructor(
    message: string,
    readonly code = 0,
  ) {
    super(message);
  }
}

/** The token for a password (Subsonic's "t" and "s" parameters). */
export function makeToken(password: string, salt = randomBytes(8).toString('hex')): { token: string; salt: string } {
  return { token: createHash('md5').update(password + salt, 'utf8').digest('hex'), salt };
}

/** "music.example.com/" → "https://music.example.com"; null when it isn't an http(s) address. */
export function normalizeServer(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^[a-z][\w+.-]*:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    // A URL copied from the web UI ("…/app/#/album/…") still means the server.
    const path = u.pathname.replace(/\/(app|rest)(\/.*)?$/, '').replace(/\/+$/, '');
    return `${u.protocol}//${u.host}${path}`;
  } catch {
    return null;
  }
}

type Json = Record<string, any>;
type Fetch = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

/** A server that doesn't answer an API call in this time is reported as unreachable. */
const TIMEOUT_MS = 30_000;

const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : v && typeof v === 'object' ? [v as Json] : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const join = (...parts: (string | number | undefined)[]) => parts.filter((p) => p !== undefined && p !== '').join(' · ');

export function songItem(s: Json): NdItem {
  return {
    kind: 'song',
    id: str(s.id),
    title: str(s.title) || str(s.path).split('/').pop() || 'Untitled',
    subtitle: join(str(s.displayArtist) || str(s.artist), str(s.album)),
    coverArt: str(s.coverArt) || undefined,
    duration: num(s.duration),
    starred: !!s.starred,
    rating: num(s.userRating),
    artist: str(s.displayArtist) || str(s.artist),
    artistId: str(s.artistId) || undefined,
    album: str(s.album),
    albumId: str(s.albumId) || undefined,
    suffix: str(s.suffix).toLowerCase() || undefined,
    bitRate: num(s.bitRate),
    track: num(s.track),
    year: num(s.year),
  };
}

export function albumItem(a: Json): NdItem {
  const artist = str(a.displayArtist) || str(a.artist);
  return {
    kind: 'album',
    id: str(a.id),
    title: str(a.name) || str(a.title) || 'Untitled',
    subtitle: join(artist, num(a.year) || undefined),
    coverArt: str(a.coverArt) || undefined,
    duration: num(a.duration),
    starred: !!a.starred,
    rating: num(a.userRating),
    artist,
    artistId: str(a.artistId) || undefined,
    year: num(a.year),
    songCount: num(a.songCount),
  };
}

export function artistItem(a: Json): NdItem {
  const n = num(a.albumCount);
  return {
    kind: 'artist',
    id: str(a.id),
    title: str(a.name) || 'Unknown artist',
    subtitle: n === undefined ? '' : `${n} album${n === 1 ? '' : 's'}`,
    coverArt: str(a.coverArt) || undefined,
    starred: !!a.starred,
  };
}

export function playlistItem(p: Json): NdItem {
  const n = num(p.songCount);
  return {
    kind: 'playlist',
    id: str(p.id),
    title: str(p.name) || 'Playlist',
    subtitle: join(n === undefined ? undefined : `${n} song${n === 1 ? '' : 's'}`, str(p.owner)),
    coverArt: str(p.coverArt) || undefined,
    duration: num(p.duration),
    songCount: n,
  };
}

/** An internet radio station; only http(s) streams are kept. */
export function radioItem(r: Json): NdItem | null {
  const stream = httpUrl(str(r.streamUrl));
  if (!stream) return null;
  return {
    kind: 'radio',
    id: str(r.id),
    title: str(r.name) || new URL(stream).host,
    subtitle: new URL(stream).host,
    homePage: httpUrl(str(r.homePageUrl)) ?? undefined,
  };
}

function httpUrl(s: string): string | null {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/** OpenSubsonic structured lyrics → our shape, the synced version first. `offset` (ms) moves every line earlier. */
export function parseLyrics(songId: string, title: string, artist: string, list: Json[]): NdLyrics | null {
  const pick = list.find((l) => l.synced && arr(l.line).length) ?? list.find((l) => arr(l.line).length);
  if (!pick) return null;
  const offset = (num(pick.offset) ?? 0) / 1000;
  const lines = arr(pick.line).map((l) => {
    const start = num(l.start);
    return { start: pick.synced && start !== undefined ? Math.max(0, start / 1000 - offset) : undefined, text: str(l.value) };
  });
  return { songId, title: str(pick.displayTitle) || title, artist: str(pick.displayArtist) || artist, synced: !!pick.synced, lines };
}

const PAGE = 60;

export class Subsonic {
  constructor(
    readonly login: SubsonicLogin,
    private readonly fetch: Fetch,
  ) {}

  /** A /rest URL with the auth parameters (for streams and cover art too). */
  url(method: string, params: Record<string, string | number | boolean | undefined> = {}): string {
    const q = new URLSearchParams({ u: this.login.user, t: this.login.token, s: this.login.salt, v: API_VERSION, c: CLIENT_NAME, f: 'json' });
    for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v));
    return `${this.login.server}/rest/${method}?${q}`;
  }

  async call(method: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<Json> {
    let res: Response;
    try {
      res = await this.fetch(this.url(method, params), { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      const timedOut = (err as Error)?.name === 'TimeoutError';
      throw new SubsonicError(timedOut ? 'The server did not answer' : `Could not reach the server (${(err as Error).message})`);
    }
    if (!res.ok) throw new SubsonicError(res.status === 404 ? 'No Subsonic API at this address' : `The server answered ${res.status}`, res.status);
    let body: Json;
    try {
      body = (await res.json()) as Json;
    } catch {
      throw new SubsonicError('No Subsonic API at this address');
    }
    const r = body?.['subsonic-response'];
    if (!r || typeof r !== 'object') throw new SubsonicError('No Subsonic API at this address');
    if (r.status !== 'ok') {
      const code = Number(r.error?.code) || 0;
      throw new SubsonicError(code === 40 ? 'Wrong username or password' : str(r.error?.message) || 'The server refused the request', code);
    }
    return r as Json;
  }

  /** Checks the login; resolves to the server's name and version. */
  async ping(): Promise<string> {
    const r = await this.call('ping');
    const type = str(r.type);
    const name = type ? type[0].toUpperCase() + type.slice(1) : 'Subsonic server';
    return [name, str(r.serverVersion).replace(/\s*\(.*\)$/, '')].filter(Boolean).join(' ');
  }

  async albumList(type: NdAlbumList, offset = 0): Promise<NdPage> {
    const r = await this.call('getAlbumList2', { type, size: PAGE, offset });
    const items = arr(r.albumList2?.album).map(albumItem);
    return { sections: [{ title: '', layout: 'cards', items }], next: items.length === PAGE ? offset + PAGE : undefined };
  }

  async album(id: string): Promise<NdPage> {
    const a = (await this.call('getAlbum', { id })).album ?? {};
    const songs = arr(a.song).map(songItem);
    return { head: albumItem(a), sections: [{ title: '', layout: 'rows', items: songs }] };
  }

  async artists(): Promise<NdPage> {
    const r = await this.call('getArtists');
    const sections = arr(r.artists?.index).map((ix) => ({ title: str(ix.name), layout: 'cards' as const, items: arr(ix.artist).map(artistItem) }));
    return { sections: sections.filter((s) => s.items.length) };
  }

  async artist(id: string): Promise<NdPage> {
    const a = (await this.call('getArtist', { id })).artist ?? {};
    const albums = arr(a.album).map(albumItem).sort((x, y) => (y.year ?? 0) - (x.year ?? 0));
    return { head: artistItem(a), sections: [{ title: 'Albums', layout: 'cards', items: albums }] };
  }

  async playlists(): Promise<NdPage> {
    const r = await this.call('getPlaylists');
    return { sections: [{ title: '', layout: 'cards', items: arr(r.playlists?.playlist).map(playlistItem) }] };
  }

  async playlist(id: string): Promise<NdPage> {
    const p = (await this.call('getPlaylist', { id })).playlist ?? {};
    return { head: playlistItem(p), sections: [{ title: '', layout: 'rows', items: arr(p.entry).map(songItem) }] };
  }

  async starred(): Promise<NdPage> {
    const s = (await this.call('getStarred2')).starred2 ?? {};
    return {
      sections: [
        { title: 'Songs', layout: 'rows' as const, items: arr(s.song).map(songItem) },
        { title: 'Albums', layout: 'cards' as const, items: arr(s.album).map(albumItem) },
        { title: 'Artists', layout: 'cards' as const, items: arr(s.artist).map(artistItem) },
      ].filter((x) => x.items.length),
    };
  }

  async search(query: string): Promise<NdPage> {
    const r = (await this.call('search3', { query, artistCount: 12, albumCount: 24, songCount: 50 })).searchResult3 ?? {};
    return {
      sections: [
        { title: 'Songs', layout: 'rows' as const, items: arr(r.song).map(songItem) },
        { title: 'Albums', layout: 'cards' as const, items: arr(r.album).map(albumItem) },
        { title: 'Artists', layout: 'cards' as const, items: arr(r.artist).map(artistItem) },
      ].filter((x) => x.items.length),
    };
  }

  async song(id: string): Promise<NdItem> {
    return songItem((await this.call('getSong', { id })).song ?? {});
  }

  /** Every song of an artist, album by album (newest first), up to `max`. */
  async artistSongs(id: string, max = 1000): Promise<NdItem[]> {
    const page = await this.artist(id);
    const out: NdItem[] = [];
    for (const al of page.sections[0]?.items ?? []) {
      if (out.length >= max) break;
      const songs = (await this.album(al.id)).sections[0]?.items ?? [];
      out.push(...songs.slice(0, max - out.length));
    }
    return out;
  }

  async radios(): Promise<NdPage> {
    const r = await this.call('getInternetRadioStations');
    const items = arr(r.internetRadioStations?.internetRadioStation).map(radioItem).filter((x): x is NdItem => !!x);
    return { sections: [{ title: '', layout: 'rows', items }] };
  }

  /** A station's stream address (null when the server doesn't have it). */
  async radioStream(id: string): Promise<string | null> {
    const r = await this.call('getInternetRadioStations');
    const st = arr(r.internetRadioStations?.internetRadioStation).find((x) => str(x.id) === id);
    return st ? httpUrl(str(st.streamUrl)) : null;
  }

  /** 1-5, or 0 to remove the rating. Navidrome rates songs, albums and artists by id. */
  async setRating(id: string, rating: number): Promise<void> {
    await this.call('setRating', { id, rating });
  }

  /**
   * A song's lyrics: OpenSubsonic's getLyricsBySongId (synced when the server has them), else the
   * classic getLyrics by artist and title (plain text). Null when there are none.
   */
  async lyrics(id: string): Promise<NdLyrics | null> {
    const song = await this.song(id);
    const artist = song.artist ?? '';
    try {
      const r = await this.call('getLyricsBySongId', { id });
      const found = parseLyrics(id, song.title, artist, arr(r.lyricsList?.structuredLyrics));
      if (found) return found;
    } catch (err) {
      // Not an OpenSubsonic server (or an older one): try the classic call below.
      if (!(err instanceof SubsonicError)) throw err;
    }
    if (!artist) return null;
    let l: Json;
    try {
      l = (await this.call('getLyrics', { artist, title: song.title })).lyrics ?? {};
    } catch (err) {
      if (err instanceof SubsonicError && err.code) return null; // the server's "not found" and the like
      throw err;
    }
    const text = str(l.value).replace(/\r\n?/g, '\n').trim();
    if (!text) return null;
    return { songId: id, title: song.title, artist, synced: false, lines: text.split('\n').map((t) => ({ text: t })) };
  }

  async setStar(kind: 'song' | 'album' | 'artist', id: string, on: boolean): Promise<void> {
    const key = kind === 'album' ? 'albumId' : kind === 'artist' ? 'artistId' : 'id';
    await this.call(on ? 'star' : 'unstar', { [key]: id });
  }

  /** submission false = "now playing"; true = played (counts as a play, goes to Last.fm and the like). */
  async scrobble(id: string, submission: boolean): Promise<void> {
    await this.call('scrobble', { id, submission, time: submission ? Date.now() : undefined });
  }

  /** The audio as the server serves it (`format: 'raw'` = the file as it is). */
  streamUrl(id: string, transcode: boolean): string {
    return this.url('stream', transcode ? { id, format: 'mp3', maxBitRate: 320, estimateContentLength: true } : { id, format: 'raw' });
  }

  coverUrl(id: string, size?: number): string {
    return this.url('getCoverArt', { id, size });
  }
}
