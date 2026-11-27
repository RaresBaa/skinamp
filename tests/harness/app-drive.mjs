// Drives the built app through the DevTools protocol: launches it with a scratch profile, a
// generated beat and a skin, then runs steps against its windows (the player's page and the
// skin's own windows are separate targets). Used for checks that need the real app (MilkDrop's
// host side, skin windows). Opens windows on the desktop.
//   npm run build && node tests/harness/app-drive.mjs <skin> <out-dir> <steps.mjs>
// steps.mjs default-exports async (t) => {...}; `t` has targets(), page(match), shot(page, file),
// stats(page, rect), key(page, key, mods), click(page, x, y, mods), sleep(ms), check(name, ok, detail).
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const electron = require('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [skin, outDir = '.', stepsFile] = process.argv.slice(2);
if (!skin || !stepsFile) throw new Error('usage: app-drive.mjs <skin> <out-dir> <steps.mjs>');
mkdirSync(outDir, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};

/** 30 s of a beat: a kick on every beat (120 bpm), a hi-hat between, a bass line. */
function beatWav(path) {
  const rate = 44100;
  const n = rate * 30;
  const b = Buffer.alloc(44 + n * 4);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 4, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 4, 40);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const beat = t % 0.5;
    const kick = beat < 0.15 ? Math.sin(2 * Math.PI * (50 + 100 * Math.exp(-beat * 30)) * beat) * Math.exp(-beat * 18) : 0;
    const hb = (t + 0.25) % 0.5;
    const hat = hb < 0.05 ? noise() * Math.exp(-hb * 80) * 0.3 : 0;
    const bass = Math.sin(2 * Math.PI * [55, 55, 82.4, 73.4][Math.floor(t / 2) % 4] * t) * 0.25;
    const v = Math.max(-1, Math.min(1, kick * 0.8 + hat + bass));
    b.writeInt16LE(Math.round(v * 26000), 44 + i * 4);
    b.writeInt16LE(Math.round(v * 26000), 46 + i * 4);
  }
  writeFileSync(path, b);
}

const port = 9400 + Math.floor(Math.random() * 300);
const dir = mkdtempSync(join(tmpdir(), 'skinamp-drive-'));
const track = join(dir, 'beat.wav');
beatWav(track);
const env = { ...process.env, SKINAMP_LOG: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${join(dir, 'profile')}`, `--skin=${resolve(skin)}`, '--autoplay', track], { env, stdio: 'ignore' });

const conns = new Map();
async function connectTo(t) {
  if (conns.has(t.id)) return conns.get(t.id);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id) {
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    else if (msg.method === 'Runtime.consoleAPICalled' && /error|warn/.test(msg.params.type)) errors.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  };
  const send = (method, params = {}) =>
    new Promise((res) => {
      const n = ++id;
      pending.set(n, res);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const evaluate = async (expression) => {
    const msg = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (msg.result?.exceptionDetails) return { error: msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text };
    return msg.result?.result?.value;
  };
  await send('Runtime.enable');
  const c = { target: t, send, evaluate, errors, close: () => ws.close() };
  conns.set(t.id, c);
  return c;
}
const targets = async () => {
  try {
    return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  } catch {
    return [];
  }
};
/** The first target whose url (or title) matches, waiting for it. */
async function page(match, ms = 15000) {
  for (let i = 0; i < ms / 250; i++) {
    const t = (await targets()).find((x) => (x.type === 'page' || x.type === 'iframe') && (match.test(x.url) || match.test(x.title)));
    if (t) return connectTo(t);
    await sleep(250);
  }
  throw new Error(`no target matching ${match}`);
}
/** A screenshot of a page target, saved, and its pixels analysed in that page. */
async function shot(p, file) {
  const r = await p.send('Page.captureScreenshot', { format: 'png' });
  if (!r.result) throw new Error(`screenshot failed: ${JSON.stringify(r.error)}`);
  writeFileSync(join(outDir, file), Buffer.from(r.result.data, 'base64'));
  return r.result.data;
}
/** Lit share and a checksum of a rectangle (CSS px) of a page's screenshot. */
async function stats(p, rect) {
  const data = await shot(p, `_stats.png`);
  return p.evaluate(`(async () => {
    const img = new Image(); img.src = 'data:image/png;base64,${data}'; await img.decode();
    const dpr = img.naturalWidth / innerWidth;
    const [x, y, w, h] = ${JSON.stringify(rect)}.map((v) => Math.round(v * dpr));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); g.drawImage(img, x, y, w, h, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data; let lit = 0, sum = 0;
    for (let i = 0; i < d.length; i += 4) { const v = d[i] + d[i + 1] + d[i + 2]; sum = (sum + v * (i + 1)) % 1000000007; if (v > 40) lit++; }
    return { lit: +(lit / (w * h)).toFixed(3), sum };
  })()`);
}
const KEY_CODES = { k: 75, d: 68, l: 76 };
async function key(p, k, mods = 0) {
  const base = { key: k, code: `Key${k.toUpperCase()}`, modifiers: mods, windowsVirtualKeyCode: KEY_CODES[k] ?? k.toUpperCase().charCodeAt(0) };
  await p.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}
async function click(p, x, y, mods = 0) {
  for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers: mods });
}

try {
  const steps = (await import(pathToFileURL(resolve(stepsFile)).href)).default;
  await steps({ targets, page, shot, stats, key, click, sleep, check, outDir });
} catch (e) {
  console.log('FAIL', e.stack ?? e.message);
  failed++;
} finally {
  for (const c of conns.values()) {
    if (c.errors.length) console.log(`errors in ${c.target.url}:\n  ${c.errors.slice(0, 10).join('\n  ')}`);
    c.close();
  }
  try {
    if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
    else app.kill();
  } catch {
    app.kill();
  }
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
