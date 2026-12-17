// Screenshots the browser harness through the Chrome DevTools Protocol, with real
// waiting, real mouse input and console capture.
//
// node tests/harness/shoot.mjs <query> <out.png> [waitMs] [actions]
//   actions: comma-separated steps, e.g. "click:197:110,wait:1500,move:300:60"
//   (coordinates are relative to the skin window's top-left corner)
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Optional 5th argument: a JS expression evaluated in the page at the end (printed as JSON).
const [query = 'skin=default', out = 'shot.png', waitMs = '3000', actions = '', probe = ''] = process.argv.slice(2);
const chromePath =
  process.env.CHROME ??
  {
    win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    linux: 'google-chrome',
  }[process.platform];

const FRAME = { x: 10, y: 10 }; // the harness page's #frame offset
const port = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(join(tmpdir(), 'skinamp-harness-'));
const chrome = spawn(chromePath, [
  '--headless=new',
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  '--allow-file-access-from-files',
  '--autoplay-policy=no-user-gesture-required',
  '--window-size=900,700',
  '--disable-popup-blocking',
  'about:blank',
]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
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
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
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

await send('Runtime.enable');
await send('Page.enable');
const url = `${pathToFileURL(resolve('dist/harness/harness.html')).href}?${query}`;
await send('Page.navigate', { url });
await sleep(Number(waitMs));

const mouse = (type, x, y) =>
  send('Input.dispatchMouseEvent', { type, x: FRAME.x + x, y: FRAME.y + y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
for (const step of actions.split(',').filter(Boolean)) {
  const [kind, a, b] = step.split(':');
  if (kind === 'wait') await sleep(Number(a));
  if (kind === 'move') await mouse('mouseMoved', Number(a), Number(b));
  if (kind === 'click') {
    await mouse('mouseMoved', Number(a), Number(b));
    await mouse('mousePressed', Number(a), Number(b));
    await mouse('mouseReleased', Number(a), Number(b));
  }
  // key:Tab, key:Enter, key:a… (a real key press in the focused frame)
  if (kind === 'key') {
    const named = { Tab: 9, Enter: 13, Space: 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
    const key = a === 'Space' ? ' ' : a;
    const code = named[a] ?? key.toUpperCase().charCodeAt(0);
    const base = { key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: key.length === 1 ? key : a === 'Enter' ? '\r' : undefined });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  if (kind === 'press') {
    await mouse('mouseMoved', Number(a), Number(b));
    await mouse('mousePressed', Number(a), Number(b));
  }
}

const eval_ = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value;
const state = await eval_('JSON.stringify({ title: document.title, clickThrough: document.body.classList.contains("click-through"), log: document.getElementById("log").textContent })');

if (probe) {
  const r = await send('Runtime.evaluate', { expression: `JSON.stringify((() => { ${probe} })())`, returnByValue: true });
  const res = r.result ?? {};
  console.log('probe:', res.exceptionDetails ? `EXCEPTION ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}` : res.result?.value);
}

const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log(`screenshot: ${out}`);
console.log(`page: ${state}`);
if (logs.length) console.log(logs.join('\n'));
ws.close();
chrome.kill();
