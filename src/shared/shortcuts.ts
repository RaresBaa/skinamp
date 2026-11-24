// The player's own keyboard shortcuts: one table for the key handling (main process), the
// accelerator hints in the player menu and the F1 list.
//
// They all use Ctrl (or a function key), so they never take a skin's own bare-key hotkeys
// (Winamp's z x c v b, WMP's and VLC's). Text-editing keys (Ctrl+A/C/V/X/Z/Y, Ctrl+arrows…)
// are only taken in the player's windows, never in the YouTube Music or skin library windows.

export type ShortcutAction =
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
  | 'open-files'
  | 'open-folder'
  | 'load-playlist'
  | 'save-playlist'
  | 'load-skin'
  | 'skin-library'
  | 'toggle-on-top'
  | 'ytm-open'
  | 'ytm-search'
  | 'ytm-browse'
  | 'ytm-radio'
  | 'ytm-skip-ad'
  | 'ytm-like'
  | 'nd-open'
  | 'nd-search'
  | 'quick-search'
  | 'shortcuts-help'
  | 'quit';

export interface Shortcut {
  action: ShortcutAction;
  /** Electron accelerator, also shown in menus. */
  accelerator: string;
  label: string;
  group: 'Playback' | 'Playlist and files' | 'Skins and window' | 'YouTube Music' | 'Navidrome' | 'App';
  /** 'player': only in the player's own windows (keys that text boxes need elsewhere). */
  scope: 'player' | 'all';
}

export const SHORTCUTS: readonly Shortcut[] = [
  { action: 'play-pause', accelerator: 'Ctrl+P', label: 'Play / pause', group: 'Playback', scope: 'all' },
  { action: 'stop', accelerator: 'Ctrl+.', label: 'Stop', group: 'Playback', scope: 'all' },
  { action: 'next', accelerator: 'Ctrl+Right', label: 'Next track', group: 'Playback', scope: 'player' },
  { action: 'previous', accelerator: 'Ctrl+Left', label: 'Previous track', group: 'Playback', scope: 'player' },
  { action: 'seek-forward', accelerator: 'Ctrl+Shift+Right', label: 'Forward 10 seconds', group: 'Playback', scope: 'player' },
  { action: 'seek-back', accelerator: 'Ctrl+Shift+Left', label: 'Back 10 seconds', group: 'Playback', scope: 'player' },
  { action: 'volume-up', accelerator: 'Ctrl+Up', label: 'Volume up', group: 'Playback', scope: 'all' },
  { action: 'volume-down', accelerator: 'Ctrl+Down', label: 'Volume down', group: 'Playback', scope: 'all' },
  { action: 'mute', accelerator: 'Ctrl+M', label: 'Mute / unmute', group: 'Playback', scope: 'all' },
  { action: 'fullscreen', accelerator: 'F11', label: 'Fullscreen video (Esc leaves it)', group: 'Playback', scope: 'player' },

  { action: 'open-files', accelerator: 'Ctrl+O', label: 'Open files', group: 'Playlist and files', scope: 'player' },
  { action: 'open-folder', accelerator: 'Ctrl+Shift+O', label: 'Add folder', group: 'Playlist and files', scope: 'player' },
  { action: 'load-playlist', accelerator: 'Ctrl+L', label: 'Load playlist', group: 'Playlist and files', scope: 'player' },
  { action: 'save-playlist', accelerator: 'Ctrl+S', label: 'Save playlist', group: 'Playlist and files', scope: 'player' },
  { action: 'quick-search', accelerator: 'Ctrl+K', label: 'Quick search: the playlist and YouTube Music (Enter plays, Shift+Enter queues)', group: 'Playlist and files', scope: 'all' },

  { action: 'load-skin', accelerator: 'Ctrl+Shift+L', label: 'Load skin file', group: 'Skins and window', scope: 'player' },
  { action: 'skin-library', accelerator: 'Ctrl+Shift+S', label: 'Skin library', group: 'Skins and window', scope: 'player' },
  { action: 'toggle-on-top', accelerator: 'Ctrl+T', label: 'Always on top', group: 'Skins and window', scope: 'player' },

  { action: 'ytm-open', accelerator: 'Ctrl+Y', label: 'Open YouTube Music', group: 'YouTube Music', scope: 'player' },
  { action: 'ytm-search', accelerator: 'Ctrl+Shift+Y', label: 'Search YouTube Music', group: 'YouTube Music', scope: 'all' },
  { action: 'ytm-browse', accelerator: 'Ctrl+B', label: 'Browse YouTube Music inside the skin', group: 'YouTube Music', scope: 'player' },
  { action: 'ytm-radio', accelerator: 'Ctrl+R', label: 'Start a radio from the current song', group: 'YouTube Music', scope: 'all' },
  { action: 'ytm-skip-ad', accelerator: 'Ctrl+Shift+A', label: 'Skip the ad', group: 'YouTube Music', scope: 'all' },
  { action: 'ytm-like', accelerator: 'Ctrl+H', label: 'Like / unlike the playing song (Navidrome: star)', group: 'YouTube Music', scope: 'all' },

  { action: 'nd-open', accelerator: 'Ctrl+N', label: 'Open Navidrome', group: 'Navidrome', scope: 'player' },
  { action: 'nd-search', accelerator: 'Ctrl+Shift+N', label: 'Search Navidrome', group: 'Navidrome', scope: 'all' },

  { action: 'shortcuts-help', accelerator: 'F1', label: 'Keyboard shortcuts', group: 'App', scope: 'all' },
  { action: 'quit', accelerator: 'Ctrl+Q', label: 'Quit', group: 'App', scope: 'all' },
];

