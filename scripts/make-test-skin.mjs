// Generates samples/OrbitTest.wmz: a small Windows Media Player skin that exercises
// the importer (clipped non-rectangular view, mapped button group, seek slider,
// bound/scrolling text, effects, player events, intro animation, UTF-16 .wms).
import { zipSync } from 'fflate';
import { mkdirSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

// ───── tiny PNG writer ─────
function png(w, h, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

class Img {
  constructor(w, h, fill = [0, 0, 0]) {
    this.w = w;
    this.h = h;
    this.d = new Uint8Array(w * h * 4);
    this.each((x, y) => fill);
  }
  set(x, y, [r, g, b]) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    this.d[i] = r;
    this.d[i + 1] = g;
    this.d[i + 2] = b;
    this.d[i + 3] = 255;
  }
  each(fn) {
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      const c = fn(x, y);
      if (c) this.set(x, y, c);
    }
  }
  circle(cx, cy, r, c) {
    this.each((x, y) => ((x - cx) ** 2 + (y - cy) ** 2 <= r * r ? c : null));
  }
  rect(x0, y0, w, h, c) {
    this.each((x, y) => (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h ? c : null));
  }
  tri(ax, ay, bx, by, cx, cy, c) {
    const s = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
    this.each((x, y) => {
      const d1 = s(x, y, ax, ay, bx, by);
      const d2 = s(x, y, bx, by, cx, cy);
      const d3 = s(x, y, cx, cy, ax, ay);
      const neg = d1 < 0 || d2 < 0 || d3 < 0;
      const pos = d1 > 0 || d2 > 0 || d3 > 0;
      return neg && pos ? null : c;
    });
  }
  png() {
    return png(this.w, this.h, this.d);
  }
}

const W = 320;
const H = 140;
const MAGENTA = [255, 0, 255];

// Shape: a big disc on the left fused with a rounded capsule on the right.
const inShape = (x, y) => {
  const disc = (x - 70) ** 2 + (y - 70) ** 2 <= 68 ** 2;
  // Rounded rectangle from x=100..W-4, y=18..122 with corner radius 22.
  const rr = 22;
  const qx = Math.min(Math.max(x, 100 + rr), W - 4 - rr);
  const qy = Math.min(Math.max(y, 18 + rr), 122 - rr);
  const rounded = (x - qx) ** 2 + (y - qy) ** 2 <= rr * rr;
  return disc || rounded;
};

const buttons = [
  { id: 'prev', x: 152, color: [255, 0, 0] },
  { id: 'play', x: 187, color: [0, 255, 0] },
  { id: 'pause', x: 222, color: [0, 0, 255] },
  { id: 'stop', x: 257, color: [255, 255, 0] },
  { id: 'next', x: 292, color: [0, 255, 255] },
];
const BY = 100;
const BR = 14;
const small = [
  { id: 'panel', x: 246, y: 30, color: [0, 128, 255] },
  { id: 'min', x: 268, y: 30, color: [128, 0, 255] },
  { id: 'close', x: 290, y: 30, color: [255, 128, 0] },
];

function glyph(img, id, x, y, c) {
  switch (id) {
    case 'play': img.tri(x - 4, y - 7, x - 4, y + 7, x + 7, y, c); break;
    case 'pause': img.rect(x - 6, y - 6, 4, 12, c); img.rect(x + 2, y - 6, 4, 12, c); break;
    case 'stop': img.rect(x - 5, y - 5, 10, 10, c); break;
    case 'prev': img.rect(x - 7, y - 6, 2, 12, c); img.tri(x + 6, y - 6, x + 6, y + 6, x - 4, y, c); break;
    case 'next': img.rect(x + 5, y - 6, 2, 12, c); img.tri(x - 6, y - 6, x - 6, y + 6, x + 4, y, c); break;
    case 'min': img.rect(x - 3, y, 6, 2, c); break;
    case 'panel': img.rect(x - 3, y - 3, 6, 1, c); img.rect(x - 3, y, 6, 1, c); img.rect(x - 3, y + 3, 6, 1, c); break;
    case 'close': img.rect(x - 3, y - 1, 6, 2, c); img.rect(x - 1, y - 3, 2, 6, c); break;
  }
}

function face(buttonFill, smallFill) {
  const img = new Img(W, H, MAGENTA);
  img.each((x, y) => {
    if (!inShape(x, y)) return null;
    const t = y / H;
    const edge = !inShape(x - 2, y) || !inShape(x + 2, y) || !inShape(x, y - 2) || !inShape(x, y + 2);
    if (edge) return [90, 200, 255];
    return [Math.round(14 + 10 * t), Math.round(22 + 30 * t), Math.round(48 + 40 * t)];
  });
  // Viz well inside the disc.
  img.circle(70, 70, 52, [6, 10, 22]);
  for (const b of buttons) {
    img.circle(b.x, BY, BR, buttonFill);
    glyph(img, b.id, b.x, BY, [235, 245, 255]);
  }
  for (const s of small) {
    img.circle(s.x, s.y, 8, smallFill(s.id));
    glyph(img, s.id, s.x, s.y, [20, 20, 30]);
  }
  return img;
}

