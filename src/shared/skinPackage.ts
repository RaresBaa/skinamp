// Reading and writing .skinamp packages (zip + skin.json). Runs in main and renderer.
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { MANIFEST_FILE, validateManifest, type SkinManifest } from './skinFormat';

export interface SkinPackage {
  manifest: SkinManifest;
  /** Package paths ('/' separated, as stored) → bytes. */
  files: Map<string, Uint8Array>;
}

/** Does this look like a .skinamp package (zip with skin.json at the root)? */
export function isSkinPackage(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  try {
    const entries = unzipSync(bytes, { filter: (f) => f.name === MANIFEST_FILE });
    return MANIFEST_FILE in entries;
  } catch {
    return false;
  }
}

export function readSkinPackage(bytes: Uint8Array): SkinPackage {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch (err) {
    throw new Error(`not a valid skin package (${(err as Error).message})`);
  }
  const raw = entries[MANIFEST_FILE];
  if (!raw) throw new Error(`no ${MANIFEST_FILE} in package`);
  let json: unknown;
  try {
    json = JSON.parse(strFromU8(raw));
  } catch (err) {
    throw new Error(`${MANIFEST_FILE} is not valid JSON (${(err as Error).message})`);
  }
  const manifest = validateManifest(json);
  const files = new Map<string, Uint8Array>();
  for (const [path, data] of Object.entries(entries)) {
    if (!path.endsWith('/') && path !== MANIFEST_FILE) files.set(path.replace(/\\/g, '/'), data);
  }
  if (!files.has(manifest.entry)) throw new Error(`entry "${manifest.entry}" is missing from the package`);
  return { manifest, files };
}

export function writeSkinPackage(pkg: SkinPackage): Uint8Array {
  const out: Record<string, Uint8Array | [Uint8Array, { level: 0 | 6 }]> = {
    [MANIFEST_FILE]: strToU8(JSON.stringify(pkg.manifest, null, 2)),
  };
  for (const [path, data] of pkg.files) {
    // Already-compressed formats are stored, everything else deflated.
    out[path] = /\.(png|jpe?g|gif|webp|mp3|ogg|m4a)$/i.test(path) ? [data, { level: 0 }] : [data, { level: 6 }];
  }
  return zipSync(out);
}

export const textFile = (s: string): Uint8Array => strToU8(s);
export const readText = (b: Uint8Array): string => strFromU8(b);
