// Contract between main process, preload and renderer.

import type { NdAccount, NdAlbumList, NdEnqueueRequest, NdItem, NdLyrics, NdPage, NdPlaylistEntry, NdQueueMode, NdSongSource } from './navidrome';
import type { YtAccount, YtItem, YtLyrics, YtMore, YtPage, YtPlayerCommand, YtPlayerStatus, YtPlaylistEdit, YtPlaylistTarget, YtQueueMode, YtSearchFilter, YtVideoSignal } from './ytmusic';

export interface Track {
  /**
   * Opaque URL served by the app's media protocol (never a raw file path; media://nd/<id> for a
   * Navidrome song), or ytm:<videoId>.
   */
  url: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds; 0 when unknown until the media element loads it. */
  duration: number;
  fileName: string;
  /** data: URL of embedded cover art, if any. */
  cover?: string;
  /** Remote artwork (YouTube Music, or a media:// URL for Navidrome), fetched into `cover` when the track plays. */
  art?: string;
  /** Audio bitrate in kbps, sample rate in Hz and channel count, when the file says. */
  bitrate?: number;
  sampleRate?: number;
  channels?: number;
}

/** One stream of a media file, as ffmpeg reports it. */
export interface MediaStreamInfo {
  kind: 'video' | 'audio' | 'subtitle';
  /** Index among the file's streams of the same kind. */
  index: number;
  codec: string;
  /** ISO 639 language code, or '' when unknown. */
  lang: string;
  title: string;
  channels?: number;
  isDefault: boolean;
  /** Video/audio: Chromium decodes it itself. Subtitles: text-based, so it can be shown. */
  supported: boolean;
}

export interface MediaInfo {
  /** Seconds; 0 when unknown. */
  duration: number;
  /** ffmpeg's demuxer name, e.g. "matroska,webm" or "avi". */
  container: string;
  streams: MediaStreamInfo[];
  /** Chromium can't play the file as is (container or default codecs). */
  needsTranscode: boolean;
}

/** A subtitle file found next to a media file (same base name). */
export interface SidecarSubtitle {
  id: number;
  label: string;
  lang: string;
}

export interface TrackDetails {
  /** null when ffmpeg isn't available or couldn't read the file. */
  info: MediaInfo | null;
  ffmpeg: boolean;
  sidecars: SidecarSubtitle[];
}

export type SubtitleFormat = 'srt' | 'vtt' | 'ass';

export interface SubtitleFile {
  label: string;
  lang: string;
  format: SubtitleFormat;
  text: string;
}

/** What the context menu's Audio / Subtitles submenus show. */
export interface MediaMenuInfo {
  audio: string[];
  audioIndex: number;
  subtitles: string[];
  /** -1 = off */
  subtitleIndex: number;
  hasTrack: boolean;
  /** The playing track shows a picture (fullscreen is possible). */
  hasVideo: boolean;
}

export interface SkinFile {
  name: string;
  path: string;
  bytes: Uint8Array;
}

/** One skin in the library, as the library browser shows it. */
export interface LibraryEntry {
  name: string;
  path: string;
  /** Where it came from: a WMP .wmz, a Winamp classic .wsz, a K-Jöfol skin, a VLC .vlt, or made as a .skinamp. */
  kind: 'native' | 'wmp' | 'winamp' | 'kjofol' | 'vlc';
  author?: string;
  description?: string;
  /** data: URL of the package's preview image. */
  preview?: string;
  /** The package could not be read. */
  broken: boolean;
}

/** window.library in the library browser window. */
export interface LibraryBrowserApi {
  list(): Promise<{ entries: LibraryEntry[]; current: string | null } | null>;
  /** Loads a library skin in the player; null = the built-in skin. */
  apply(path: string | null): void;
  /** Asks for confirmation, then moves the package to the trash. */
  remove(path: string): Promise<boolean>;
  /** The import dialog. Dropping skin files on the window imports them too (libraryPreload.ts). */
  importSkins(): void;
  openFolder(): void;
  onChanged(cb: () => void): void;
}

