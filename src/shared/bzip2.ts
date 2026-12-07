// Minimal bzip2 decompressor, enough for skin archives (.tar.bz2). Follows the format as
// bzip2 writes it: Huffman-coded MTF/RLE2 symbols, an inverse Burrows–Wheeler transform, then
// the initial run-length decoding. CRCs are not checked; randomised blocks (a format feature
// bzip2 stopped writing in 0.9.5) are refused. Concatenated streams are decoded in turn.

const BLOCK_MAGIC_HI = 0x314159;
const BLOCK_MAGIC_LO = 0x265359;
const END_MAGIC_HI = 0x177245;
const END_MAGIC_LO = 0x385090;
const GROUP_SIZE = 50;
const MAX_CODE_LEN = 20;

export const isBzip2 = (b: Uint8Array) => b.length > 4 && b[0] === 0x42 && b[1] === 0x5a && b[2] === 0x68 && b[3] >= 0x31 && b[3] <= 0x39;

class Bits {
  private pos = 0;
  private bit = 0;
  constructor(private readonly b: Uint8Array) {}
  get atEnd() {
    return this.pos >= this.b.length;
  }
  /** Up to 24 bits, most significant first. */
  read(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (this.pos >= this.b.length) throw new Error('bzip2: unexpected end of data');
      v = (v << 1) | ((this.b[this.pos] >> (7 - this.bit)) & 1);
      if (++this.bit === 8) {
        this.bit = 0;
        this.pos++;
      }
    }
    return v;
  }
  alignToByte() {
    if (this.bit) {
      this.bit = 0;
      this.pos++;
    }
  }
}

interface Table {
  limit: Int32Array;
  base: Int32Array;
  perm: Int32Array;
  minLen: number;
}

function makeTable(lengths: Uint8Array, alphaSize: number): Table {
  let minLen = MAX_CODE_LEN;
  let maxLen = 0;
  for (let i = 0; i < alphaSize; i++) {
    minLen = Math.min(minLen, lengths[i]);
    maxLen = Math.max(maxLen, lengths[i]);
  }
  const perm = new Int32Array(alphaSize);
  const count = new Int32Array(MAX_CODE_LEN + 2);
  let pp = 0;
  for (let len = minLen; len <= maxLen; len++) {
    for (let s = 0; s < alphaSize; s++) if (lengths[s] === len) perm[pp++] = s;
  }
  for (let s = 0; s < alphaSize; s++) count[lengths[s]]++;
  const limit = new Int32Array(MAX_CODE_LEN + 2).fill(-1);
  const base = new Int32Array(MAX_CODE_LEN + 2);
  let code = 0;
  let idx = 0;
  for (let len = minLen; len <= maxLen; len++) {
    base[len] = idx - code;
    code += count[len];
    idx += count[len];
    limit[len] = code - 1;
    code <<= 1;
  }
  return { limit, base, perm, minLen };
}

function decodeSymbol(bits: Bits, t: Table): number {
  let code = 0;
  for (let len = 1; len <= MAX_CODE_LEN; len++) {
    code = (code << 1) | bits.read(1);
    if (len >= t.minLen && code <= t.limit[len]) return t.perm[code + t.base[len]];
  }
  throw new Error('bzip2: bad Huffman code');
}

