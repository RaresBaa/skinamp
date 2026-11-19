// Generates samples/ClassicTest.wsz: a synthetic Winamp 2 classic skin for testing the .wsz
// importer. Every sprite sits at its classic sheet position in a distinct colour, so a
// misplaced sprite is easy to spot. Includes viscolor.txt, pledit.txt and region.txt
// (cut corners), and is stored inside a sub-folder with upper-case names, like many real skins.
import { zipSync, strToU8 } from 'fflate';
import { mkdirSync, writeFileSync } from 'node:fs';

// ───── tiny 24-bit BMP writer ─────
class Img {
  constructor(w, h, fill = [0, 0, 0]) {
    this.w = w;
    this.h = h;
    this.d = new Uint8Array(w * h * 3);
    this.rect(0, 0, w, h, fill);
  }
  set(x, y, [r, g, b]) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.d[i] = r;
    this.d[i + 1] = g;
    this.d[i + 2] = b;
  }
  rect(x0, y0, w, h, c) {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.set(x, y, c);
  }
  /** A bevelled box: light top/left, dark bottom/right. */
  box(x, y, w, h, c, pressed = false) {
    const light = c.map((v) => Math.min(255, v + 70));
    const dark = c.map((v) => Math.max(0, v - 70));
    this.rect(x, y, w, h, c);
    this.rect(x, y, w, 1, pressed ? dark : light);
    this.rect(x, y, 1, h, pressed ? dark : light);
    this.rect(x, y + h - 1, w, 1, pressed ? light : dark);
    this.rect(x + w - 1, y, 1, h, pressed ? light : dark);
  }
  bmp() {
    const row = Math.ceil((this.w * 3) / 4) * 4;
    const size = 54 + row * this.h;
    const b = Buffer.alloc(size);
    b.write('BM', 0);
    b.writeUInt32LE(size, 2);
    b.writeUInt32LE(54, 10);
    b.writeUInt32LE(40, 14);
    b.writeInt32LE(this.w, 18);
    b.writeInt32LE(this.h, 22);
    b.writeUInt16LE(1, 26);
    b.writeUInt16LE(24, 28);
    b.writeUInt32LE(row * this.h, 34);
    for (let y = 0; y < this.h; y++) {
      const o = 54 + (this.h - 1 - y) * row;
      for (let x = 0; x < this.w; x++) {
        const i = (y * this.w + x) * 3;
        b[o + x * 3] = this.d[i + 2];
        b[o + x * 3 + 1] = this.d[i + 1];
        b[o + x * 3 + 2] = this.d[i];
      }
    }
    return b;
  }
}

const GREEN = [0, 230, 60];
const files = {};

// main.bmp: dark body, recessed display and the lower control strip.
const main = new Img(275, 116, [44, 48, 64]);
for (let y = 0; y < 116; y++) main.rect(0, y, 275, 1, [40 + (y >> 2), 44 + (y >> 2), 62 + (y >> 2)]);
main.box(10, 22, 255, 43, [10, 12, 18], true);
main.rect(24, 43, 76, 16, [0, 0, 0]);
main.box(108, 24, 158, 12, [0, 0, 0], true);
files['main.bmp'] = main;

// titlebar.bmp (344×87)
const tb = new Img(344, 87, [255, 0, 255]);
tb.box(27, 0, 275, 14, [40, 90, 200]); // active
tb.box(27, 15, 275, 14, [70, 70, 90]); // inactive
tb.box(27, 29, 275, 14, [40, 90, 200]); // shade active
tb.box(27, 42, 275, 14, [70, 70, 90]); // shade inactive
for (const [x, y, c] of [[0, 0, [200, 200, 60]], [9, 0, [60, 200, 200]], [18, 0, [220, 60, 60]], [0, 18, [160, 160, 160]], [0, 27, [160, 160, 160]]]) {
  tb.box(x, y, 9, 9, c);
  tb.box(x === 0 && y >= 18 ? 9 : x, y >= 18 ? y : 9, 9, 9, c, true);
}
tb.box(304, 0, 8, 43, [90, 90, 110]);
tb.box(312, 0, 8, 43, [60, 60, 70]);
tb.rect(0, 36, 17, 7, [30, 30, 30]);
tb.rect(20, 36, 3, 7, [240, 240, 240]);
files['titlebar.bmp'] = tb;

// cbuttons.bmp (136×36)
const cb = new Img(136, 36);
[[0, 23], [23, 23], [46, 23], [69, 23], [92, 22]].forEach(([x, w], i) => {
  const c = [[90, 90, 200], [60, 180, 60], [200, 160, 40], [190, 60, 60], [90, 90, 200]][i];
  cb.box(x, 0, w, 18, c);
  cb.box(x, 18, w, 18, c, true);
});
cb.box(114, 0, 22, 16, [150, 150, 170]);
cb.box(114, 16, 22, 16, [150, 150, 170], true);
files['cbuttons.bmp'] = cb;

