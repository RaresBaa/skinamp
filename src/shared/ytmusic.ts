import type { Track } from './api';

// YouTube Music: the data model shared by the main process (InnerTube client), the
// YouTube Music window and the player. Everything here is plain data (structured-clone safe).

export type YtItemKind = 'song' | 'video' | 'album' | 'artist' | 'playlist' | 'other';

/** A linked name (an artist or album) inside an item's subtitle. */
export interface YtRef {
  name: string;
  /** browseId of its page, when it has one. */
  id?: string;
}

export interface YtItem {
  kind: YtItemKind;
  title: string;
  /** Everything else the row shows ("Daft Punk • Random Access Memories • 5:38"). */
  subtitle: string;
  /** Small thumbnail (≤ 226 px) for lists and cards. */
  thumbnail?: string;
  /** Playable: songs and videos. */
  videoId?: string;
  /** Playable: plays with a picture (a music video or an upload), not an audio-only track. Undefined when YouTube doesn't say. */
  picture?: boolean;
  /** A playlist the item plays (album / playlist play buttons, or the song's own context). */
  playlistId?: string;
  /** Page to open: album (MPRE…), artist (UC…), playlist (VL…). */
  browseId?: string;
  browseParams?: string;
  artists: YtRef[];
  album?: YtRef;
  /** Seconds; 0 when not shown. */
  duration: number;
  /** Songs: in the signed-in account's liked songs. Undefined when the page doesn't say. */
  liked?: boolean;
  /** A row of a playlist page: its entry in that playlist (needed to remove or move it). */
  setVideoId?: string;
}

export interface YtSection {
  title: string;
  /** Rows (songs, search results) or cards (carousels). */
  layout: 'list' | 'cards';
  items: YtItem[];
  /** Opens the full list ("See all", "Top songs"). */
  more?: { browseId: string; params?: string };
  /** Token for loading more rows into this section. */
  continuation?: string;
}

export interface YtPage {
  title: string;
  subtitle: string;
  thumbnail?: string;
  /** Album / playlist / artist description. */
  description?: string;
  sections: YtSection[];
  /** The page's own "Play" (album, playlist) and "Radio" / "Mix" (artist) endpoints. */
  play?: { videoId?: string; playlistId?: string; params?: string };
  radio?: { videoId?: string; playlistId?: string; params?: string };
  /** A playlist page of the signed-in account's own: it can be renamed, edited and deleted. */
  editable?: boolean;
}

/** A song's lyrics. Synced lyrics have a start time (seconds) on every line. */
export interface YtLyrics {
  videoId: string;
  synced: boolean;
  lines: { start?: number; text: string }[];
  /** "Source: Musixmatch" and the like. */
  source?: string;
}

/** One of the account's own playlists, as "Add to playlist" offers it. */
export interface YtPlaylistTarget {
  playlistId: string;
  title: string;
  /** It already has (all of) the songs being added. */
  contains: boolean;
}

/** A change to one of the account's playlists. */
export type YtPlaylistEdit =
  | { type: 'add'; videoIds: string[] }
  /** Adds every song of another playlist or album. */
  | { type: 'addPlaylist'; sourceId: string }
  | { type: 'remove'; items: { videoId: string; setVideoId: string }[] }
  /** Moves an entry before another one (`before` omitted: to the end). */
  | { type: 'move'; setVideoId: string; before?: string }
  | { type: 'rename'; title: string };

/** Rows appended by a continuation, and the token for the next batch. */
export interface YtMore {
  items: YtItem[];
  continuation?: string;
}

export interface YtAccount {
  signedIn: boolean;
  name?: string;
  /** Avatar image URL. */
  photo?: string;
}

export type YtSearchFilter = 'all' | 'songs' | 'videos' | 'albums' | 'artists' | 'playlists';

/** How tracks picked in the YouTube Music window go into the player's playlist. */
export type YtQueueMode = 'play' | 'next' | 'queue';

/** The hidden YouTube Music player's state, as its page reports it. */
export interface YtPlayerStatus {
  /** The video the page is on, or '' when unknown. */
  videoId: string;
  state: 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';
  position: number;
  duration: number;
  /** An ad is playing (shown as buffering; never skipped or blocked). */
  ad: boolean;
  /** YouTube offers its "Skip ad" button for the current ad. */
  adSkippable?: boolean;
  error?: string;
  sampleRate?: number;
  /** The page shows a moving picture (a music video, or an ad), streamed to the player. */
  video?: boolean;
}

/**
 * Sets up the WebRTC connection that carries the hidden page's video to the player.
 * The page offers (sid numbers its attempts); the player answers, or says hello when it
 * (re)starts so the page offers again.
 */
export type YtVideoSignal = { type: 'hello' } | { type: 'offer' | 'answer'; sid: number; sdp: string };

export type YtPlayerCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'stop' }
  /** Presses YouTube's own "Skip ad" button, when YouTube shows it. */
  | { type: 'skipAd' }
  | { type: 'seek'; seconds: number }
  | { type: 'volume'; volume: number; muted: boolean }
  | { type: 'rate'; rate: number }
  | { type: 'eq'; enabled: boolean; gains: number[]; preamp: number; balance: number };

/** The player's playlist entry URL for a YouTube Music video. */
export const YTM_SCHEME = 'ytm:';
export const ytmUrl = (videoId: string) => `${YTM_SCHEME}${videoId}`;
export const ytmVideoId = (url: string): string | null => {
  const m = /^ytm:([\w-]{6,20})$/.exec(url);
  return m ? m[1] : null;
};

/** A larger version of a YouTube Music thumbnail URL (for cover art). */
export function largeThumbnail(url: string, size = 544): string {
  // lh3/yt3.googleusercontent.com: "=w60-h60-l90-rj" → "=w544-h544-l90-rj"
  if (/googleusercontent\.com|ggpht\.com/.test(url)) return url.replace(/=w\d+-h\d+/, `=w${size}-h${size}`);
  // i.ytimg.com video thumbnails
  return url.replace(/\/(default|mqdefault|sddefault|hq720)\.jpg/, '/hqdefault.jpg');
}

/** A playable item as a playlist entry for the player. */
export function itemToTrack(it: YtItem): Track | null {
  if (!it.videoId) return null;
  const artist = it.artists.map((a) => a.name).join(', ');
  return {
    url: ytmUrl(it.videoId),
    title: it.title,
    artist,
    album: it.album?.name ?? '',
    duration: it.duration || 0,
    fileName: artist ? `${artist} - ${it.title}` : it.title,
    art: it.thumbnail ? largeThumbnail(it.thumbnail) : undefined,
  };
}
