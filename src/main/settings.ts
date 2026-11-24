import { app } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceSettings } from '../shared/api';

export interface Settings {
  lastSkinPath?: string;
  alwaysOnTop?: boolean;
  windowPosition?: [number, number];
  /** The Navidrome / Subsonic login (navidrome/index.ts): `token` is encrypted when `enc`. */
  navidrome?: { server: string; user: string; salt: string; token: string; enc?: boolean };
  /** false: YouTube Music is off (no hidden page, no requests to YouTube, its menus hidden). */
  ytMusicEnabled?: boolean;
  /** false: Navidrome is off (no requests to the server, its menus hidden; the login is kept). */
  navidromeEnabled?: boolean;
  /** false: re-encoded video (ffmpeg fallback) uses libx264 only, never a hardware encoder. */
  hwEncode?: boolean;
  /** true: every start loads a different skin from the library. */
  randomSkin?: boolean;
  /** false: no second YouTube Music page preloading the next track (no gapless; less memory). */
  ytGapless?: boolean;
}

const file = () => join(app.getPath('userData'), 'settings.json');

/** The settings as last read or written (the media protocol asks on every request). */
let cache: Settings | null = null;

export function loadSettings(): Settings {
  if (cache) return { ...cache };
  try {
    cache = JSON.parse(readFileSync(file(), 'utf8')) as Settings;
  } catch {
    cache = {};
  }
  return { ...cache };
}

const listeners = new Set<(s: Settings) => void>();
export function onSettingsChanged(cb: (s: Settings) => void): void {
  listeners.add(cb);
}

export function saveSettings(patch: Partial<Settings>): void {
  const next = { ...loadSettings(), ...patch };
  cache = next;
  try {
    writeFileSync(file(), JSON.stringify(next, null, 2));
  } catch (err) {
    console.error('could not save settings', err);
  }
  listeners.forEach((cb) => cb(next));
}

/** Which of the online services are on (both are, unless turned off). */
export function services(s: Settings = loadSettings()): ServiceSettings {
  return { ytMusic: s.ytMusicEnabled !== false, navidrome: s.navidromeEnabled !== false };
}
