// Winamp equalizer presets: the built-in list and .eqf / .q1 preset files.
//
// Winamp keeps a preset as 10 band values and a preamp value, each 1…64 (64 = +12 dB,
// 33 = 0 dB, 1 = −12 dB). The built-in values are Winamp's own (winamp.q1), as Webamp (MIT)
// ships them. An .eqf file ("Winamp EQ library file v1.1", also used for winamp.q1) holds
// any number of presets: a 257-byte zero-padded name, then 11 bytes (10 bands, then the
// preamp) stored as 64 − value.

export interface EqPreset {
  name: string;
  /** 10 bands, dB (−12…12), 60 Hz first. */
  gains: number[];
  /** dB (−12…12). */
  preamp: number;
}

/** A Winamp 1…64 value in dB. */
export function eqValueToDb(v: number): number {
  const c = Math.max(1, Math.min(64, v));
  const db = c >= 33 ? ((c - 33) / 31) * 12 : ((c - 33) / 32) * 12;
  return Math.round(db * 10) / 10;
}

/** dB (−12…12) as a Winamp 1…64 value. */
export function dbToEqValue(db: number): number {
  const d = Math.max(-12, Math.min(12, db));
  return Math.round(d >= 0 ? 33 + (d / 12) * 31 : 33 + (d / 12) * 32);
}

// [preamp, 60 Hz … 16 kHz] in Winamp's 1…64 values.
const BUILTIN: [string, number[]][] = [
  ['Classical', [33, 33, 33, 33, 33, 33, 33, 20, 20, 20, 16]],
  ['Club', [33, 33, 33, 38, 42, 42, 42, 38, 33, 33, 33]],
  ['Dance', [33, 48, 44, 36, 32, 32, 22, 20, 20, 32, 32]],
  ['Full Bass', [33, 48, 48, 48, 42, 35, 25, 18, 15, 14, 14]],
  ['Full Bass & Treble', [33, 44, 42, 33, 20, 24, 35, 46, 50, 52, 52]],
  ['Full Treble', [33, 16, 16, 16, 25, 37, 50, 58, 58, 58, 60]],
  ['Laptop speakers/headphones', [33, 40, 50, 41, 26, 28, 35, 40, 48, 53, 56]],
  ['Large hall', [33, 49, 49, 42, 42, 33, 24, 24, 24, 33, 33]],
  ['Live', [33, 24, 33, 39, 41, 42, 42, 39, 37, 37, 36]],
  ['Party', [33, 44, 44, 33, 33, 33, 33, 33, 33, 44, 44]],
  ['Pop', [33, 29, 40, 44, 45, 41, 30, 28, 28, 29, 29]],
  ['Reggae', [33, 33, 33, 31, 22, 33, 43, 43, 33, 33, 33]],
  ['Rock', [33, 45, 40, 23, 19, 26, 39, 47, 50, 50, 50]],
  ['Ska', [33, 28, 24, 25, 31, 39, 42, 47, 48, 50, 48]],
  ['Soft', [33, 40, 35, 30, 28, 30, 39, 46, 48, 50, 52]],
  ['Soft Rock', [33, 39, 39, 36, 31, 25, 23, 26, 31, 37, 47]],
  ['Techno', [33, 45, 42, 33, 23, 24, 33, 45, 48, 48, 47]],
];

export const BUILTIN_PRESETS: readonly EqPreset[] = BUILTIN.map(([name, [pre, ...bands]]) => ({
  name,
  gains: bands.map(eqValueToDb),
  preamp: eqValueToDb(pre),
}));

const EQF_HEADER = 'Winamp EQ library file v1.1';
const NAME_LEN = 257;

/** Presets in an .eqf / .q1 file; throws if it isn't one. */
export function parseEqf(bytes: Uint8Array): EqPreset[] {
  const head = String.fromCharCode(...bytes.subarray(0, EQF_HEADER.length));
  if (head !== EQF_HEADER) throw new Error('Not a Winamp EQ preset file');
  const out: EqPreset[] = [];
  // The header is followed by "\x1a!--".
  for (let i = EQF_HEADER.length + 4; i + NAME_LEN + 11 <= bytes.length; i += NAME_LEN + 11) {
    const raw = bytes.subarray(i, i + NAME_LEN);
    const end = raw.indexOf(0);
    // Names are in the ANSI code page; Latin-1 is right for what Winamp's own presets use.
    const name = String.fromCharCode(...raw.subarray(0, end < 0 ? NAME_LEN : end)).trim();
    const v = Array.from(bytes.subarray(i + NAME_LEN, i + NAME_LEN + 11), (b) => 64 - b);
    out.push({ name: name || `Preset ${out.length + 1}`, gains: v.slice(0, 10).map(eqValueToDb), preamp: eqValueToDb(v[10]) });
  }
  return out;
}

/** An .eqf file holding `presets` (Winamp reads it with Load ▸ From EQF). */
export function writeEqf(presets: EqPreset[]): Uint8Array {
  const out = new Uint8Array(EQF_HEADER.length + 4 + presets.length * (NAME_LEN + 11));
  const head = `${EQF_HEADER}\x1a!--`;
  for (let i = 0; i < head.length; i++) out[i] = head.charCodeAt(i);
  presets.forEach((p, k) => {
    const at = head.length + k * (NAME_LEN + 11);
    const name = p.name.slice(0, NAME_LEN - 1);
    for (let i = 0; i < name.length; i++) out[at + i] = name.charCodeAt(i) & 0xff;
    [...p.gains.slice(0, 10), p.preamp].forEach((db, j) => (out[at + NAME_LEN + j] = 64 - dbToEqValue(db)));
  });
  return out;
}
