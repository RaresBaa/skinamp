// Imports a VLC / K-Jöfol / Winamp classic skin with the real importer (in headless Chrome), writes
// the package next to a stub SDK (sdk-stub.js) and screenshots it after scripted mouse input.
// Html-engine skins otherwise need Electron's skin:// protocol; this runs them as plain files.
//
// node tests/harness/skinpage.mjs <skin file> <out.png> [actions] [query]
//   actions: comma-separated: wait:ms  move:x:y  click:x:y  dbl:x:y  press:x:y  release:x:y  type:text  key:Enter
//            eval:<js, URI-encoded>
//            drag:x1:y1:x2:y2  wheel:x:y:dy  (coordinates relative to the page's top-left)
//   query:   start state for the stub, e.g. "state=playing&tracks=5&cover=1"
// Prints the import warnings, page errors and the commands the skin sent.
// Run `npm run harness` first (it builds dist/harness/importer.js).
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [skinPath, out = 'skin.png', actions = 'wait:500', query = ''] = process.argv.slice(2);
if (!skinPath) throw new Error('usage: skinpage.mjs <skin> <out.png> [actions] [query]');
const chromePath =
  process.env.CHROME ??
  { win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe', darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', linux: 'google-chrome' }[process.platform];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = 9800 + Math.floor(Math.random() * 400);
const profile = mkdtempSync(join(tmpdir(), 'skinamp-skinpage-'));
const chrome = spawn(chromePath, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--allow-file-access-from-files', '--window-size=1000,800', 'about:blank']);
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
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
  return r.result?.result?.value;
};
await send('Runtime.enable');
await send('Page.enable');

try {
  // 1. Import with the real importer.
  const imp = resolve('dist/harness/importer.html');
  writeFileSync(imp, '<!doctype html><meta charset="utf-8"><script src="importer.js"></script>');
  await send('Page.navigate', { url: pathToFileURL(imp).href });
  for (let i = 0; i < 100 && !(await evaluate("typeof importSkin === 'function'")); i++) await sleep(100);
  const name = basename(skinPath, extname(skinPath));
  const b64 = readFileSync(skinPath).toString('base64');
  const res = await evaluate(`importSkin(${JSON.stringify(b64)}, ${JSON.stringify(name)})`);
  console.log(`imported "${res.manifest.name}" (${Object.keys(res.files).length} files)`);
  for (const w of res.warnings) console.log(`  warning: ${w}`);

  // 2. Write the package, with the stub SDK loaded before the skin's scripts.
  const dir = resolve('dist/harness/skin', name.replace(/[^\w.-]+/g, '_'));
  rmSync(dir, { recursive: true, force: true });
  for (const [p, data] of Object.entries(res.files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), Buffer.from(data, 'base64'));
  }
  const entry = join(dir, res.manifest.entry);
  copyFileSync(resolve('tests/harness/sdk-stub.js'), join(dirname(entry), 'sdk-stub.js'));
  writeFileSync(entry, readFileSync(entry, 'utf8').replace('<body>', '<body><script src="sdk-stub.js"></script>'));

  // 3. Run it, apply the input, screenshot.
  logs.length = 0;
  await send('Page.navigate', { url: `${pathToFileURL(entry).href}?${query}` });
  await sleep(800);
  const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, ...extra });
  for (const step of actions.split(',').filter(Boolean)) {
    const [kind, ...n] = step.split(':');
    const [a, b, c, d] = n.map(Number);
    if (kind === 'wait') await sleep(a);
    else if (kind === 'move') await mouse('mouseMoved', a, b);
    else if (kind === 'press') await mouse('mouseMoved', a, b), await mouse('mousePressed', a, b);
    else if (kind === 'release') await mouse('mouseReleased', a, b);
    else if (kind === 'click' || kind === 'dbl') {
      await mouse('mouseMoved', a, b);
      await mouse('mousePressed', a, b);
      await mouse('mouseReleased', a, b);
      if (kind === 'dbl') {
        await mouse('mousePressed', a, b, { clickCount: 2 });
        await mouse('mouseReleased', a, b, { clickCount: 2 });
      }
    } else if (kind === 'drag') {
      await mouse('mouseMoved', a, b);
      await mouse('mousePressed', a, b);
      for (let k = 1; k <= 8; k++) await mouse('mouseMoved', a + ((c - a) * k) / 8, b + ((d - b) * k) / 8, { buttons: 1 });
      await mouse('mouseReleased', c, d);
    } else if (kind === 'wheel') await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: a, y: b, deltaX: 0, deltaY: c });
    // eval:<encodeURIComponent(js)>: prints the expression's value (commas must be encoded)
    else if (kind === 'eval') console.log('eval:', JSON.stringify(await evaluate(decodeURIComponent(n.join(':')))));
    // type:some text (into the focused element)   key:Enter / key:Escape / key:Tab
    else if (kind === 'type') await send('Input.insertText', { text: n.join(':') });
    else if (kind === 'key') {
      // key:Enter, key:x, key:Ctrl+d, key:Alt+Shift+f (modifiers before the key, joined by +).
      const parts = n[0].split('+');
      const k = parts.pop();
      const bits = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };
      const modifiers = parts.reduce((m, p) => m | (bits[p] ?? 0), 0);
      const codes = { Enter: 13, Escape: 27, Tab: 9, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
      const letter = /^[a-z]$/i.test(k);
      const base = { key: k, code: letter ? `Key${k.toUpperCase()}` : k, modifiers, windowsVirtualKeyCode: codes[k] ?? (letter ? k.toUpperCase().charCodeAt(0) : 0) };
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: n[0] === 'Enter' ? '\r' : undefined });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    }
    await sleep(60);
  }
  await sleep(300);
  console.log(`page: ${await evaluate('document.title')}`);
  console.log(`commands: ${JSON.stringify(await evaluate('window.__commands'))}`);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`screenshot: ${out}`);
} finally {
  if (logs.length) console.log(logs.join('\n'));
  ws.close();
  chrome.kill();
}
