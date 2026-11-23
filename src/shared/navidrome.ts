// Navidrome (or any Subsonic server) in the player: what the main process, the Navidrome window
// and the player share. Songs play from `media://nd/<songId>`: the main process streams them
// from the server, so the server's credentials never reach a renderer.

export type NdKind = 'song' | 'album' | 'artist' | 'playlist' | 'radio';

export interface NdItem {
  kind: NdKind;
  id: string;
  title: string;
  /** Second line: artist and album for a song, artist and year for an album, and so on. */
  subtitle: string;
  /** Cover art id (getCoverArt). */
  coverArt?: string;
  /** Seconds (songs, albums, playlists). */
  duration?: number;
  starred?: boolean;
  /** Songs and albums: the user's rating, 1-5 (0 or missing: not rated). */
  rating?: number;
  artist?: string;
  artistId?: string;
  album?: string;
  albumId?: string;
  /** Songs: file suffix and bitrate (kbps), to decide whether the server has to transcode. */
  suffix?: string;
  bitRate?: number;
  track?: number;
  year?: number;
  songCount?: number;
  /** Internet radio stations: the station's home page. */
  homePage?: string;
}

export interface NdSection {
  title: string;
  layout: 'rows' | 'cards';
  items: NdItem[];
}

export interface NdPage {
  /** Album, artist and playlist pages: the page's own item, for the header. */
  head?: NdItem;
  sections: NdSection[];
  /** Album lists: the offset of the next page, when there may be more. */
  next?: number;
}

export interface NdAccount {
  connected: boolean;
  server?: string;
  user?: string;
  /** e.g. "Navidrome 0.64.2". */
  serverName?: string;
}

/** A song's lyrics. Synced lyrics have a start time (seconds) on every line. */
export interface NdLyrics {
  songId: string;
  title: string;
  artist: string;
  synced: boolean;
  lines: { start?: number; text: string }[];
}

/** getAlbumList2 types the window offers. */
export const ND_ALBUM_LISTS = ['newest', 'recent', 'frequent', 'random', 'starred', 'alphabeticalByName'] as const;
export type NdAlbumList = (typeof ND_ALBUM_LISTS)[number];

export type NdQueueMode = 'play' | 'next' | 'queue';

/** What the Navidrome window asks the player to play or queue. */
export interface NdEnqueueRequest {
  mode: NdQueueMode;
  /** Songs as they are (for 'play', `start` is the one to begin with). */
  songs?: NdItem[];
  start?: number;
  /** A whole album, playlist or artist (all their albums). */
  albumId?: string;
  playlistId?: string;
  artistId?: string;
}

export const ND_HOST = 'nd';
export const ND_ART_HOST = 'nd-art';
/** Internet radio stations saved on the server: `media://nd-radio/<stationId>`. */
export const ND_RADIO_HOST = 'nd-radio';

/** Ids are the server's; Navidrome's are short base62 strings, other servers use numbers or paths. */
export const isNdId = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 200 && /^[\w.~:=+-]+$/.test(s);

/** A song's player URL; `transcode` asks the server for MP3 (formats Chromium can't play). */
export const ndUrl = (id: string, transcode = false) => `media://${ND_HOST}/${encodeURIComponent(id)}${transcode ? '?mp3' : ''}`;

export const ndRadioUrl = (id: string) => `media://${ND_RADIO_HOST}/${encodeURIComponent(id)}`;
export const isNdRadioUrl = (url: string) => url.startsWith(`media://${ND_RADIO_HOST}/`);

/** The song id of a `media://nd/…` URL, or null. */
export function ndSongId(url: string): string | null {
  const m = /^media:\/\/nd\/([^/?#]+)/.exec(url);
  if (!m) return null;
  try {
    const id = decodeURIComponent(m[1]);
    return isNdId(id) ? id : null;
  } catch {
    return null;
  }
}

/** Cover art as the player and the window load it. */
export const ndArtUrl = (coverArt: string, size?: number) =>
  `media://${ND_ART_HOST}/${encodeURIComponent(coverArt)}${size ? `?size=${Math.round(size)}` : ''}`;