/** What the YouTube Music window asks the player to play or queue. */
export interface YtEnqueueRequest {
  mode: YtQueueMode;
  /** Songs to add as they are (for 'play', `start` is the one to begin with). */
  items?: YtItem[];
  start?: number;
  /** A playlist or album to add in full. */
  playlistId?: string;
  /** A song whose radio to add (the song first). */
  radio?: string;
  /** A queue endpoint as a page gives it (an artist's "Mix" / "Shuffle"). */
  queue?: { videoId?: string; playlistId?: string; params?: string };
}

/** window.ytm in the YouTube Music window. */
export interface YtMusicWindowApi {
  account(): Promise<YtAccount>;
  signIn(): void;
  signOut(): Promise<void>;
  home(): Promise<YtPage>;
  search(query: string, filter: YtSearchFilter): Promise<YtPage>;
  suggestions(query: string): Promise<string[]>;
  browse(browseId: string, params?: string): Promise<YtPage>;
  library(which: 'liked' | 'playlists' | 'albums' | 'artists' | 'songs' | 'history'): Promise<YtPage>;
  more(token: string): Promise<YtMore>;
  /** Resolves to the number of tracks added. */
  enqueue(req: YtEnqueueRequest): Promise<number>;
  onAccountChanged(cb: () => void): void;
  /** An ad plays in the hidden player (and whether YouTube lets it be skipped). */
  onAd(cb: (ad: boolean, skippable: boolean) => void): void;
  /** Presses YouTube's own "Skip ad" button. */
  skipAd(): void;
  /** The video the player is on ('' when it isn't playing YouTube Music). */
  onNowPlaying(cb: (videoId: string) => void): void;
  /** Likes or unlikes a song; resolves to its new status. */
  setLike(videoId: string, liked: boolean): Promise<boolean>;
  /** A song was liked or unliked (here, from the player, or looked up when it started playing). */
  onLiked(cb: (videoId: string, liked: boolean) => void): void;
  /** Ctrl+Shift+Y: put the cursor in the search box. */
  onFocusSearch(cb: () => void): void;
  /** A song's lyrics (null: YouTube Music has none). */
  lyrics(videoId: string): Promise<YtLyrics | null>;
  /** While on: the player's position in the YouTube Music song it plays (for synced lyrics). */
  watchPosition(on: boolean): void;
  onPosition(cb: (videoId: string, seconds: number) => void): void;
  /** The player menu's "Lyrics…". */
  onShowLyrics(cb: () => void): void;
  /** The account's own playlists (signed in), for "Add to playlist". */
  playlistTargets(videoIds: string[]): Promise<YtPlaylistTarget[]>;
  /** A new private playlist with these songs, or a copy of `sourceId`; resolves to its id. */
  createPlaylist(title: string, videoIds?: string[], sourceId?: string): Promise<string>;
  deletePlaylist(playlistId: string): Promise<void>;
  editPlaylist(playlistId: string, edit: YtPlaylistEdit): Promise<void>;
  /** The YouTube Music songs in the player's playlist, in order. */
  playerSongs(): Promise<string[]>;
}

/** window.api.ytm in the player: the hidden YouTube Music page that plays ytm: tracks. */
export interface YtPlayerApi {
  load(videoId: string, autoplay: boolean): void;
  /** Gapless: gets the track that plays next ready in a second, muted page. */
  preload(videoId: string): void;
  command(cmd: YtPlayerCommand): void;
  /** A YouTube Music image as a data: URL. */
  cover(url: string): Promise<string | null>;
  /** More tracks for a radio queue (its continuation token from onQueue). */
  more(token: string): Promise<{ tracks: Track[]; continuation?: string }>;
  onStatus(cb: (s: YtPlayerStatus) => void): void;
  onFrame(cb: (freq: Uint8Array, wave: Uint8Array) => void): void;
  /** The video connection's set-up, to and from the hidden page. */
  videoSignal(m: YtVideoSignal): void;
  onVideoSignal(cb: (m: YtVideoSignal) => void): void;
  /** Tracks sent from the YouTube Music window; `continuation` extends a radio. */
  onQueue(cb: (tracks: Track[], mode: YtQueueMode, start: number, continuation?: string) => void): void;
  openWindow(): void;
  /** Starts a radio from a YouTube Music song, or from the first song a search finds; resolves to the number of tracks. */
  radio(seed: { videoId?: string; query?: string }): Promise<number>;
  /** Likes the song, or unlikes it if it's liked; resolves to the new status. Rejects when signed out. */
  toggleLike(videoId: string): Promise<boolean>;
  /** Browsing for the panel inside skins: account, home, search, browse, library, more, lyrics, enqueue. */
  lib(method: string, ...args: unknown[]): Promise<unknown>;
}

