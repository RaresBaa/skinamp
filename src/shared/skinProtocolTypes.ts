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
}

/** Commands a skin may send (name → argument types). */
export const SKIN_COMMANDS = {
  play: [], pause: [], toggle: [], stop: [], next: [], previous: [],
  seek: ['number'], setVolume: ['number'], setMuted: ['boolean'], setShuffle: ['boolean'], setRepeat: ['boolean'],
  playIndex: ['number'], openFiles: [], setEqGain: ['number', 'number'], setEqEnabled: ['boolean'],
  setSize: ['number', 'number'], close: [], minimize: [],
} as const satisfies Record<string, readonly ('number' | 'boolean')[]>;

export type SkinCommand = keyof typeof SKIN_COMMANDS;
