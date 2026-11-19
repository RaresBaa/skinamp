// Contract between main process, preload and renderer.

export interface Track {
  /** Opaque URL served by the app's media protocol (never a raw file path). */
  url: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds; 0 when unknown until the media element loads it. */
  duration: number;
  fileName: string;
  /** data: URL of embedded cover art, if any. */
  cover?: string;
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
  /** Where it came from: a WMP .wmz, a Winamp classic .wsz, a K-Jöfol skin, or made as a .skinamp. */
  kind: 'native' | 'wmp' | 'winamp' | 'kjofol';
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
  importSkins(): void;
  openFolder(): void;
  onChanged(cb: () => void): void;
}

export type ContextAction =
  | 'open-files'
  | 'load-subtitles'
  | 'load-skin'
  | 'import-skins'
  | 'default-skin'
  | 'toggle-on-top'
  | 'minimize'
  | 'quit';

export interface PlayerApi {
  platform: NodeJS.Platform;
  /** Shows an open dialog and returns the picked tracks. */
  openFiles(): Promise<Track[]>;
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
  /** While a window is click-through: the pointer position over it (window coords). */
  onPointer(cb: (target: string | null, x: number, y: number) => void): void;
  /** Called when the user drops a skin (.skinamp, .wmz, .wsz) on a window. */
  onSkinDropped(cb: (skin: SkinFile) => void): void;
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
    /** true = clicks pass through to whatever is behind the window. */
    setClickThrough(ignore: boolean, target?: string): void;
    setSkipTaskbar(skip: boolean, target?: string): void;
    minimize(target?: string): void;
    close(target?: string): void;
    show(target?: string): void;
    /** Main window only: cover the whole display (true) or restore the previous bounds. */
    setFullscreen(on: boolean): void;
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
