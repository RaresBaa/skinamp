// Renders build/icon.svg into the app icons with Electron's own Chromium (no image libraries):
//   build/icons/<n>x<n>.png  (Linux packages, the window icon)
//   build/icon.ico           (Windows: 16 to 256 px, PNG-compressed entries)
// Usage: npm run icon
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '..');
const svg = readFileSync(join(root, 'build/icon.svg'));
const PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

const render = `async (svg64, sizes) => {
  const img = new Image();
  img.src = 'data:image/svg+xml;base64,' + svg64;
  await img.decode();
  const out = {};
  for (const n of sizes) {
    const c = document.createElement('canvas');
    c.width = c.height = n;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, n, n);
    out[n] = c.toDataURL('image/png').split(',')[1];
  }
  return out;
}`;

function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, e);
    header.writeUInt8(size >= 256 ? 0 : size, e + 1);
    header.writeUInt8(0, e + 2); // palette
    header.writeUInt8(0, e + 3);
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('data:text/html,<!doctype html>');
  const out = await win.webContents.executeJavaScript(`(${render})(${JSON.stringify(svg.toString('base64'))}, ${JSON.stringify(PNG_SIZES)})`);
  mkdirSync(join(root, 'build/icons'), { recursive: true });
  for (const n of PNG_SIZES) writeFileSync(join(root, `build/icons/${n}x${n}.png`), Buffer.from(out[n], 'base64'));
  writeFileSync(join(root, 'build/icon.ico'), ico(ICO_SIZES.map((size) => ({ size, data: Buffer.from(out[size], 'base64') }))));
  console.log(`wrote build/icons/*.png (${PNG_SIZES.join(', ')}) and build/icon.ico`);
  app.quit();
});
