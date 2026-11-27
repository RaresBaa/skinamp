// node press.mjs <skin> <track> <x> <y>  — x,y in skin-frame coords of the main window. Logs state transitions around a press.
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const repo = fileURLToPath(new URL('../../..', import.meta.url));
const require = createRequire(join(repo, 'package.json'));
const electron = require('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [skin, track, xs, ys] = process.argv.slice(2);
const port = 9900 + Math.floor(Math.random() * 90);
const env = { ...process.env, SKINAMP_LOG: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const profile = mkdtempSync(join(tmpdir(), 'probe-'));
const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--skin=${skin}`, '--autoplay', track], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
const logs = [];
app.stdout.on('data', (d) => logs.push(String(d)));
app.stderr.on('data', (d) => logs.push(String(d)));
async function conn(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pend = new Map();
  const cons = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id) pend.get(msg.id)?.(msg);
    else if (msg.method === 'Runtime.consoleAPICalled') cons.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result?.result?.value;
  await send('Runtime.enable');
  return { send, ev, cons, ws };
}
try {
  await sleep(5000);
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const mainT = list.find((t) => t.type === 'page' && /index\.html/.test(t.url) && !/skin:/.test(t.url));
  const frameT = list.find((t) => t.type === 'iframe' && /^skin:/.test(t.url));
  const main = await conn(mainT);
  const frame = frameT ? await conn(frameT) : null;
  const off = await main.ev(`(() => { const f = document.querySelector('iframe'); const r = f.getBoundingClientRect(); return [r.left, r.top]; })()`);
  await main.ev(`window.__log = []; (function poll(){ const s = window.skinampPlayer?.state; if (window.__log.at(-1)?.[1] !== s) window.__log.push([Math.round(performance.now()), s]); setTimeout(poll, 5); })()`);
  if (frame) await frame.ev(`(() => { const pl = window.skinamp.player; for (const k of ['play','pause','toggle','stop','resume']) { const f = pl[k]; try { pl[k] = (...a) => { console.log('player.'+k, new Error().stack.split(String.fromCharCode(10)).slice(2,6).join(' | ')); return f.apply(pl, a); }; } catch (e) { console.log('cannot patch', k, e.message); } } console.log('frozen', Object.isFrozen(pl)); })(); const PE = [...document.querySelectorAll('[data-action]')].find(n => n.dataset.action === 'PAUSE'); for (const t of ['mousedown','mouseup']) { PE.addEventListener(t, e => console.log('ON PAUSE', t, e.isTrusted, e.button, e.buttons, 'downAt', JSON.stringify(PE.walObj?.downAt)), true); document.addEventListener(t, e => console.log('doc', t, e.isTrusted, e.target.tagName, e.target.className, e.target.dataset.action), true); } document.addEventListener('mousedown', e => 0, true); document.addEventListener('mouseup', e => console.log('frame mouseup', e.target.dataset.action), true); document.addEventListener('click', e => console.log('frame click', e.target.dataset.action), true)`);
  if (process.env.PREPAUSE) { await main.ev("window.skinampMenu('play-pause')"); await sleep(500); }
  const x = Number(xs) + off[0], y = Number(ys) + off[1];
  const t0 = await main.ev('Math.round(performance.now())');
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
    await main.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  await sleep(1200);
  if (process.env.JSCLICK) console.log('jsclick', await frame.ev(`(() => { const el = [...document.querySelectorAll('[data-action]')].find(n => n.dataset.action === process_ACTION); const r = el.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, button: 0, clientX: r.left + r.width/2, clientY: r.top + r.height/2 }; el.dispatchEvent(new MouseEvent('mousedown', o)); el.dispatchEvent(new MouseEvent('mouseup', o)); return el.outerHTML.slice(0, 200); })()`.replace('process_ACTION', JSON.stringify(process.env.JSCLICK))));
  await sleep(800);
  console.log('states2', JSON.stringify(await main.ev('window.__log')));
  console.log('t0', t0, 'states', JSON.stringify(await main.ev('window.__log')));
  console.log('main console', main.cons.slice(-15));
  console.log('frame console', frame?.cons.slice(-15));
} finally {
  if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
  else app.kill();
  console.log(logs.join('').split('\n').filter((l) => /action|menu|pause|play/i.test(l)).slice(-15).join('\n'));
}
