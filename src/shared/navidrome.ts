// Navidrome (or any Subsonic server) in the player: what the main process, the Navidrome window
// and the player share. Songs play from `media://nd/<songId>`: the main process streams them
// from the server, so the server's credentials never reach a renderer.

/** `podcast` is a channel, `episode` one of its episodes. */
export type NdKind = 'song' | 'album' | 'artist' | 'playlist' | 'radio' | 'podcast' | 'episode';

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
  /** Internet radio stations: the station's home page. Podcasts: the feed address. */
  homePage?: string;
  /** Playlists: who owns it, and whether the signed-in user may change it (the owner, not a smart playlist). */
  owner?: string;
  editable?: boolean;
  public?: boolean;
  /** Playlist comment, podcast / episode description. */
  comment?: string;
  /** Episodes: the id to stream (only once the server has downloaded it), the channel, and the server's status. */
  streamId?: string;
  channelId?: string;
  status?: NdEpisodeStatus;
}

/** A podcast episode's state on the server; only `completed` ones can be played. */
export type NdEpisodeStatus = 'new' | 'downloading' | 'completed' | 'error' | 'deleted' | 'skipped';

/** Whether an item goes to the player: songs, stations, and episodes the server has downloaded. */
export function ndPlayable(it: NdItem): boolean {
  if (it.kind === 'song' || it.kind === 'radio') return true;
  return it.kind === 'episode' && !!it.streamId && (!it.status || it.status === 'completed');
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
  /** Shown instead of the sections (e.g. the server has no podcasts). */
  notice?: string;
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
  /** A whole album, playlist or artist (all their albums), or a podcast's downloaded episodes. */
  albumId?: string;
  playlistId?: string;
  artistId?: string;
  podcastId?: string;
}

/** Songs to put in a server playlist: as given, or all of an album, artist or other playlist. */
export interface NdSongSource {
  songIds?: string[];
  albumId?: string;
  artistId?: string;
  playlistId?: string;
}

/** A playlist entry to remove: its position, and the song expected there (so a stale page can't remove the wrong one). */
export interface NdPlaylistEntry {
  index: number;
  songId: string;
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

/**
 * Podcast episodes: `media://nd-ep/<streamId>`, streamed like songs but not songs to the server
 * (no scrobbles, no stars), so they have a host of their own.
 */
export const ND_EPISODE_HOST = 'nd-ep';
export const ndEpisodeUrl = (streamId: string, transcode = false) => `media://${ND_EPISODE_HOST}/${encodeURIComponent(streamId)}${transcode ? '?mp3' : ''}`;
export const isNdRadioUrl = (url: string) => url.startsWith(`media://${ND_RADIO_HOST}/`);

/** The song id of a `media://nd/…` URL, or null. */
export function ndSongId(url: string): string | null {
  return idIn(/^media:\/\/nd\/([^/?#]+)/.exec(url));
}
/** The stream id of a podcast episode's `media://nd-ep/…` URL, or null. */
export function ndEpisodeId(url: string): string | null {
  return idIn(/^media:\/\/nd-ep\/([^/?#]+)/.exec(url));
}
/** Anything streamed from the server: a song or an episode (stations aren't the server's files). */
export const isNdStream = (url: string) => !!(ndSongId(url) ?? ndEpisodeId(url));
function idIn(m: RegExpExecArray | null): string | null {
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
