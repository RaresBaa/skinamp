// Windows cursors (.cur, and the first frame of an animated .ani) → RGBA + hot spot.
// Classic Winamp skins ship cursors (normal.cur, posbar.cur…). Chromium's CSS cursors don't
// reliably accept .cur or .ani, so the importer turns each one into a PNG and keeps its hot spot.

export interface CursorImage {
  width: number;
  height: number;
  /** RGBA, not premultiplied. */
  data: Uint8ClampedArray<ArrayBuffer>;
  hotX: number;
  hotY: number;
}

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const i32 = (b: Uint8Array, o: number) => u32(b, o) | 0;

/** Decodes a .cur / .ico file or an .ani (RIFF ACON) file's first frame. Null if it isn't one. */
export function decodeCursor(bytes: Uint8Array): CursorImage | null {
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'ACON') {
    const frame = firstAniFrame(bytes);
    return frame ? decodeCursor(frame) : null;
  }
  if (bytes.length < 6 || u16(bytes, 0) !== 0) return null;
  const type = u16(bytes, 2);
  const count = u16(bytes, 4);
  if ((type !== 1 && type !== 2) || !count || bytes.length < 6 + count * 16) return null;
  // The largest entry up to 64 px (Winamp's are 32×32); CSS cursors over 32 px are often refused.
  let best = -1;
  let bestSize = -1;
  for (let i = 0; i < count; i++) {
    const w = bytes[6 + i * 16] || 256;
    const score = w <= 32 ? w * 10 : w <= 64 ? w : 0;
    if (score > bestSize) {
      bestSize = score;
      best = i;
    }
  }
  const e = 6 + best * 16;
  const hotX = type === 2 ? u16(bytes, e + 4) : 0;
  const hotY = type === 2 ? u16(bytes, e + 6) : 0;
  const size = u32(bytes, e + 8);
  const offset = u32(bytes, e + 12);
  if (offset >= bytes.length) return null;
  const img = decodeDib(bytes.subarray(offset, Math.min(bytes.length, offset + size)));
  return img ? { ...img, hotX: Math.min(hotX, img.width - 1), hotY: Math.min(hotY, img.height - 1) } : null;
}

function firstAniFrame(b: Uint8Array): Uint8Array | null {
  // RIFF chunks; frames are 'icon' chunks inside a LIST 'fram'.
  const walk = (start: number, end: number): Uint8Array | null => {
    let o = start;
    while (o + 8 <= end) {
      const id = String.fromCharCode(...b.subarray(o, o + 4));
      const len = u32(b, o + 4);
      const body = o + 8;
      if (id === 'icon') return b.subarray(body, Math.min(end, body + len));
      if (id === 'LIST') {
        const hit = walk(body + 4, Math.min(end, body + len));
        if (hit) return hit;
      }
      o = body + len + (len & 1);
    }
    return null;
  };
  return walk(12, b.length);
}

/** A BITMAPINFOHEADER image with its AND mask (height counts both), or an embedded PNG (not handled). */
function decodeDib(b: Uint8Array): { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> } | null {
  if (b.length < 40 || u32(b, 0) < 40) return null;
  const headerSize = u32(b, 0);
  const width = i32(b, 4);
  const height = Math.abs(i32(b, 8)) >> 1;
  const bpp = u16(b, 14);
  const compression = u32(b, 16);
  if (width <= 0 || height <= 0 || width > 256 || height > 256 || compression !== 0) return null;
  if (![1, 4, 8, 24, 32].includes(bpp)) return null;
  let colors = u32(b, 32);
  if (bpp <= 8 && !colors) colors = 1 << bpp;
  const palette = headerSize;
  const xorStart = palette + (bpp <= 8 ? colors * 4 : 0);
  const xorStride = (((width * bpp + 31) >> 5) << 2);
  const andStart = xorStart + xorStride * height;
  const andStride = (((width + 31) >> 5) << 2);
  const hasAnd = andStart + andStride * height <= b.length;
  if (xorStart + xorStride * height > b.length) return null;
  const out = new Uint8ClampedArray(new ArrayBuffer(width * height * 4));
  let anyAlpha = false;
  for (let y = 0; y < height; y++) {
    const row = xorStart + (height - 1 - y) * xorStride; // bottom-up
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, bl = 0, a = 255;
      if (bpp === 32) {
        const p = row + x * 4;
        [bl, g, r, a] = [b[p], b[p + 1], b[p + 2], b[p + 3]];
        if (a) anyAlpha = true;
      } else if (bpp === 24) {
        const p = row + x * 3;
        [bl, g, r] = [b[p], b[p + 1], b[p + 2]];
      } else {
        const bit = x * bpp;
        const byte = b[row + (bit >> 3)];
        const idx = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        const p = palette + idx * 4;
        [bl, g, r] = [b[p], b[p + 1], b[p + 2]];
      }
      const o = (y * width + x) * 4;
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = bl;
      out[o + 3] = a;
    }
  }
  // The AND mask: 1 = transparent (or, over a non-black XOR pixel, "invert the screen", which a
  // CSS cursor can't do: those pixels are drawn black so they stay visible).
  if (hasAnd && !(bpp === 32 && anyAlpha)) {
    for (let y = 0; y < height; y++) {
      const row = andStart + (height - 1 - y) * andStride;
      for (let x = 0; x < width; x++) {
        const masked = (b[row + (x >> 3)] >> (7 - (x & 7))) & 1;
        const o = (y * width + x) * 4;
        if (!masked) {
          out[o + 3] = 255;
          continue;
        }
        if (out[o] | out[o + 1] | out[o + 2]) {
          out[o] = out[o + 1] = out[o + 2] = 0;
          out[o + 3] = 255;
        } else out[o + 3] = 0;
      }
    }
  } else if (bpp === 32 && !anyAlpha) {
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
  }
  return { width, height, data: out };
}