// posbar.bmp (307×10)
const pb = new Img(307, 10, [20, 20, 30]);
pb.rect(0, 4, 248, 2, [80, 80, 110]);
pb.box(248, 0, 29, 10, [200, 200, 220]);
pb.box(278, 0, 29, 10, [255, 220, 120]);
files['posbar.bmp'] = pb;

// volume.bmp (68×433): 28 frames getting greener, thumbs at y=422.
const vol = new Img(68, 433, [0, 0, 0]);
for (let i = 0; i < 28; i++) {
  vol.rect(0, i * 15, 68, 13, [20, 20, 30]);
  vol.rect(2, i * 15 + 5, Math.round((i / 27) * 64), 3, [Math.round(255 - i * 9), Math.round(i * 9), 40]);
}
vol.box(0, 422, 14, 11, [255, 220, 120]);
vol.box(15, 422, 14, 11, [210, 210, 230]);
files['volume.bmp'] = vol;

// balance.bmp (47×433)
const bal = new Img(47, 433, [0, 0, 0]);
for (let i = 0; i < 28; i++) {
  bal.rect(9, i * 15, 38, 13, [20, 20, 30]);
  bal.rect(11, i * 15 + 5, 34, 3, [Math.round(i * 9), 80, Math.round(255 - i * 9)]);
}
bal.box(0, 422, 14, 11, [255, 220, 120]);
bal.box(15, 422, 14, 11, [210, 210, 230]);
files['balance.bmp'] = bal;

// shufrep.bmp (92×85)
const sr = new Img(92, 85);
for (const [x, w] of [[0, 28], [28, 47]]) {
  sr.box(x, 0, w, 15, [80, 80, 90]);
  sr.box(x, 15, w, 15, [80, 80, 90], true);
  sr.box(x, 30, w, 15, [60, 170, 60]);
  sr.box(x, 45, w, 15, [60, 170, 60], true);
}
for (const x of [0, 23]) {
  sr.box(x, 61, 23, 12, [80, 80, 90]);
  sr.box(x, 73, 23, 12, [60, 170, 60]);
  sr.box(x + 46, 61, 23, 12, [80, 80, 90], true);
  sr.box(x + 46, 73, 23, 12, [60, 170, 60], true);
}
files['shufrep.bmp'] = sr;

// monoster.bmp (58×24)
const ms = new Img(58, 24, [20, 20, 30]);
ms.rect(2, 3, 25, 6, GREEN);
ms.rect(31, 3, 23, 6, GREEN);
ms.rect(2, 15, 25, 6, [40, 60, 40]);
ms.rect(31, 15, 23, 6, [40, 60, 40]);
files['monoster.bmp'] = ms;

// playpaus.bmp (42×9)
const pp = new Img(42, 9, [0, 0, 0]);
for (let y = 0; y < 7; y++) pp.rect(1, 1 + y, 1 + Math.min(y, 6 - y), 1, GREEN);
pp.rect(10, 1, 2, 7, [230, 200, 40]);
pp.rect(14, 1, 2, 7, [230, 200, 40]);
pp.rect(19, 1, 7, 7, [220, 60, 60]);
pp.rect(36, 0, 3, 9, [80, 0, 0]);
pp.rect(39, 0, 3, 9, [0, 200, 0]);
files['playpaus.bmp'] = pp;

// numbers.bmp (99×13): seven-segment digits + blank.
const SEG = { a: [1, 0, 7, 2], b: [7, 1, 2, 6], c: [7, 6, 2, 6], d: [1, 11, 7, 2], e: [0, 6, 2, 6], f: [0, 1, 2, 6], g: [1, 5, 7, 2] };
const DIGIT = ['abcdef', 'bc', 'abged', 'abgcd', 'fgbc', 'afgcd', 'afgedc', 'abc', 'abcdefg', 'abcdfg'];
const nums = new Img(99, 13, [0, 0, 0]);
DIGIT.forEach((segs, i) => [...segs].forEach((s) => nums.rect(i * 9 + SEG[s][0], SEG[s][1], SEG[s][2], SEG[s][3], GREEN)));
files['numbers.bmp'] = nums;

// text.bmp (155×18): each 5×6 glyph is a little block with a notch, so scrolling is visible.
const txt = new Img(155, 18, [0, 0, 0]);
for (let r = 0; r < 3; r++) for (let c = 0; c < 31; c++) {
  if ((r === 0 && c >= 28) || (r === 2 && c >= 5)) continue;
  txt.rect(c * 5, r * 6 + 1, 4, 4, GREEN);
  txt.set(c * 5 + 1 + ((c + r) % 3), r * 6 + 2, [0, 0, 0]);
}
files['text.bmp'] = txt;

