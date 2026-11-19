// Messages between the player and native skins (see src/skin-sdk/sdk.ts).

export interface SnapshotTrack {
  url: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  /** data: URL of embedded cover art, if any. */
  cover?: string;
}

export interface PlayerSnapshot {
  playState: 'stopped' | 'paused' | 'playing' | 'buffering' | 'ended';
  /** Seconds. */
  position: number;
  duration: number;
  /** 0…1 */
  volume: number;
  muted: boolean;
  shuffle: boolean;
  repeat: boolean;
  track: SnapshotTrack | null;
  playlist: { title: string; artist: string; duration: number }[];
  index: number;
  eq: { enabled: boolean; gains: number[] };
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
} as const satisfies Record<string, readonly ('number' | 'boolean' | 'string')[]>;

export type SkinCommand = keyof typeof SKIN_COMMANDS;
