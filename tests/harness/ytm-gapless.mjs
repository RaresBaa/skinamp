// Gapless YouTube Music: plays two songs in the built app and measures the pause between them,
// with the standby page on (default) and off. Needs the network; ads make runs slow and can
// land between the songs (they then play, which shows up as a long gap: run it again).
//   npm run build && node tests/harness/ytm-gapless.mjs [videoId1] [videoId2]
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const [a = 'khnokW3Mw24', b = 'dQw4w9WgXcQ'] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};

async function connect(port, match) {
  for (let i = 0; i < 120; i++) {
    let list = [];
    try {
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    } catch {}
    const t = list.find((x) => x.type === 'page' && match(x));
    if (t) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
      let id = 0;
      const pending = new Map();
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
      };
      const evaluate = (expression) =>
        new Promise((res) => {
          const n = ++id;
          pending.set(n, (msg) => res(msg.result?.result?.value ?? (msg.result?.exceptionDetails ? { error: msg.result.exceptionDetails.exception?.description } : undefined)));
          ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
        });
      return { evaluate, close: () => ws.close() };
    }
    await sleep(500);
  }
  throw new Error('target not found');
}

const pages = async (port) => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).filter((t) => t.type === 'page' && t.url.startsWith('https://music.youtube.com/'));

async function run(gapless, port) {
  const profile = mkdtempSync(join(tmpdir(), 'skinamp-gapless-'));
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ ytGapless: gapless }));
  const env = { ...process.env, SKINAMP_LOG: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], { env, stdio: 'ignore' });
  try {
    const main = await connect(port, (t) => t.url.includes('/renderer/index.html'));
    await sleep(2000);
    await main.evaluate(`(() => {
      const p = window.skinampPlayer;
      window.__log = [];
      const log = (ev) => () => window.__log.push({ ev, t: performance.now(), state: p.state, index: p.index, pos: p.position });
      p.on('state', log('state'));
      p.on('track', log('track'));
      const tr = (id) => ({ url: 'ytm:' + id, title: id, artist: '', album: '', duration: 0, fileName: id });
      p.add([tr(${JSON.stringify(a)}), tr(${JSON.stringify(b)})], false);
      p.load(0, true);
    })()`);
    // Wait for the first song itself (ads first, sometimes).
    let s;
    for (let i = 0; i < 480; i++) {
      s = await main.evaluate(`(() => { const p = window.skinampPlayer; return { state: p.state, index: p.index, pos: p.position, dur: p.duration, err: p.lastError }; })()`);
      if (s.state === 'playing' && s.index === 0 && s.dur > 30 && s.pos > 1) break;
      await sleep(500);
    }
    check(`[gapless ${gapless ? 'on' : 'off'}] first song plays`, s.state === 'playing' && s.index === 0, JSON.stringify(s));
    // Near its end: the second song gets preloaded (position ≥ 10 s), then wait for it to be ready.
    await main.evaluate(`window.skinampPlayer.seek(window.skinampPlayer.duration - 14)`);
    await sleep(9000);
    const n = (await pages(port)).length;
    check(`[gapless ${gapless ? 'on' : 'off'}] hidden pages`, n === (gapless ? 2 : 1), `${n}`);
    // The switch: from the first song leaving 'playing' to the second one playing.
    let log = [];
    for (let i = 0; i < 360; i++) {
      log = await main.evaluate('window.__log');
      if (log.some((e) => e.ev === 'state' && e.index === 1 && e.state === 'playing')) break;
      await sleep(250);
    }
    // From the switch (the second song becomes current) to it really playing.
    const left = log.find((e) => e.ev === 'track' && e.index === 1);
    const started = log.find((e) => e.ev === 'state' && e.index === 1 && e.state === 'playing');
    const gap = left && started ? Math.round(started.t - left.t) : NaN;
    check(`[gapless ${gapless ? 'on' : 'off'}] second song plays`, !!started, `gap ${gap} ms`);
    // It really plays: its position moves on.
    await sleep(3000);
    const after = await main.evaluate(`(() => { const p = window.skinampPlayer; return { state: p.state, index: p.index, pos: p.position }; })()`);
    check(`[gapless ${gapless ? 'on' : 'off'}] second song moves on`, after.index === 1 && after.state === 'playing' && after.pos > 1.5, JSON.stringify(after));
    main.close();
    return gap;
  } finally {
    try {
      if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
      else app.kill();
    } catch {
      app.kill();
    }
    await sleep(1500);
  }
}

const on = await run(true, 9361);
const off = await run(false, 9362);
console.log(`gap with the standby page: ${on} ms; without: ${off} ms`);
check('gapless is quicker', on < off, `${on} < ${off}`);
process.exit(failed ? 1 : 0);