// eqmain.bmp (275×315)
const eq = new Img(275, 315, [255, 0, 255]);
eq.rect(0, 0, 275, 116, [38, 42, 58]);
eq.box(86, 17, 113, 19, [0, 0, 0], true);
eq.box(0, 134, 275, 14, [40, 90, 200]);
eq.box(0, 149, 275, 14, [70, 70, 90]);
eq.box(0, 116, 9, 9, [220, 60, 60]);
eq.box(0, 125, 9, 9, [220, 60, 60], true);
for (const [x, w, on] of [[10, 26, 0], [128, 26, 0], [69, 26, 1], [187, 26, 1], [36, 32, 0], [154, 32, 0], [95, 32, 1], [213, 32, 1]]) eq.box(x, 119, w, 12, on ? [60, 170, 60] : [80, 80, 90], x > 120);
eq.box(224, 164, 44, 12, [100, 100, 140]);
eq.box(224, 176, 44, 12, [100, 100, 140], true);
eq.box(0, 164, 11, 11, [210, 210, 230]);
eq.box(0, 176, 11, 11, [255, 220, 120]);
for (let f = 0; f < 28; f++) {
  const x = 13 + (f % 14) * 15;
  const y = 164 + Math.floor(f / 14) * 65;
  eq.rect(x, y, 14, 63, [15, 15, 22]);
  eq.rect(x + 6, y + 63 - Math.round((f / 27) * 63), 2, Math.round((f / 27) * 63), [Math.round(f * 9), Math.round(255 - f * 9), 60]);
}
eq.rect(0, 294, 113, 19, [0, 0, 0]);
for (let y = 0; y < 19; y++) eq.set(115, 294 + y, [255 - y * 12, 60 + y * 10, 40]);
eq.rect(0, 314, 113, 1, [120, 120, 120]);
files['eqmain.bmp'] = eq;

// pledit.bmp (280×186)
const pl = new Img(280, 186, [255, 0, 255]);
pl.box(0, 0, 25, 20, [40, 90, 200]);
pl.box(26, 0, 100, 20, [60, 120, 230]);
pl.box(127, 0, 25, 20, [40, 90, 200]);
pl.box(153, 0, 25, 20, [40, 90, 200]);
pl.box(260, 3, 9, 9, [220, 60, 60]);
pl.rect(153 + 25 - 14, 3, 9, 9, [220, 60, 60]); // close drawn into the top-right corner
pl.box(0, 42, 12, 29, [50, 55, 75]);
pl.box(31, 42, 20, 29, [50, 55, 75]);
pl.box(52, 42, 9, 9, [220, 60, 60], true);
pl.box(52, 53, 8, 18, [160, 160, 190]);
pl.box(61, 53, 8, 18, [255, 220, 120]);
pl.box(0, 72, 125, 38, [50, 55, 75]);
pl.box(14, 72 + 8, 22, 18, [90, 90, 120]);
pl.box(126, 72, 150, 38, [50, 55, 75]);
pl.rect(126 + 5, 72 + 20, 55, 9, [30, 30, 40]);
files['pledit.bmp'] = pl;

const text = {
  'viscolor.txt': [
    '0,0,0, // background', '30,30,40, // dots',
    ...Array.from({ length: 16 }, (_, i) => `${255 - i * 12},${40 + i * 12},${30}, // spectrum ${i}`),
    ...Array.from({ length: 5 }, () => '220,220,220, // osc'), '255,255,255, // peaks',
  ].join('\r\n'),
  'pledit.txt': '[Text]\r\nNormal=#7FE07F\r\nCurrent=#FFFFFF\r\nNormalBG=#101018\r\nSelectedBG=#2040A0\r\nFont=Tahoma\r\n',
  'region.txt': '[Normal]\r\nNumPoints=8\r\nPointList=3,0, 272,0, 275,3, 275,113, 272,116, 3,116, 0,113, 0,3\r\n',
  'readme.txt': 'ClassicTest: a synthetic skin generated by scripts/make-test-wsz.mjs.\r\n',
};

const zip = {};
for (const [name, img] of Object.entries(files)) zip[`ClassicTest/${name.toUpperCase()}`] = new Uint8Array(img.bmp());
for (const [name, s] of Object.entries(text)) zip[`ClassicTest/${name}`] = strToU8(s);
mkdirSync('samples', { recursive: true });
writeFileSync('samples/ClassicTest.wsz', zipSync(zip));
console.log('wrote samples/ClassicTest.wsz');
