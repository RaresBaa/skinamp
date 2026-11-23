// Generates samples/VltTest.vlt: a synthetic VLC skins2 theme (tar.gz) for testing the importer.
// It covers what real themes use (sub-bitmaps on one sheet, a magenta alphacolor shaping the
// window, panels anchored to the edges of a resizable layout, buttons, checkboxes, Bézier
// sliders with a frame-strip background, $-variable text, a playtree with a scroll slider, a
// second window toggled from the first) and rarer things: an <Include>d file, a <PopupMenu>, a
// <RadialSlider>, an animated bitmap and a second layout reached with setLayout().
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync, gzipSync } from 'node:zlib';

// ── tiny RGBA canvas + PNG encoder ──
class Img {
  constructor(w, h, fill = [0, 0, 0, 0]) {
    this.w = w;
    this.h = h;
    this.d = new Uint8Array(w * h * 4);
    this.rect(0, 0, w, h, fill);
  }
  set(x, y, c) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.d.set(c.length === 4 ? c : [...c, 255], (y * this.w + x) * 4);
  }
  rect(x0, y0, w, h, c) {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) this.set(x, y, c);
  }
  circle(cx, cy, r, c) {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) this.set(x, y, c);
  }
  /** A raised button face with a light top-left and dark bottom-right edge. */
  bevel(x, y, w, h, c, pressed = false) {
    const light = c.map((v) => Math.min(255, v + 60));
    const dark = c.map((v) => Math.max(0, v - 60));
    this.rect(x, y, w, h, c);
    this.rect(x, y, w, 1, pressed ? dark : light);
    this.rect(x, y, 1, h, pressed ? dark : light);
    this.rect(x, y + h - 1, w, 1, pressed ? light : dark);
    this.rect(x + w - 1, y, 1, h, pressed ? light : dark);
  }
  /** A small glyph from a 5×5 pattern, scaled. */
  glyph(x, y, rows, c, s = 2) {
    rows.forEach((row, j) => [...row].forEach((ch, i) => ch === '#' && this.rect(x + i * s, y + j * s, s, s, c)));
  }
  png() {
    const raw = Buffer.alloc((this.w * 4 + 1) * this.h);
    for (let y = 0; y < this.h; y++) Buffer.from(this.d.buffer, y * this.w * 4, this.w * 4).copy(raw, y * (this.w * 4 + 1) + 1);
    const chunk = (type, data) => {
      const b = Buffer.alloc(12 + data.length);
      b.writeUInt32BE(data.length, 0);
      b.write(type, 4, 'latin1');
      data.copy(b, 8);
      b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
      return b;
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.w, 0);
    ihdr.writeUInt32BE(this.h, 4);
    ihdr.set([8, 6, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  }
}
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b) {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ── tar.gz writer ──
function tar(files) {
  const parts = [];
  for (const [name, data] of Object.entries(files)) {
    const h = Buffer.alloc(512);
    h.write(name, 0, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write('0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const x of h) sum += x;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

const MAGENTA = [255, 0, 255];
const BG = [38, 52, 74];
const PANEL = [60, 82, 112];
const ACCENT = [240, 170, 40];
const WHITE = [235, 240, 248];

// Main sheet (main.png): background, then rows of button states. Corners are magenta (transparent).
const main = new Img(400, 260, MAGENTA);
main.rect(6, 0, 388, 120, BG);
main.rect(0, 6, 400, 108, BG);
for (const [cx, cy] of [[6, 6], [393, 6], [6, 113], [393, 113]]) main.circle(cx, cy, 6, BG);
main.rect(0, 0, 400, 1, MAGENTA); // keep the magenta key exact at the very edge
main.rect(10, 4, 380, 18, PANEL); // title bar strip
main.rect(10, 92, 380, 22, PANEL); // control strip
const PLAY = ['#....', '###..', '#####', '###..', '#....'];
const PAUSE = ['##.##', '##.##', '##.##', '##.##', '##.##'];
const STOP = ['#####', '#####', '#####', '#####', '#####'];
const NEXT = ['#..#.', '##.#.', '####.', '##.#.', '#..#.'];
const PREV = ['.#..#', '.#.##', '.####', '.#.##', '.#..#'];
const LIST = ['#####', '.....', '#####', '.....', '#####'];
const icons = { play: PLAY, pause: PAUSE, stop: STOP, next: NEXT, prev: PREV, list: LIST };
// Button states at y = 130 (up), 152 (over), 174 (down): 22×20 each, one column per icon.
Object.entries(icons).forEach(([, rows], i) => {
  [[130, PANEL, false], [152, [80, 110, 150], false], [174, [40, 56, 80], true]].forEach(([y, c, p]) => {
    main.bevel(i * 24, y, 22, 20, c, p);
    main.glyph(i * 24 + 6, y + 5, rows, i === 0 || i === 1 ? ACCENT : WHITE);
  });
});
// Seek cursor (12×12, magenta outside the circle) and a resize grip.
main.rect(0, 200, 12, 12, MAGENTA);
main.circle(6, 206, 5, ACCENT);
main.rect(20, 200, 12, 12, MAGENTA);
for (let k = 0; k < 3; k++) main.rect(22 + k * 4, 208 - k * 4, 2, 2 + k * 4, WHITE);
// Animated "activity" bitmap: 4 frames of 16×8 stacked vertically (anim.png).
const anim = new Img(16, 32, BG);
for (let f = 0; f < 4; f++) for (let k = 0; k <= f; k++) anim.rect(k * 4, f * 8 + 7 - k * 2, 3, k * 2 + 1, ACCENT);
// Volume: a 10-frame strip of bars (10 × 60×8, vertical) and a 30×30 knob with 8 frames.
const vol = new Img(60, 80, BG);
for (let f = 0; f < 10; f++) vol.rect(0, f * 8 + 2, 6 * (f + 1), 4, ACCENT);
const knob = new Img(30, 240, MAGENTA);
for (let f = 0; f < 8; f++) {
  knob.circle(15, f * 30 + 15, 13, PANEL);
  const a = ((-135 + f * (270 / 7)) * Math.PI) / 180;
  knob.circle(15 + Math.sin(a) * 9, f * 30 + 15 - Math.cos(a) * 9, 2.5, ACCENT);
}
// Playlist window background (sub-bitmaps of pl.png) and a mini layout.
const pl = new Img(300, 140, BG);
pl.rect(0, 0, 300, 18, PANEL);
pl.bevel(282, 2, 14, 14, PANEL);
pl.glyph(285, 4, ['#...#', '.#.#.', '..#..', '.#.#.', '#...#'], WHITE);
const mini = new Img(160, 24, MAGENTA);
mini.rect(2, 0, 156, 24, PANEL);

const theme = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE Theme PUBLIC "-//VideoLAN//DTD VLC Skins V2.0//EN" "skin.dtd">
<Theme version="2.0" magnet="15">
  <ThemeInfo name="VltTest" author="Skinamp tests" webpage="https://example.invalid/vlttest"/>
  <Bitmap id="main" file="img/main.png" alphacolor="#FF00FF">
    <SubBitmap id="bg" x="0" y="0" width="400" height="120"/>
    <SubBitmap id="title" x="10" y="4" width="380" height="18"/>
    ${Object.keys(icons).map((k, i) => ['up', 'over', 'down'].map((s, j) => `<SubBitmap id="${k}.${s}" x="${i * 24}" y="${130 + j * 22}" width="22" height="20"/>`).join('')).join('\n    ')}
    <SubBitmap id="cursor" x="0" y="200" width="12" height="12"/>
    <SubBitmap id="grip" x="20" y="200" width="12" height="12"/>
  </Bitmap>
  <Bitmap id="anim" file="img/anim.png" alphacolor="#FF00FF" nbframes="4" fps="6" loop="1"/>
  <Bitmap id="vol" file="img/vol.png" alphacolor="#FF00FF"/>
  <Bitmap id="knob" file="img/knob.png" alphacolor="#FF00FF"/>
  <Bitmap id="mini" file="img/mini.png" alphacolor="#FF00FF"/>
  <Bitmap id="pl" file="img/pl.png" alphacolor="#FF00FF">
    <SubBitmap id="pl.bg" x="0" y="18" width="300" height="122"/>
    <SubBitmap id="pl.title" x="0" y="0" width="280" height="18"/>
    <SubBitmap id="pl.close" x="282" y="2" width="14" height="14"/>
  </Bitmap>
  <PopupMenu id="testmenu">
    <MenuItem label="Play" action="vlc.play()"/>
    <MenuItem label="Stop" action="vlc.stop()"/>
    <MenuSeparator/>
    <MenuItem label="Show playlist" action="plwin.show()"/>
  </PopupMenu>
  <Window id="main" x="100" y="100">
    <Layout id="full" width="400" height="120" minwidth="300" maxwidth="800" minheight="120" maxheight="120">
      <Image id="bg" image="bg" action="move" resize="scale" rightbottom="rightbottom"/>
      <Panel id="titlebar" x="10" y="4" width="380" height="18" rightbottom="righttop">
        <Image image="title" action="move" action2="main.setLayout(minimal)" resize="scale" rightbottom="righttop"/>
        <Text id="title" x="6" y="2" width="300" text="$N" font="defaultfont" color="#EBF0F8" rightbottom="righttop"/>
        <Image id="activity" x="356" y="5" image="anim" lefttop="righttop" rightbottom="righttop" visible="vlc.isPlaying"/>
      </Panel>
      <Group x="10" y="28">
        <Text id="time" x="0" y="0" width="160" text="$T / $D" font="defaultfont" color="#F0AA28"/>
        <Slider id="seek" x="0" y="24" points="(6,6),(374,6)" thickness="10" value="time" up="cursor" tooltiptext="$T" rightbottom="righttop" visible="vlc.isSeekable"/>
      </Group>
      <RadialSlider id="knob" x="300" y="34" sequence="knob" nbimages="8" minangle="45" maxangle="315" value="volume" tooltiptext="Volume $V%" lefttop="righttop" rightbottom="righttop"/>
      <Slider id="volbar" x="230" y="40" points="(0,4),(60,4)" value="volume" up="cursor" lefttop="righttop" rightbottom="righttop">
        <SliderBackground image="vol" nbvert="10"/>
      </Slider>
      <Panel id="controls" x="10" y="92" width="380" height="22" lefttop="leftbottom" rightbottom="rightbottom">
        <Panel id="transport" x="130" y="0" width="120" height="22" rightbottom="righttop" xkeepratio="true">
          <Button x="0" y="1" up="prev.up" over="prev.over" down="prev.down" action="playlist.previous()" tooltiptext="Previous"/>
          <Checkbox x="24" y="1" state="vlc.isPlaying" up1="play.up" over1="play.over" down1="play.down" up2="pause.up" over2="pause.over" down2="pause.down" action1="vlc.play()" action2="vlc.pause()" tooltiptext1="Play" tooltiptext2="Pause"/>
          <Button x="48" y="1" up="stop.up" over="stop.over" down="stop.down" action="vlc.stop()" tooltiptext="Stop"/>
          <Button x="72" y="1" up="next.up" over="next.over" down="next.down" action="playlist.next()" tooltiptext="Next"/>
        </Panel>
        <Checkbox id="pltoggle" x="330" y="1" state="plwin.isVisible" up1="list.up" over1="list.over" down1="list.down" up2="list.down" over2="list.over" down2="list.up" action1="plwin.show()" action2="plwin.hide()" tooltiptext1="Show playlist" tooltiptext2="Hide playlist" lefttop="righttop" rightbottom="righttop"/>
        <Button x="300" y="1" up="list.up" over="list.over" down="list.down" action="testmenu.popup()" tooltiptext="Menu" lefttop="righttop" rightbottom="righttop"/>
      </Panel>
      <Image id="grip" x="388" y="108" image="grip" action="resizeE" lefttop="rightbottom" rightbottom="rightbottom"/>
    </Layout>
    <Layout id="minimal" width="160" height="24">
      <Image image="mini" action="move" action2="main.setLayout(full)"/>
      <Checkbox x="4" y="2" state="vlc.isPlaying" up1="play.up" up2="pause.up" action1="vlc.play()" action2="vlc.pause()"/>
      <Text x="30" y="5" width="124" text="$t" font="defaultfont" color="#EBF0F8"/>
    </Layout>
  </Window>
  <Include file="playlist.xml"/>
</Theme>
`;

const playlist = `<!-- included by theme.xml -->
<Window id="plwin" x="100" y="220" visible="false">
  <Layout id="plnormal" width="300" height="140" minwidth="300" maxwidth="300" minheight="80" maxheight="400">
    <Image image="pl.bg" y="18" resize="scale" rightbottom="rightbottom" action="move"/>
    <Image image="pl.title" action="move"/>
    <Button x="282" y="2" up="pl.close" action="plwin.hide()" tooltiptext="Close"/>
    <Playtree id="list" x="4" y="22" width="276" height="114" font="defaultfont" fgcolor="#C8D2E0" playcolor="#F0AA28" selcolor="#3C5270" bgcolor1="#26344A" bgcolor2="#2C3C56" flat="true" rightbottom="rightbottom">
      <Slider x="284" y="22" points="(0,110),(0,0)" up="cursor" lefttop="righttop" rightbottom="rightbottom"/>
    </Playtree>
    <Image image="grip" x="288" y="128" action="resizeS" lefttop="rightbottom" rightbottom="rightbottom"/>
  </Layout>
</Window>
`;

const files = {
  'VltTest/theme.xml': Buffer.from(theme),
  'VltTest/playlist.xml': Buffer.from(playlist),
  'VltTest/img/main.png': main.png(),
  'VltTest/img/anim.png': anim.png(),
  'VltTest/img/vol.png': vol.png(),
  'VltTest/img/knob.png': knob.png(),
  'VltTest/img/mini.png': mini.png(),
  'VltTest/img/pl.png': pl.png(),
};
mkdirSync('samples', { recursive: true });
const out = tar(files);
writeFileSync('samples/VltTest.vlt', out);
console.log(`wrote samples/VltTest.vlt (${out.length} bytes)`);
