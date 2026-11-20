// Minimal tar reader (ustar, GNU long names, pax `path`), enough for skin archives such as
// VLC's .vlt. Only regular files are returned; links, devices and directories are skipped.

const decoder = new TextDecoder();

function field(b: Uint8Array, start: number, len: number): string {
  const s = b.subarray(start, start + len);
  const end = s.indexOf(0);
  return decoder.decode(end < 0 ? s : s.subarray(0, end));
}

function octal(b: Uint8Array, start: number, len: number): number {
  // GNU base-256 encoding for large sizes: high bit set in the first byte.
  if (b[start] & 0x80) {
    let n = 0;
    for (let i = start + 1; i < start + len; i++) n = n * 256 + b[i];
    return n;
  }
  const s = field(b, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

/** Does this look like a tar archive (a ustar header, or a valid checksum on the first block)? */
export function isTar(b: Uint8Array): boolean {
  if (b.length < 512) return false;
  if (field(b, 257, 5) === 'ustar') return true;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : b[i];
  return sum === octal(b, 148, 8) && b[0] !== 0;
}

/** Extracts the regular files of a tar archive: path ('/'-separated) → contents. */
export function untar(b: Uint8Array): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  let off = 0;
  let longName: string | undefined;
  let paxPath: string | undefined;
  while (off + 512 <= b.length) {
    const h = b.subarray(off, off + 512);
    if (h.every((x) => x === 0)) break;
    const size = octal(h, 124, 12);
    const type = String.fromCharCode(h[156] || 48);
    const data = b.subarray(off + 512, Math.min(b.length, off + 512 + size));
    off += 512 + Math.ceil(size / 512) * 512;

    if (type === 'L') {
      longName = field(data, 0, data.length);
      continue;
    }
    if (type === 'x') {
      // pax records: "<len> key=value\n"
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(decoder.decode(data));
      if (m) paxPath = m[1];
      continue;
    }
    if (type === 'g') continue;

    const prefix = field(h, 257, 6) === 'ustar' ? field(h, 345, 155) : '';
    const name = paxPath ?? longName ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
    longName = paxPath = undefined;
    if (type !== '0' && type !== '7') continue;
    const path = name.replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    if (!path || path.endsWith('/')) continue;
    out[path] = data.slice();
  }
  return out;
}
