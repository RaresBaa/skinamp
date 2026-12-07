// Messages between the player and native skins (see src/skin-sdk/sdk.ts).

export interface SnapshotTrack {
  url: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  /** The file's name (stable across runs, unlike a local file's url). */
  fileName?: string;
  /** data: URL of embedded cover art, if any. */
  cover?: string;
  /** kbps, Hz and channel count, when known. */
  bitrate?: number;
  sampleRate?: number;
  channels?: number;
}

export interface PlayerSnapshot {
  playState: 'stopped' | 'paused' | 'playing' | 'buffering' | 'ended';
  /** Seconds. */
  position: number;
  duration: number;
  /** 0…1 */
  volume: number;
  muted: boolean;
  /** −1 (left) … 1 (right) */
  balance: number;
  shuffle: boolean;
  repeat: boolean;
  /** Replays the current track (wins over repeat). */
  repeatOne: boolean;
  /** Playback speed, 1 = normal. */
  rate: number;
  track: SnapshotTrack | null;
  playlist: { url: string; title: string; artist: string; album: string; duration: number; fileName?: string }[];
  index: number;
  /** gains and preamp in dB. */
  eq: { enabled: boolean; gains: number[]; preamp: number };
  /** Picture size of the current track, or null for audio. */
  video: { width: number; height: number } | null;
  /** How video fills the data-video region. */
  videoFit: VideoFit;
  fullscreen: boolean;
  /** The current file's audio tracks and subtitles (subtitles show inside the data-video region). */
  audioTracks: { label: string; lang: string }[];
  audioTrack: number;
  subtitleTracks: { label: string; lang: string }[];
  /** -1 = off */
  subtitleTrack: number;
}

export const VIDEO_FITS = ['contain', 'cover', 'fill'] as const;
export type VideoFit = (typeof VIDEO_FITS)[number];

/** Commands a skin may send (name → argument types). */
export const SKIN_COMMANDS = {
  play: [], pause: [], toggle: [], stop: [], next: [], previous: [],
  seek: ['number'], setVolume: ['number'], setMuted: ['boolean'], setShuffle: ['boolean'], setRepeat: ['boolean'],
  playIndex: ['number'], openFiles: [], setEqGain: ['number', 'number'], setEqEnabled: ['boolean'],
  setSize: ['number', 'number'], close: [], minimize: [],
  setFullscreen: ['boolean'], setVideoFit: ['string'], setAudioTrack: ['number'], setSubtitleTrack: ['number'],
  setBalance: ['number'], setEqPreamp: ['number'],
  removeTracks: ['numbers'], reorderPlaylist: ['numbers'], clearPlaylist: [],
  addFolder: [], addUrl: ['string'], loadPlaylist: [], savePlaylist: [],
  setRepeatOne: ['boolean'], setRate: ['number'], moveWindow: ['number', 'number'], moveWindowBy: ['number', 'number'],
  storageSet: ['string', 'string'], storageRemove: ['string'],
  windowBounds: ['string', 'number', 'number', 'number', 'number'], windowMove: ['string', 'number', 'number'],
} as const satisfies Record<string, readonly SkinArgType[]>;

/** 'numbers' = an array of finite numbers (at most 100 000). */
export type SkinArgType = 'number' | 'boolean' | 'string' | 'numbers';

export function skinArgOk(type: SkinArgType, v: unknown): boolean {
  if (type === 'numbers') return Array.isArray(v) && v.length <= 100_000 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
  return typeof v === type && (type !== 'number' || Number.isFinite(v));
}

export type SkinCommand = keyof typeof SKIN_COMMANDS;