/** Decodes one block; appends its bytes to `out` (via push). */
function decodeBlock(bits: Bits, blockSize: number, push: (b: number) => void): void {
  bits.read(16); // block CRC (32 bits)
  bits.read(16);
  if (bits.read(1)) throw new Error('bzip2: randomised blocks are not supported');
  const origPtr = bits.read(24);

  // The byte values used in this block.
  const used = bits.read(16);
  const seqToUnseq: number[] = [];
  for (let i = 0; i < 16; i++) {
    if (!(used & (0x8000 >> i))) continue;
    const m = bits.read(16);
    for (let j = 0; j < 16; j++) if (m & (0x8000 >> j)) seqToUnseq.push(i * 16 + j);
  }
  if (!seqToUnseq.length) throw new Error('bzip2: empty symbol map');
  const alphaSize = seqToUnseq.length + 2;
  const eob = alphaSize - 1;

  const nGroups = bits.read(3);
  if (nGroups < 2 || nGroups > 6) throw new Error('bzip2: bad table count');
  const nSelectors = bits.read(15);
  if (!nSelectors) throw new Error('bzip2: no selectors');
  const groupMtf = Array.from({ length: nGroups }, (_, i) => i);
  const selectors = new Uint8Array(nSelectors);
  for (let i = 0; i < nSelectors; i++) {
    let j = 0;
    while (bits.read(1)) if (++j >= nGroups) throw new Error('bzip2: bad selector');
    const v = groupMtf[j];
    groupMtf.splice(j, 1);
    groupMtf.unshift(v);
    selectors[i] = v;
  }

  const tables: Table[] = [];
  for (let g = 0; g < nGroups; g++) {
    const lengths = new Uint8Array(alphaSize);
    let len = bits.read(5);
    for (let s = 0; s < alphaSize; s++) {
      for (;;) {
        if (len < 1 || len > MAX_CODE_LEN) throw new Error('bzip2: bad code length');
        if (!bits.read(1)) break;
        len += bits.read(1) ? -1 : 1;
      }
      lengths[s] = len;
    }
    tables.push(makeTable(lengths, alphaSize));
  }

  // Huffman → MTF/RLE2 → bytes of the BWT'd block.
  const tt = new Uint32Array(blockSize);
  const byteCount = new Int32Array(256);
  const mtf = seqToUnseq.slice();
  let n = 0;
  let run = 0;
  let runWeight = 1;
  let group = 0;
  let left = 0;
  let table = tables[0];
  const emit = (byte: number, times: number) => {
    if (n + times > blockSize) throw new Error('bzip2: block overflow');
    byteCount[byte] += times;
    for (let k = 0; k < times; k++) tt[n++] = byte;
  };
  for (;;) {
    if (!left) {
      if (group >= nSelectors) throw new Error('bzip2: ran out of selectors');
      table = tables[selectors[group++]];
      left = GROUP_SIZE;
    }
    left--;
    const sym = decodeSymbol(bits, table);
    if (sym <= 1) {
      run += (sym + 1) * runWeight;
      runWeight <<= 1;
      if (run > blockSize) throw new Error('bzip2: run too long');
      continue;
    }
    if (run) {
      emit(mtf[0], run);
      run = 0;
      runWeight = 1;
    }
    if (sym === eob) break;
    const idx = sym - 1;
    const v = mtf[idx];
    mtf.copyWithin(1, 0, idx);
    mtf[0] = v;
    emit(v, 1);
  }
  if (origPtr >= n) throw new Error('bzip2: bad origin pointer');

  // Inverse BWT.
  let sum = 0;
  for (let i = 0; i < 256; i++) {
    const c = byteCount[i];
    byteCount[i] = sum;
    sum += c;
  }
  for (let i = 0; i < n; i++) {
    const b = tt[i] & 0xff;
    tt[byteCount[b]++] |= i << 8;
  }

  // Initial RLE: four equal bytes are followed by a count of further repeats.
  let entry = tt[tt[origPtr] >>> 8];
  let last = -1;
  let same = 0;
  for (let k = 0; k < n; k++) {
    const b = entry & 0xff;
    entry = tt[entry >>> 8];
    if (same === 4) {
      for (let r = 0; r < b; r++) push(last);
      same = 0;
      continue;
    }
    push(b);
    if (b === last) same++;
    else {
      last = b;
      same = 1;
    }
  }
}

export function bunzip2(data: Uint8Array): Uint8Array {
  const bits = new Bits(data);
  let out = new Uint8Array(Math.max(1024, data.length * 4));
  let len = 0;
  const push = (b: number) => {
    if (len === out.length) {
      const bigger = new Uint8Array(out.length * 2);
      bigger.set(out);
      out = bigger;
    }
    out[len++] = b;
  };
  let streams = 0;
  while (!bits.atEnd) {
    if (bits.read(8) !== 0x42 || bits.read(8) !== 0x5a || bits.read(8) !== 0x68) {
      if (streams) break; // trailing garbage after a complete stream
      throw new Error('bzip2: not a bzip2 stream');
    }
    const level = bits.read(8) - 0x30;
    if (level < 1 || level > 9) throw new Error('bzip2: bad block size');
    for (;;) {
      const hi = bits.read(24);
      const lo = bits.read(24);
      if (hi === BLOCK_MAGIC_HI && lo === BLOCK_MAGIC_LO) decodeBlock(bits, level * 100000, push);
      else if (hi === END_MAGIC_HI && lo === END_MAGIC_LO) {
        bits.read(16); // stream CRC
        bits.read(16);
        bits.alignToByte();
        break;
      } else throw new Error('bzip2: bad block header');
    }
    streams++;
  }
  return out.subarray(0, len);
}
