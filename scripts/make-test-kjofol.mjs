// Generates samples/KjofolTest.kjofol: a synthetic K-Jöfol skin for testing the importer.
// A rounded panel (magenta corners = transparent), buttons with a full-size "pressed"
// bitmap, a seek bar, a volume knob drawn as a strip of frames, a time font, a filename
// window and an analyzer, in the .rc format K-Jöfol and Noatun read (BackgroundImagePressed1 +
// BMP1 buttons, grey value maps for the seek bar and volume). Sits in a sub-folder, like real skins.
import { zipSync, strToU8 } from 'fflate';
import { mkdirSync, writeFileSync } from 'node:fs';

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
    const b = Buffer.alloc(54 + row * this.h);
    b.write('BM', 0);
    b.writeUInt32LE(b.length, 2);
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

const W = 320;
const H = 120;
const MAGENTA = [255, 0, 255];
const BODY = [52, 70, 60];

/** The panel with rounded corners; `pressed` draws every button pushed in. */
function panel(pressed) {
  const img = new Img(W, H, MAGENTA);
  const R = 18;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const cx = x < R ? R : x >= W - R ? W - R - 1 : x;
      const cy = y < R ? R : y >= H - R ? H - R - 1 : y;
      if ((x - cx) ** 2 + (y - cy) ** 2 <= R * R) img.set(x, y, [BODY[0] + (y >> 3), BODY[1] + (y >> 3), BODY[2] + (y >> 3)]);
    }
  img.box(16, 12, 288, 40, [8, 14, 10], true); // display
  img.box(20, 60, 280, 10, [20, 30, 24], true); // seek track
  if (pressed) img.rect(21, 61, 278, 8, [80, 220, 120]); // lit seek bar
  const colors = [[90, 160, 110], [160, 160, 90], [170, 90, 90], [90, 120, 170], [90, 120, 170], [130, 110, 160]];
  colors.forEach((c, i) => img.box(20 + i * 36, 82, 32, 22, pressed ? c.map((v) => Math.max(0, v - 50)) : c, pressed));
  img.box(282, 6, 14, 12, pressed ? [120, 40, 40] : [200, 70, 70], pressed); // close
  img.box(264, 6, 14, 12, pressed ? [60, 60, 60] : [130, 130, 130], pressed); // minimize
  img.box(240, 82, 26, 22, pressed ? [40, 90, 120] : [70, 150, 200], pressed); // repeat
  return img;
}
const files = { 'main.bmp': panel(false), 'pressed.bmp': panel(true) };

// Value maps: grey level = the value of that pixel (0 at the left, 255 at the right).
const seek = new Img(W, H, MAGENTA);
for (let x = 21; x < 299; x++) {
  const v = Math.round(((x - 21) / 277) * 255);
  seek.rect(x, 61, 1, 8, [v, v, v]);
}
for (let x = 272; x < 296; x++) {
  const v = Math.round(((x - 272) / 23) * 255);
  seek.rect(x, 80, 1, 24, [v, v, v]);
}
files['map.bmp'] = seek;

// Volume knob: 11 frames of 24×24, a dial pointer turning from 7 to 5 o'clock.
const FR = 24;
const vol = new Img(FR * 11, FR, MAGENTA);
for (let f = 0; f < 11; f++) {
  for (let y = 0; y < FR; y++) for (let x = 0; x < FR; x++) if ((x - 11.5) ** 2 + (y - 11.5) ** 2 <= 121) vol.set(f * FR + x, y, [70, 90, 80]);
  const a = ((-135 + f * 27) * Math.PI) / 180;
  for (let r = 2; r < 10; r++) vol.set(f * FR + Math.round(11.5 + Math.sin(a) * r), Math.round(11.5 - Math.cos(a) * r), [240, 240, 120]);
}
files['volume.bmp'] = vol;

// Time font: 0123456789:- as 7×11 glyphs.
const GLYPHS = {
  0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'], 2: ['111', '001', '111', '100', '111'],
  3: ['111', '001', '111', '001', '111'], 4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'], 7: ['111', '001', '010', '010', '010'], 8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '111'], ':': ['000', '010', '000', '010', '000'], '-': ['000', '000', '111', '000', '000'],
};
const tf = new Img(7 * 12, 11, [8, 14, 10]);
[...'0123456789:'].forEach((ch, i) =>
  GLYPHS[ch].forEach((row, y) => [...row].forEach((on, x) => on === '1' && tf.rect(i * 7 + x * 2, y * 2, 2, 2, [120, 255, 160]))),
);
files['timefont.bmp'] = tf;

// Text font: K-Jöfol's 3 rows of 6×8 cells; every glyph is a little block with a notch
// whose height follows its position, so a wrong character mapping is visible.
const font = new Img(32 * 6, 3 * 8, [8, 14, 10]);
for (let row = 0; row < 3; row++)
  for (let i = 0; i < 32; i++) {
    font.rect(i * 6 + 1, row * 8 + 1, 4, 6, [200, 255, 210]);
    font.rect(i * 6 + 2, row * 8 + 1 + (i % 5), 2, 1, [8, 14, 10]);
  }
files['font.bmp'] = font;

const rc = [
  '# KjofolTest - generated by scripts/make-test-kjofol.mjs',
  'About',
  'About KjofolTest skin, made by the Skinamp test generator.',
  'BackgroundImage main.bmp',
  'BackgroundImagePressed1 pressed.bmp',
  'FontImage font.bmp',
  'FontSize 6 8',
  'FontTransparent 1',
  'FilenameWindow 22 16 230 26',
  'TimeFontImage timefont.bmp',
  'TimeFontSize 7 11',
  'TimeFontSpacing 1',
  'TimeFontTransparent 0',
  'MP3TimeWindow 240 17 300 30',
  'AnalyzerWindow 22 32 298 48 Analyzer',
  'AnalyzerColor 90 220 140',
  'SeekRegion 21 61 299 69',
  'SeekImage map.bmp',
  'VolumeControlType BMP',
  'VolumeControlImage volume.bmp',
  'VolumeControlImagePosition map.bmp',
  'VolumeControlImageXSize 24',
  'VolumeControlImageNb 11',
  'VolumeControlButton 272 80 296 104 Volume',
  'PreviousSongButton 20 82 52 104 Previous BMP1',
  'PlayButton 56 82 88 104 Play BMP1',
  'PauseButton 92 82 124 104 Pause BMP1',
  'StopButton 128 82 160 104 Stop BMP1',
  'NextSongButton 164 82 196 104 Next BMP1',
  'OpenFileButton 200 82 232 104 Open BMP1',
  'RepeatButton 240 82 266 104 Repeat BMP1',
  'MinimizeButton 264 6 278 18 Minimize BMP1',
  'CloseButton 282 6 296 18 Close DARKEN',
  'PlaylistButton 2 50 12 60 Playlist BMP1',
].join('\r\n');

const zip = {
  'KjofolTest/kjofoltest.rc': strToU8(rc),
  'KjofolTest/readme.txt': strToU8('KjofolTest: a synthetic K-Jofol skin.\r\n'),
};
for (const [name, img] of Object.entries(files)) zip[`KjofolTest/${name}`] = new Uint8Array(img.bmp());
mkdirSync('samples', { recursive: true });
writeFileSync('samples/KjofolTest.kjofol', zipSync(zip));
console.log('wrote samples/KjofolTest.kjofol');