const smallColor = (base) => (id) => ({ close: base[0], min: base[1], panel: base[2] })[id];
const bg = face([40, 77, 110], smallColor([[200, 70, 90], [210, 170, 70], [70, 170, 210]]));
const hover = face([63, 143, 201], smallColor([[255, 100, 120], [255, 210, 90], [110, 210, 255]]));
const down = face([20, 40, 60], smallColor([[140, 40, 60], [150, 120, 40], [40, 110, 150]]));
const disabled = face([34, 44, 58], smallColor([[200, 70, 90], [210, 170, 70], [70, 170, 210]]));

// Panel view close button.
const pclose = new Img(14, 14, MAGENTA);
pclose.circle(6.5, 6.5, 6.6, [200, 70, 90]);
glyph(pclose, 'close', 7, 7, [20, 20, 30]);
const pcloseHover = new Img(14, 14, MAGENTA);
pcloseHover.circle(6.5, 6.5, 6.6, [255, 110, 130]);
glyph(pcloseHover, 'close', 7, 7, [20, 20, 30]);

const map = new Img(W, H, [0, 0, 0]);
for (const b of buttons) map.circle(b.x, BY, BR, b.color);
for (const s of small) map.circle(s.x, s.y, 8, s.color);

const track = new Img(150, 8, [10, 16, 30]);
track.rect(0, 0, 150, 1, [60, 110, 150]);
track.rect(0, 7, 150, 1, [60, 110, 150]);
const fill = new Img(150, 8, [10, 16, 30]);
fill.rect(0, 1, 150, 6, [90, 210, 255]);
const thumb = new Img(12, 12, MAGENTA);
thumb.circle(5.5, 5.5, 5.6, [235, 245, 255]);

const wms = `<?xml version="1.0" encoding="UTF-16"?>
<!-- Orbit: test skin for the Skinamp WMP importer -->
<THEME id="orbit" title="Orbit Test" author="Skinamp" scriptFile="orbit.js">
  <VIEW id="main" titleBar="false" backgroundImage="bg.png" clippingColor="#FF00FF"
        onload="JScript:intro();" timerInterval="1000" ontimer="JScript:tick();">
    <PLAYER playState_onchange="JScript:onState(player.playState);" />
    <BUTTONGROUP id="buttons" mappingImage="map.png" hoverImage="hover.png" downImage="down.png" disabledImage="disabled.png">
      <BUTTONELEMENT mappingColor="#0080FF" upToolTip="Playlist panel" onclick="JScript:togglePanel();" />
      <PREVELEMENT mappingColor="#FF0000" upToolTip="Previous" />
      <PLAYELEMENT mappingColor="#00FF00" upToolTip="Play" />
      <PAUSEELEMENT mappingColor="#0000FF" upToolTip="Pause" />
      <STOPELEMENT mappingColor="#FFFF00" upToolTip="Stop" />
      <NEXTELEMENT mappingColor="#00FFFF" upToolTip="Next" />
      <BUTTONELEMENT mappingColor="#8000FF" upToolTip="Minimize" onclick="JScript:view.minimize();" />
      <BUTTONELEMENT mappingColor="#FF8000" upToolTip="Close" onclick="JScript:view.close();" />
    </BUTTONGROUP>
    <EFFECTS id="viz" left="30" top="38" width="80" height="64" foregroundColor="#5AD1FF" />
    <TEXT id="titleText" left="132" top="20" width="122" fontFace="Segoe UI" fontSize="10" fontStyle="bold"
          foregroundColor="#DDF3FF" scrolling="true" value="wmpprop:player.currentMedia.name">
    <TEXT id="timeText" left="132" top="40" width="90" fontSize="8" foregroundColor="#7FB2D9"
          value="wmpprop:player.controls.currentPositionString" />
    <TEXT id="statusText" left="224" top="40" width="80" fontSize="8" justification="right" foregroundColor="#7FB2D9" value="Ready" />
    <SEEKSLIDER id="seek" left="138" top="62" width="160" height="12" backgroundImage="track.png" foregroundImage="fill.png"
                thumbImage="thumb.png" transparencyColor="#FF00FF" tiled="true" />
  </VIEW>

  <!-- Second window: opened with theme.openView, resizable, uses _onchange handlers. -->
  <VIEW id="panel" title="Orbit Panel" width="230" height="160" minWidth="200" minHeight="140" resizable="true"
        backgroundColor="#0E1630" scriptFile="orbit.js"
        onload="JScript:theme.savePreference('panelOpen', 'true');">
    <CONTROLS currentPosition_onchange="JScript:posText.value = Math.floor(player.controls.currentPosition) + ' s';" />
    <TEXT id="panelTitle" left="12" top="9" width="120" fontSize="9" fontStyle="bold" foregroundColor="#DDF3FF" value="Orbit playlist" />
    <TEXT id="posText" left="140" top="10" width="50" fontSize="8" justification="right" foregroundColor="#7FB2D9"
          horizontalAlignment="right" value="0 s" />
    <BUTTON id="panelClose" left="204" top="8" image="pclose.png" hoverImage="pclose_h.png" transparencyColor="#FF00FF"
            horizontalAlignment="right" upToolTip="Close" onclick="JScript:theme.savePreference('panelOpen', 'false'); view.close();" />
    <PLAYLIST id="pl" left="10" top="30" width="210" height="92" backgroundColor="#0A1020" foregroundColor="#9FC8E8"
              itemPlayingColor="#5AD1FF" fontSize="8" horizontalAlignment="stretch" verticalAlignment="stretch" />
    <TEXT left="12" top="132" width="30" fontSize="8" foregroundColor="#7FB2D9" value="Vol" verticalAlignment="bottom" />
    <SLIDER id="vol" left="40" top="134" width="130" height="12" min="0" max="100" backgroundImage="track.png"
            foregroundImage="fill.png" thumbImage="thumb.png" transparencyColor="#FF00FF" tiled="true"
            verticalAlignment="bottom" value="wmpprop:player.settings.volume"
            value_onchange="player.settings.volume = value; volText.value = Math.round(value) + '%';" />
    <TEXT id="volText" left="176" top="132" width="40" fontSize="8" foregroundColor="#7FB2D9"
          verticalAlignment="bottom" value="" />
  </VIEW>
</THEME>
`;