/** A Ctrl+K quick search hit: an entry of the player's playlist, or a YouTube Music song. */
export interface QuickResult {
  source: 'playlist' | 'youtube' | 'navidrome';
  /** playlist: the entry's index. */
  index?: number;
  /** youtube, navidrome: the song as a playlist entry. */
  track?: Track;
  title: string;
  subtitle: string;
  duration: number;
  thumbnail?: string;
}

/** window.qs in the Ctrl+K quick search window. */
export interface QuickSearchApi {
  services(): Promise<ServiceSettings>;
  playlist(query: string): Promise<QuickResult[]>;
  youtube(query: string): Promise<QuickResult[]>;
  /** Songs on the Navidrome server (rejects when it isn't connected). */
  navidrome(query: string): Promise<QuickResult[]>;
  /** Plays the pick (`queue`: Shift+Enter, queues it instead) and closes the box. */
  choose(r: QuickResult, queue: boolean): void;
  close(): void;
  /** The box was opened again: start over. */
  onReset(cb: () => void): void;
}

/** window.nd in the Navidrome window. */
export interface NavidromeWindowApi {
  account(): Promise<NdAccount>;
  /** Checks the login with the server and keeps it; rejects with a message to show. */
  connect(server: string, user: string, password: string): Promise<NdAccount>;
  disconnect(): Promise<void>;
  albums(list: NdAlbumList, offset: number): Promise<NdPage>;
  album(id: string): Promise<NdPage>;
  artist(id: string): Promise<NdPage>;
  playlist(id: string): Promise<NdPage>;
  artists(): Promise<NdPage>;
  playlists(): Promise<NdPage>;
  starred(): Promise<NdPage>;
  search(query: string): Promise<NdPage>;
  /** The internet radio stations saved on the server. */
  radios(): Promise<NdPage>;
  /** A song's lyrics (null: the server has none). */
  lyrics(songId: string): Promise<NdLyrics | null>;
  /** 1-5, or 0 to remove the rating. */
  rate(id: string, rating: number): Promise<void>;
  /** While on: the player's position in the Navidrome song it plays (for synced lyrics). */
  watchPosition(on: boolean): void;
  onPosition(cb: (songId: string, seconds: number) => void): void;
  onRated(cb: (id: string, rating: number) => void): void;
  onShowLyrics(cb: () => void): void;
  /** The player asks to save its playlist (these songs) as a server playlist. */
  onSaveQueue(cb: (songIds: string[]) => void): void;
  /** Resolves to the number of tracks added. */
  enqueue(req: NdEnqueueRequest): Promise<number>;
  /** Stars or unstars; resolves to the new status. */
  setStar(kind: 'song' | 'album' | 'artist', id: string, on: boolean): Promise<boolean>;
  onAccountChanged(cb: () => void): void;
  /** The song the player is on ('' when it isn't playing a Navidrome song). */
  onNowPlaying(cb: (songId: string) => void): void;
  onStarred(cb: (id: string, starred: boolean) => void): void;
  onFocusSearch(cb: () => void): void;

  // Editing the server's playlists (the owner's own; the server checks too).
  /** A new playlist, with songs when `songs` is given; resolves to it. */
  createPlaylist(name: string, songs?: NdSongSource): Promise<NdItem>;
  updatePlaylist(id: string, change: { name?: string; comment?: string; public?: boolean }): Promise<void>;
  deletePlaylist(id: string): Promise<void>;
  /** Adds songs at the end; resolves to how many. */
  addToPlaylist(id: string, songs: NdSongSource): Promise<number>;
  /** Rejects when the entries aren't where the page saw them (the playlist changed on the server). */
  removeFromPlaylist(id: string, entries: NdPlaylistEntry[]): Promise<void>;
  /** The playlist's songs in a new order (the same songs, or it rejects). */
  reorderPlaylist(id: string, songIds: string[]): Promise<void>;

