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

export interface SkinFile {
  name: string;
  path: string;
  bytes: Uint8Array;
}

export type ContextAction =
  | 'open-files'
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
  /** Shows an open dialog for a skin (.skinamp or .wmz); null if cancelled. */
  pickSkin(): Promise<SkinFile | null>;
  /** Multi-select dialog of .wmz files to convert into the library. */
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
  /** Called when the user drops a .wmz skin on a window. */
  onSkinDropped(cb: (skin: SkinFile) => void): void;
  /** Called when a context-menu entry is chosen (renderer-handled actions). */
  onMenuAction(cb: (action: ContextAction) => void): void;
  showContextMenu(target?: string): void;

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