const js = `// Orbit skin script (JScript-compatible)
var ticks = 0;
var lastState = 0;

function intro() {
  titleText.alphaBlend = 0;
  timeText.alphaBlend = 0;
  statusText.alphaBlend = 0;
  seek.alphaBlend = 0;
  viz.alphaBlend = 0;
  TitleText.left = 330;               // COM names are case-insensitive
  titleText.moveTo(132, 20, 700);
  titleText.alphaBlendTo(255, 700);
  timeText.alphaBlendTo(255, 1000);
  statusText.alphaBlendTo(255, 1000);
  seek.alphaBlendTo(255, 1300);
  viz.alphaBlendTo(255, 1600);
  if (theme.loadPreference("launches") == "--") theme.savePreference("launches", 0);
  theme.savePreference("launches", parseInt(theme.loadPreference("launches")) + 1);
  // Reopen the panel window if it was open last time (open by default), like real skins do.
  if (theme.loadPreference("panelOpen") != "false") theme.openView("panel");
}

function togglePanel() {
  if (theme.loadPreference("panelOpen") == "true") {
    theme.savePreference("panelOpen", "false");
    theme.closeView("panel");
  } else theme.openView("panel");
}

function onState(s) {
  statusText.value = s == 3 ? "Playing" : s == 2 ? "Paused" : s == 1 ? "Stopped" : "Ready";
}

function player::PlayStateChange(ns) {
  lastState = ns;
}

function tick() {
  ticks++;
}
`;

// .wms files from WMP are usually UTF-16LE with a BOM.
const wmsBytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(wms, 'utf16le')]);

const zip = zipSync({
  'orbit.wms': new Uint8Array(wmsBytes),
  'orbit.js': new Uint8Array(Buffer.from(js, 'utf8')),
  'bg.png': new Uint8Array(bg.png()),
  'hover.png': new Uint8Array(hover.png()),
  'down.png': new Uint8Array(down.png()),
  'disabled.png': new Uint8Array(disabled.png()),
  'map.png': new Uint8Array(map.png()),
  'track.png': new Uint8Array(track.png()),
  'fill.png': new Uint8Array(fill.png()),
  'thumb.png': new Uint8Array(thumb.png()),
  'pclose.png': new Uint8Array(pclose.png()),
  'pclose_h.png': new Uint8Array(pcloseHover.png()),
});

mkdirSync('samples', { recursive: true });
writeFileSync('samples/OrbitTest.wmz', zip);
writeFileSync('samples/orbit-preview.png', bg.png());
console.log(`wrote samples/OrbitTest.wmz (${zip.length} bytes)`);