/** Keys handled outside this table, listed in the F1 help. */
export const OTHER_KEYS: readonly { keys: string; label: string; where: string }[] = [
  { keys: 'Media keys', label: 'Play / pause, stop, next, previous', where: 'system-wide, even in the background' },
  { keys: 'Space', label: 'Play / pause', where: 'Built-in skin' },
  { keys: 'Ctrl+F', label: 'Search', where: 'YouTube Music, Navidrome, skin library' },
  { keys: 'Alt+Left', label: 'Back', where: 'YouTube Music, Navidrome' },
  { keys: 'Ctrl+1 … Ctrl+8', label: 'Home, liked songs, playlists, albums, artists, songs, history, lyrics', where: 'YouTube Music' },
  { keys: 'Ctrl+1 … Ctrl+9', label: 'Recently added, artists, playlists, starred, recently played, most played, radio, lyrics, podcasts', where: 'Navidrome' },
  { keys: 'Ctrl+W / Esc', label: 'Close the window', where: 'YouTube Music, Navidrome, skin library' },
  { keys: 'Z X C V B', label: 'Previous, play, pause, stop, next', where: 'Winamp skins' },
  { keys: 'R / S', label: 'Repeat / shuffle', where: 'Winamp skins' },
  { keys: 'Alt+G / Alt+E / Alt+L', label: 'Equalizer / playlist / Media Library (YouTube Music) window', where: 'Winamp skins' },
  { keys: 'Ctrl+D', label: 'Double size', where: 'Winamp skins' },
  { keys: 'L', label: 'Open files', where: 'Winamp skins' },
  { keys: 'Arrows', label: 'Volume, seek 5 seconds', where: 'Winamp skins' },
];

export interface KeyInput {
  key: string;
  control: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
}

const KEY_NAMES: Record<string, string> = {
  arrowright: 'right',
  arrowleft: 'left',
  arrowup: 'up',
  arrowdown: 'down',
};

/** The shortcut an Electron key input stands for, if any. */
export function matchShortcut(input: KeyInput, inPlayerWindow: boolean): Shortcut | undefined {
  if (input.alt || input.meta) return undefined;
  const raw = input.key.toLowerCase();
  const key = KEY_NAMES[raw] ?? raw;
  return SHORTCUTS.find((s) => {
    if (s.scope === 'player' && !inPlayerWindow) return false;
    const parts = s.accelerator.toLowerCase().split('+');
    const k = parts[parts.length - 1];
    return k === key && parts.includes('ctrl') === input.control && parts.includes('shift') === input.shift;
  });
}

export function shortcutFor(action: ShortcutAction): string | undefined {
  return SHORTCUTS.find((s) => s.action === action)?.accelerator;
}
