// node trace.mjs <skin> <track> — wraps methods of objects with data-action and logs calls while toggling play/pause.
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
const [skin, track] = process.argv.slice(2);
const port = 9900 + Math.floor(Math.random() * 90);
const env = { ...process.env, SKINAMP_LOG: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'probe-'))}`, `--skin=${skin}`, '--autoplay', track], { cwd: repo, env, stdio: 'ignore' });
async function conn(t) {
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
  let id = 0;
  const pend = new Map();
  const cons = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id) pend.get(msg.id)?.(msg);
    else if (msg.method === 'Runtime.consoleAPICalled') cons.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; pend.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (e) => { const r = await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); return r.result?.result?.value ?? r.result?.exceptionDetails?.exception?.description; };
  await send('Runtime.enable');
  return { send, ev, cons };
}
const STATE = `[...document.querySelectorAll('[data-action]')].filter(n => /play|pause/i.test(n.dataset.action)).map(n => { const o = n.walObj; return o.a.id + ':' + n.dataset.action + ' vis=' + (n.style.display !== 'none' && o.visible !== false) + ' alpha=' + o.alpha + ' op=' + getComputedStyle(n).opacity; })`;
try {
  await sleep(5000);
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  console.log(list.map(t => t.type + ' ' + t.url.slice(0, 70)).join(' || '));
  const main = await conn(list.find((t) => t.type === 'page' && /index\.html/.test(t.url) && !/^skin:/.test(t.url)));
  const frame = await conn(list.find((t) => t.type === 'iframe' && /^skin:/.test(t.url))); await sleep(10);
  console.log('at load', await frame.ev(STATE));
  console.log(await frame.ev(`(() => { const out = []; for (const n of document.querySelectorAll('[data-action]')) { if (!/play|pause/i.test(n.dataset.action)) continue; const o = n.walObj; let p = o; const names = new Set(); while (p && p !== Object.prototype) { for (const k of Object.getOwnPropertyNames(p)) if (/^m_(setalpha|settargeta|gototarget|show|hide|setvisible|settargetspeed|canceltarget)$/.test(k)) names.add(k); p = Object.getPrototypeOf(p); } for (const k of names) { const f = o[k]; o[k] = function (...a) { console.log(o.a.id, k, JSON.stringify(a)); return f.apply(this, a); }; } out.push(o.a.id + ':' + [...names]); } return out; })()`));
  await frame.ev('window.__makiTrace = 1');
  for (const step of ['play-pause', 'play-pause']) {
    await main.ev(`window.skinampMenu('${step}')`);
    await sleep(400); console.log('--- step done');
    console.log('after', step, await main.ev('window.skinampPlayer.state'), await frame.ev(STATE));
  }
  console.log(frame.cons.filter((l) => !/^warning/.test(l)).join('\n'));
} finally {
  if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
  else app.kill();
}
