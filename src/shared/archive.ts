// Reads the archive containers skins come in: zip, tar, tar.gz and tar.bz2.
import { gunzipSync, unzipSync } from 'fflate';
import { bunzip2, isBzip2 } from './bzip2';
import { isTar, untar } from './tar';

export const isGzip = (b: Uint8Array) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
export const isZip = (b: Uint8Array) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;
/** Zip, gzip or bzip2 (whatever is inside), or a bare tar. */
export const isArchive = (b: Uint8Array) => isZip(b) || isGzip(b) || isBzip2(b) || isTar(b);

/**
 * The archive's files (path → bytes), or null if it isn't one of the containers above or is
 * broken. `keep` (zip only, where it saves inflating) skips entries by name and unpacked size.
 */
export function unpackArchive(bytes: Uint8Array, keep?: (name: string, size: number) => boolean): Record<string, Uint8Array> | null {
  try {
    if (isZip(bytes)) return unzipSync(bytes, keep ? { filter: (f) => keep(f.name, f.originalSize) } : undefined);
    const raw = isGzip(bytes) ? gunzipSync(bytes) : isBzip2(bytes) ? bunzip2(bytes) : bytes;
    return isTar(raw) ? untar(raw) : null;
  } catch {
    return null;
  }
}