  // Podcasts (servers that have them).
  podcasts(): Promise<NdPage>;
  podcast(id: string): Promise<NdPage>;
  addPodcast(feedUrl: string): Promise<void>;
  deletePodcast(id: string): Promise<void>;
  refreshPodcasts(): Promise<void>;
  /** Asks the server to download an episode, so it can be played. */
  downloadEpisode(id: string): Promise<void>;
}

/** window.api.nd in the player. */
export interface NdPlayerApi {
  /** submission false: "now playing" ('' = not a Navidrome song); true: played long enough to count. */
  scrobble(songId: string, submission: boolean): void;
  /** Stars the song, or unstars it if it's starred; resolves to the new status. */
  toggleStar(songId: string): Promise<boolean>;
  /** Tracks sent from the Navidrome window. */
  onQueue(cb: (tracks: Track[], mode: NdQueueMode, start: number) => void): void;
  openWindow(): void;
  /** The Navidrome window's lyrics page wants the position (on) or no longer does (off). */
  onWatchPosition(cb: (on: boolean) => void): void;
  position(songId: string, seconds: number): void;
  /** Opens the Navidrome window to save these songs (the player's playlist) as a playlist on the server. */
  saveQueue(songIds: string[]): void;
  /** The in-skin library panel's calls for Navidrome (src/main/navidrome/panel.ts). */
  lib(method: string, ...args: unknown[]): Promise<unknown>;
}

export type ContextAction =
  | 'open-files'
  | 'open-folder'
  | 'load-playlist'
  | 'save-playlist'
  | 'load-subtitles'
  | 'load-skin'
  | 'import-skins'
  | 'default-skin'
  | 'play-pause'
  | 'stop'
  | 'next'
  | 'previous'
  | 'volume-up'
  | 'volume-down'
  | 'mute'
  | 'seek-forward'
  | 'seek-back'
  | 'fullscreen'
  | 'toggle-video'
  | 'toggle-milkdrop'
  | 'ytm-radio'
  | 'ytm-like'
  | 'ytm-browse'
  | 'nd-save-queue';

/** The online services and whether each is on. Off = no windows, no network, menus hidden. */
export interface ServiceSettings {
  ytMusic: boolean;
  navidrome: boolean;
}

export interface PlayerApi {
  platform: NodeJS.Platform;
  /** Shows an open dialog and returns the picked tracks. */
  openFiles(): Promise<Track[]>;
  /** Folder picker; the media files in the chosen folders (recursively), in name order. */
  openFolder(): Promise<Track[]>;
  /** Open dialog for an .m3u / .m3u8 / .pls / .xspf playlist; null if cancelled. */
  loadPlaylist(): Promise<Track[] | null>;
  /** Save dialog; writes the local files and YouTube Music tracks of `items`. Null if cancelled. */
  savePlaylist(items: { url: string; title: string; artist: string; duration: number }[]): Promise<{ path: string; count: number } | null>;
  /** Shows an open dialog for a skin (.skinamp, .wmz or .wsz); null if cancelled. */
  pickSkin(): Promise<SkinFile | null>;
  /** Multi-select dialog of .wmz / .wsz files to convert into the library. */
  pickSkinsToImport(): Promise<SkinFile[]>;
  /** Saves a .skinamp package into the skin library; `remember` makes it the startup skin. */
  saveToLibrary(fileName: string, bytes: Uint8Array, remember: boolean): Promise<string>;
  listLibrary(): Promise<{ name: string; path: string }[]>;
  loadLibrarySkin(path: string): Promise<SkinFile | null>;
  /** Serves an html-engine package over skin://; returns its entry URL. */
  mountHtmlSkin(bytes: Uint8Array): Promise<string>;
  unmountHtmlSkin(url: string): void;
  /** Called when a skin is chosen from the context menu's Skins submenu. */
  onLibrarySkinChosen(cb: (path: string) => void): void;
  /** Skin restored from the previous session, if any. */
  lastSkin(): Promise<SkinFile | null>;
  forgetSkin(): Promise<void>;
  /** Media files passed on the command line. */
  initialTracks(): Promise<Track[]>;

