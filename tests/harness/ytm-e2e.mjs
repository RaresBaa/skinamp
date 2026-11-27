// End-to-end check of YouTube Music playback in the real app (needs the network).
// Starts Electron with remote debugging, opens the YouTube Music window, asks it to play a
// song's radio, then watches the player: state, position, duration, cover art, visualizer
// frames, pause / seek / next, and the hidden page's volume and EQ.
//   npm run build && node tests/harness/ytm-e2e.mjs [videoId]
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const videoId = process.argv[2] ?? 'khnokW3Mw24';
const port = 9333;
const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, '--ytmusic'], {
  env: { ...process.env, SKINAMP_LOG: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const appLog = [];
app.stdout.on('data', (d) => appLog.push(String(d)));
app.stderr.on('data', (d) => appLog.push(String(d)));
app.on('exit', (code) => console.log('app exited', code));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};

async function targets() {
  for (let i = 0; i < 60; i++) {
    try {
      return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    } catch {
      await sleep(500);
    }
  }
  throw new Error('no debugger');
}

async function connect(match) {
  for (let i = 0; i < 60; i++) {
    const t = (await targets()).find((x) => x.type === 'page' && match(x));
    if (t) {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      await new Promise((r, j) => {
        ws.onopen = r;
        ws.onerror = j;
      });
      let id = 0;
      const pending = new Map();
      ws.onclose = () => {
        for (const done of pending.values()) done({ result: { exceptionDetails: { exception: { description: 'connection closed' } } } });
        pending.clear();
      };
      ws.onmessage = (m) => {
        const msg = JSON.parse(m.data);
        if (msg.id && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      };
      const evaluate = (expr) =>
        new Promise((res) => {
          const n = ++id;
          pending.set(n, (msg) => res(msg.result?.result?.value ?? (msg.result?.exceptionDetails ? { error: msg.result.exceptionDetails.exception?.description } : undefined)));
          ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
        });
      return { evaluate, close: () => ws.close() };
    }
    await sleep(500);
  }
  throw new Error('target not found');
}

const STATE = `(() => { const p = window.skinampPlayer; const t = p.current; return { state: p.state, pos: p.position, dur: p.duration, index: p.index, n: p.playlist.length, title: t?.title, artist: t?.artist, url: t?.url, cover: (t?.cover || '').slice(0, 30), err: p.lastError, remote: p.isRemote }; })()`;

try {
  const ytwin = await connect((t) => t.url.includes('/ytmusic/index.html'));
  const main = await connect((t) => t.url.includes('/renderer/index.html'));
  await sleep(1500);
  // Press YouTube's own "Skip ad" whenever it offers it (as a user would), so ads don't stall the test.
  let skips = 0;
  await ytwin.evaluate(`window.__ads = []; window.ytm.onAd((ad, skip) => { window.__ads.push([ad, skip]); if (skip) window.ytm.skipAd(); }); true`);

  const added = await ytwin.evaluate(`window.ytm.enqueue({ mode: 'play', radio: ${JSON.stringify(videoId)} })`);
  check('radio enqueued', typeof added === 'number' && added > 10, `${JSON.stringify(added)} tracks`);

  let s;
  // Signed out, YouTube plays ads first (they play as on the site): allow for them.
  for (let i = 0; i < 480; i++) {
    await sleep(500);
    s = await main.evaluate(STATE);
    if (s?.state === 'playing' && s.pos > 1.5) break;
  }
  check('plays', s?.state === 'playing' && s.pos > 1.5 && s.remote, JSON.stringify(s));
  check('first track is the song', s?.url === `ytm:${videoId}`, s?.title);
  check('duration known', s?.dur > 30, String(s?.dur));
  check('cover art fetched', /^data:image\//.test(s?.cover ?? ''), s?.cover);

  const freq = await main.evaluate(`(() => { const a = new Uint8Array(1024); window.skinampPlayer.frequencies(a); return a.reduce((x, y) => x + y, 0); })()`);
  check('visualizer frames arrive', freq > 1000, `sum ${freq}`);

  await main.evaluate(`window.skinampPlayer.pause()`);
  await sleep(1200);
  const p1 = await main.evaluate(STATE);
  await sleep(1500);
  const p2 = await main.evaluate(STATE);
  check('pause', p1.state === 'paused' && Math.abs(p2.pos - p1.pos) < 0.3, `${p1.state} ${p1.pos.toFixed(2)} → ${p2.pos.toFixed(2)}`);

  await main.evaluate(`window.skinampPlayer.seek(60)`);
  await main.evaluate(`window.skinampPlayer.play()`);
  await sleep(2500);
  const p3 = await main.evaluate(STATE);
  check('seek + resume', p3.state === 'playing' && p3.pos > 60 && p3.pos < 66, `${p3.state} ${p3.pos.toFixed(2)}`);

  await main.evaluate(`window.skinampPlayer.setVolume(0.3)`);
  await main.evaluate(`window.skinampPlayer.setEqGain(0, 9)`);
  await sleep(800);
  const page = await connect((t) => t.url.startsWith('https://music.youtube.com/'));
  const vol = await page.evaluate(`document.getElementById('movie_player')?.getVolume?.()`);
  check('volume reaches the page', vol === 30, String(vol));
  page.close();

  await main.evaluate(`window.skinampPlayer.next()`);
  let n;
  for (let i = 0; i < 480; i++) {
    await sleep(500);
    n = await main.evaluate(STATE);
    if (n.state === 'playing' && n.index === 1 && n.pos > 1) break;
  }
  check('next track plays', n.index === 1 && n.state === 'playing' && n.url !== s.url, `${n.title} — ${n.artist} ${n.pos?.toFixed(1)}`);

  // Near the end of the track: does the player move on by itself?
  await main.evaluate(`window.skinampPlayer.seek(window.skinampPlayer.duration - 3)`);
  let e;
  for (let i = 0; i < 480; i++) {
    await sleep(500);
    e = await main.evaluate(STATE);
    if (e.index === 2 && e.state === 'playing' && e.pos > 0.5) break;
  }
  check('advances at the end', e.index === 2 && e.state === 'playing', `${e.index} ${e.state} ${e.title}`);

  const ads = await ytwin.evaluate(`JSON.stringify(window.__ads)`);
  console.log(`ad events: ${ads}`);
  ytwin.close();
  main.close();
} catch (err) {
  console.error(err);
  failed++;
} finally {
  app.kill();
  if (failed) console.log(appLog.join('').split('\n').filter((l) => /ytm|error|renderer/i.test(l)).slice(-40).join('\n'));
  process.exit(failed ? 1 : 0);
}
