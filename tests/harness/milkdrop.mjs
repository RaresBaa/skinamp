// MilkDrop engine (dist/renderer/milkdrop.js) in headless Chrome: frames come out, they move with
// the audio, presets switch and blend, resizing works, and a strip of frames is saved to look at.
//   npm run build && node tests/harness/milkdrop.mjs [out.png]
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const out = process.argv[2] ?? 'milkdrop.png';
const chromePath =
  process.env.CHROME ??
  { win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe', darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', linux: 'google-chrome' }[process.platform];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};

const port = 9800 + Math.floor(Math.random() * 400);
const profile = mkdtempSync(join(tmpdir(), 'skinamp-milkdrop-'));
const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--allow-file-access-from-files', '--enable-unsafe-swiftshader', 'about:blank']);
let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
  } catch {}
}
if (!target) throw new Error('chrome did not start');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let seq = 0;
const pending = new Map();
const logs = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  } else if (msg.method === 'Runtime.exceptionThrown') {
    logs.push(`EXCEPTION: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  }
});
const send = (method, params = {}) =>
  new Promise((r) => {
    const id = ++seq;
    pending.set(id, r);
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
await send('Runtime.enable');

try {
  const page = resolve('dist/renderer/milkdrop-test.html');
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#222"><script type="module">
import { createMilkdrop } from './milkdrop.js';
const W = 320, H = 180;
const wave = new Uint8Array(2048);
let t = 0;
// A beat: a 2 Hz pulse of a low tone plus a quieter high one.
const fill = (loud) => { for (let i = 0; i < wave.length; i++, t++) { const env = loud ? 0.5 + 0.5 * Math.max(0, Math.sin(t / 44100 * Math.PI * 4)) : 0; wave[i] = 128 + Math.round(120 * env * (0.7 * Math.sin(t / 44100 * 2 * Math.PI * 80) + 0.3 * Math.sin(t / 44100 * 2 * Math.PI * 2500))); } };
const stats = (bmp) => { const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0); const d = g.getImageData(0, 0, bmp.width, bmp.height).data; let lit = 0, sum = 0; for (let i = 0; i < d.length; i += 4) { const v = d[i] + d[i + 1] + d[i + 2]; sum += v; if (v > 30) lit++; } return { lit: lit / (d.length / 4), sum, w: bmp.width, h: bmp.height, c }; };
window.run = async () => {
  const md = createMilkdrop(W, H);
  const first = md.preset;
  const strip = document.createElement('canvas'); strip.width = W * 4; strip.height = H; document.body.appendChild(strip);
  const sg = strip.getContext('2d');
  const shots = [];
  for (let f = 0; f < 240; f++) {
    fill(true);
    const bmp = md.frame(wave);
    if (f === 120 || f === 239) { const s = stats(bmp); shots.push(s); sg.drawImage(s.c, (shots.length - 1) * W, 0); }
    bmp.close();
    await new Promise((r) => requestAnimationFrame(r));
  }
  md.next();
  const second = md.preset;
  for (let f = 0; f < 120; f++) { fill(true); const bmp = md.frame(wave); if (f === 119) { const s = stats(bmp); shots.push(s); sg.drawImage(s.c, 2 * W, 0); } bmp.close(); await new Promise((r) => requestAnimationFrame(r)); }
  md.previous();
  const back = md.preset;
  md.resize(200, 100);
  fill(false);
  const small = md.frame(null); const smallW = small.width, smallH = small.height; small.close();
  md.resize(W, H);
  for (let f = 0; f < 60; f++) { fill(true); md.frame(wave).close(); }
  const s4 = stats(md.frame(wave)); sg.drawImage(s4.c, 3 * W, 0);
  md.title('Test Artist - Harness Tone');
  md.select(md.presets[5]);
  const selected = md.preset === md.presets[5] && md.presets.length > 50;
  return { selected, first, second, back, lit: shots.map((s) => s.lit), sums: shots.map((s) => s.sum), size: [shots[0].w, shots[0].h], smallW, smallH, stored: localStorage.getItem('milkdrop.preset') };
};
window.ready = true;
</script>`,
  );
  await send('Page.enable');
  await send('Page.navigate', { url: pathToFileURL(page).href });
  for (let i = 0; i < 100 && !(await evaluate('window.ready === true')); i++) await sleep(100);
  const r = await evaluate('window.run()');
  console.log(`presets: "${r.first}" → "${r.second}" → back "${r.back}"`);
  check('frames are the asked size', r.size[0] === 320 && r.size[1] === 180, r.size.join('x'));
  check('frames are not black', r.lit.every((l) => l > 0.05), r.lit.map((l) => `${(l * 100).toFixed(0)}% lit`).join(', '));
  check('the picture moves between frames', r.sums[0] !== r.sums[1]);
  check('next() picks another preset', r.second && r.second !== r.first);
  check('previous() goes back', r.back === r.first);
  check('the preset is remembered', r.stored === r.back);
  check('select() switches to a named preset', r.selected);
  check('resize changes the frame size', r.smallW === 200 && r.smallH === 100, `${r.smallW}x${r.smallH}`);
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1280, height: 180, scale: 1 } });
  writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`saved ${out}`);
  rmSync(page, { force: true });
} catch (e) {
  console.log('FAIL', e.message);
  failed++;
} finally {
  for (const l of logs) console.log(l);
  ws.close();
  chrome.kill();
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {}
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