  /** Called when the user drops media files on a window. */
  onTracksAdded(cb: (tracks: Track[]) => void): void;
  /** The main process asks for the playlist (Ctrl+K, saving it to YouTube Music). */
  onPlaylistRequest(cb: () => Track[]): void;
  /** Ctrl+K picks: an entry of the playlist (`queue`: play it next instead), or songs to play / queue. */
  onQuickPick(entry: (index: number, queue: boolean) => void, tracks: (tracks: Track[], queue: boolean) => void): void;
  /** While a window is click-through: the pointer position over it (window coords). */
  onPointer(cb: (target: string | null, x: number, y: number) => void): void;
  /** While trackDrag(true): the cursor in screen coordinates. Returns an unsubscribe function. */
  onDragPointer(cb: (x: number, y: number) => void): () => void;
  /** Called when the user drops a skin (.skinamp, .wmz, .wsz) on a window. */
  onSkinDropped(cb: (skin: SkinFile) => void): void;
  /** Skins dropped on the Skin Library window, to convert into the library. */
  onImportSkins(cb: (files: SkinFile[]) => void): void;
  /** Called when a context-menu entry is chosen (renderer-handled actions). */
  onMenuAction(cb: (action: ContextAction) => void): void;
  showContextMenu(target?: string): void;

  /** Media details beyond tags: streams (via ffmpeg), sidecar subtitles. */
  media: {
    details(url: string): Promise<TrackDetails>;
    /**
     * URL that streams the track through ffmpeg from `start` seconds with audio stream `audio`.
     * `exact` re-encodes the video so it can start between keyframes.
     */
    streamUrl(url: string, start: number, audio: number, exact?: boolean): string;
    /** Where a stream asked to start at `t` really starts (a keyframe at or before `t`). */
    streamStart(url: string, t: number): Promise<number>;
    sidecarSubtitle(url: string, id: number): Promise<SubtitleFile | null>;
    /** An embedded text subtitle stream, converted to WebVTT. */
    embeddedSubtitle(url: string, index: number): Promise<string | null>;
    pickSubtitle(): Promise<SubtitleFile | null>;
    /** Called when the user drops subtitle files on a window. */
    onSubtitlesDropped(cb: (files: SubtitleFile[]) => void): void;
    /** Keeps the context menu's Audio / Subtitles submenus current. */
    setMenuInfo(info: MediaMenuInfo): void;
    /** A track was chosen in the context menu. */
    onTrackChosen(cb: (kind: 'audio' | 'subtitle', index: number) => void): void;
  };

  /**
   * Window operations. Without `target` they act on the main window; with a
   * "view:…" name they act on an extra skin-view window opened by the renderer.
   */
  window: {
    setSize(width: number, height: number, target?: string): void;
    getPosition(target?: string): Promise<[number, number]>;
    setPosition(x: number, y: number, target?: string): void;
    /** A native skin's window ("skinwin:…"): move and resize at once; shows it the first time. */
    setBounds(x: number, y: number, width: number, height: number, target: string): void;
    /** Closes the windows a native skin opened (its mount id: the host of its skin:// URL). */
    closeSkinWindows(mount: string): void;
    /** true = clicks pass through to whatever is behind the window. */
    setClickThrough(ignore: boolean, target?: string): void;
    /**
     * During a skin's window drag: the main process polls the cursor and reports it through
     * onDragPointer (a fast drag leaves the window, and then no mousemoves arrive).
     */
    trackDrag(on: boolean): void;
    setSkipTaskbar(skip: boolean, target?: string): void;
    /** After filling a view window's document: lets its file drops work again (viewPreload.ts). */
    armDrops(target: string): void;
    minimize(target?: string): void;
    close(target?: string): void;
    show(target?: string): void;
    /** Main window only: cover the whole display (true) or restore the previous bounds. */
    setFullscreen(on: boolean): void;
  };

  ytm: YtPlayerApi;
  nd: NdPlayerApi;

  /** Which online services are turned on (right-click → Settings). */
  services: {
    get(): Promise<ServiceSettings>;
    onChanged(cb: (s: ServiceSettings) => void): void;
  };

  /** Dev flags from the command line (--screenshot=…, --autoplay, --import). */
  devOptions(): { screenshot: boolean; autoplay: boolean; importSkin?: boolean; logInput?: boolean };
  /** Dev helper: capture the window to the --screenshot path, print `info`, then quit. */
  captureScreenshot(info: string): Promise<void>;
}

declare global {
  interface Window {
    api: PlayerApi;
  }
}
