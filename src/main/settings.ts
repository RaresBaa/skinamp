import { app } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Settings {
  lastSkinPath?: string;
  alwaysOnTop?: boolean;
  windowPosition?: [number, number];
  /** The Navidrome / Subsonic login (navidrome/index.ts): `token` is encrypted when `enc`. */
  navidrome?: { server: string; user: string; salt: string; token: string; enc?: boolean };
}

const file = () => join(app.getPath('userData'), 'settings.json');

export function loadSettings(): Settings {
  try {
    return JSON.parse(readFileSync(file(), 'utf8')) as Settings;
  } catch {
    return {};
  }
}

const listeners = new Set<(s: Settings) => void>();
export function onSettingsChanged(cb: (s: Settings) => void): void {
  listeners.add(cb);
}

export function saveSettings(patch: Partial<Settings>): void {
  const next = { ...loadSettings(), ...patch };
  try {
    writeFileSync(file(), JSON.stringify(next, null, 2));
  } catch (err) {
    console.error('could not save settings', err);
  }
  listeners.forEach((cb) => cb(next));
}
