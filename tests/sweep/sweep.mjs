// Skin sweep: loads every skin in test-skins/ in the real app, one app launch per skin, and
// records what came out — a screenshot of every window, one contact sheet per skin with all its
// windows at their screen positions, errors from every page and frame, and a few numbers that
// flag likely breakage (blank windows, nothing moving while a track plays, MilkDrop not drawing).
//
// Resumable: results go to <out>/state.json after every skin, and skins already in it are
// skipped, so a sweep can stop (Ctrl+C) and go on later. Opens windows on the desktop but never
// uses the mouse or keyboard.
//
//   npm run build && node tests/sweep/sweep.mjs [options]
//     --out <dir>        results folder (default sweep-out)
//     --kinds wsz,wal    only these test-skins/ folders (default: all)
//     --only <regex>     only skins whose file name matches
//     --limit <n>        stop after n skins this run
//     --redo             run matched skins again even if done (default: only new ones)
//     --redo-failed      run again the skins whose run itself failed (timeouts, crashes)
//     --no-milkdrop      skip the MilkDrop toggle step
//     --no-controls      skip pressing the skin's pause / play controls
//     --by-kind          finish each folder before the next, in --kinds order (riskiest first:
//                        --kinds wal,wmp,vlc,kjofol,wsz --by-kind)
// Per skin: <out>/<kind>__<file>/ holds a-sheet.png (all windows, at load), b-*.png (1.5 s later),
// md-sheet.png (MilkDrop toggled on) and result.json.
// Without --by-kind, skins are taken round-robin across the folders, so --limit 10 samples every kind.
// Afterwards: node tests/sweep/report.mjs [--out dir] prints the summary and flags.
import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- options ----
const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? def : argv[i + 1];
};
const flag = (name) => argv.includes(`--${name}`);
const OUT = resolve(opt('out', 'sweep-out'));
const KINDS = opt('kinds', 'wsz,wal,wmp,vlc,kjofol').split(',');
const ONLY = opt('only') ? new RegExp(opt('only'), 'i') : null;
const LIMIT = Number(opt('limit', 'Infinity'));
const REDO = flag('redo');
const REDO_FAILED = flag('redo-failed');
const MILKDROP = !flag('no-milkdrop');
const CONTROLS = !flag('no-controls');
const ROOT = resolve('test-skins');
const SKIN_FILE = /\.(wmz|wsz|wal|vlt|kjofol|zip|skin|tar\.gz|tar\.bz2|tgz)$/i;

if (!existsSync('dist/main/main.js')) throw new Error('build first: npm run build');
mkdirSync(OUT, { recursive: true });
const STATE = join(OUT, 'state.json');
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { skins: {} };
const saveState = () => {
  writeFileSync(`${STATE}.tmp`, JSON.stringify(state, null, 1));
  renameSync(`${STATE}.tmp`, STATE);
};
let commit = '';
try {
  commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() + (execSync('git status --porcelain src', { encoding: 'utf8' }).trim() ? '+dirty' : '');
} catch {}

// ---- which skins ----
const lists = KINDS.map((k) =>
  existsSync(join(ROOT, k))
    ? readdirSync(join(ROOT, k))
        .filter((f) => SKIN_FILE.test(f) && (!ONLY || ONLY.test(f)))
        .sort((a, b) => a.localeCompare(b))
        .map((f) => `${k}/${f}`)
    : [],
);
const all = [];
if (flag('by-kind')) for (const l of lists) all.push(...l);
else for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) all.push(l[i]);
const todo = all.filter((id) => {
  const r = state.skins[id];
  return REDO || !r || (REDO_FAILED && r.runError);
});
const queue = todo.slice(0, LIMIT);
console.log(`${all.length} skins match, ${all.length - todo.length} already done, running ${queue.length}${commit ? ` (build ${commit})` : ''}`);

// ---- a test track: 60 s of a beat, so displays and visualizers have something to show ----
function beatWav(path) {
  const rate = 44100;
  const n = rate * 60;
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
const work = mkdtempSync(join(tmpdir(), 'skinamp-sweep-'));
const TRACK = join(work, 'Sweep Beat.wav');
beatWav(TRACK);

// ---- one app session over CDP ----
async function session(skinPath) {
  const port = 9400 + Math.floor(Math.random() * 500);
  const profile = join(work, `profile-${Date.now()}`);
  const env = { ...process.env, SKINAMP_LOG: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  // SWEEP_ELECTRON_ARGS: extra switches, e.g. software WebGL for a display without a GPU (see FINDINGS.md).
  const extra = (process.env.SWEEP_ELECTRON_ARGS ?? '').split(' ').filter(Boolean);
  const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), ...extra, `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--skin=${skinPath}`, '--autoplay', TRACK], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const stdout = [];
  const onOut = (d) => stdout.push(...String(d).split(/\r?\n/).filter(Boolean));
  app.stdout.on('data', onOut);
  app.stderr.on('data', onOut);
  let exited = false;
  app.on('exit', () => (exited = true));

  const conns = new Map();
  const targets = async () => {
    try {
      return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    } catch {
      return [];
    }
  };
  async function connect(t) {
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
      } else if (msg.method === 'Runtime.exceptionThrown') errors.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
      else if (msg.method === 'Runtime.consoleAPICalled' && /error|warn/.test(msg.params.type)) errors.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
      else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push(`log: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`.trim());
    };
    ws.onclose = () => {
      for (const p of pending.values()) p({ error: { message: 'closed' } });
      pending.clear();
    };
    const send = (method, params = {}, ms = 10000) =>
      new Promise((res) => {
        const n = ++id;
        const timer = setTimeout(() => (pending.delete(n), res({ error: { message: `timeout: ${method}` } })), ms);
        pending.set(n, (m) => (clearTimeout(timer), res(m)));
        try {
          ws.send(JSON.stringify({ id: n, method, params }));
        } catch {
          res({ error: { message: 'closed' } });
        }
      });
    const evaluate = async (expression) => {
      const msg = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (msg.error) return { __error: msg.error.message };
      if (msg.result?.exceptionDetails) return { __error: msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails.text };
      return msg.result?.result?.value;
    };
    await send('Runtime.enable');
    await send('Log.enable');
    const c = { target: t, send, evaluate, errors, close: () => ws.close() };
    conns.set(t.id, c);
    return c;
  }
  async function waitFor(fn, ms, step = 200) {
    for (let t = 0; t < ms; t += step) {
      const v = await fn();
      if (v) return v;
      if (exited) return null;
      await sleep(step);
    }
    return null;
  }
  /** Connect to every page and frame there is now (so later errors are caught). */
  async function attachAll() {
    for (const t of await targets()) if ((t.type === 'page' || t.type === 'iframe') && !conns.has(t.id)) await connect(t).catch(() => {});
  }
  function kill() {
    for (const c of conns.values()) c.close();
    try {
      if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
      else app.kill();
    } catch {
      app.kill();
    }
  }
  return { targets, connect, waitFor, attachAll, conns, stdout, kill, get exited() { return exited; } };
}

// ---- per-window capture and analysis ----
/** Screenshots every visible page (window) and measures it in the main page. */
async function captureWindows(s, main, dir, tag) {
  const wins = [];
  for (const t of await s.targets()) {
    if (t.type !== 'page' || /^devtools:/.test(t.url)) continue;
    const c = await s.connect(t).catch(() => null);
    if (!c) continue;
    const info = await c.evaluate(`({ vis: document.visibilityState, x: screenX, y: screenY, w: innerWidth, h: innerHeight, title: document.title })`);
    if (!info || info.__error) continue;
    const w = { title: info.title || t.title, url: t.url, visible: info.vis === 'visible', bounds: [info.x, info.y, info.w, info.h] };
    wins.push(w);
    if (!w.visible || info.w < 2 || info.h < 2) continue;
    const r = await c.send('Page.captureScreenshot', { format: 'png' }, 8000);
    if (!r.result) {
      w.shotError = r.error?.message ?? 'no data';
      continue;
    }
    w.png = `${tag}-${wins.length}.png`;
    w.data = r.result.data;
    writeFileSync(join(dir, w.png), Buffer.from(r.result.data, 'base64'));
  }
  // Pixel numbers for each window, and a sheet with all windows at their screen positions.
  const shots = wins.filter((w) => w.data).map((w) => ({ data: w.data, bounds: w.bounds }));
  const res = await main.evaluate(`(async () => {
    const shots = ${JSON.stringify(shots)};
    const out = [];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const imgs = [];
    for (const s of shots) {
      const img = new Image(); img.src = 'data:image/png;base64,' + s.data; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let opaque = 0, lit = 0, sum = 0; const colors = new Set();
      for (let i = 0; i < d.length; i += 16) {
        sum = (sum + (d[i] + d[i + 1] * 3 + d[i + 2] * 7 + d[i + 3] * 11) * (i % 9973 + 1)) % 1000000007;
        if (d[i + 3] > 16) { opaque++; if (d[i] + d[i + 1] + d[i + 2] > 40) lit++; if (colors.size < 300) colors.add((d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | d[i + 2] >> 4); }
      }
      const n = d.length / 16;
      out.push({ opaque: +(opaque / n).toFixed(3), lit: +(lit / n).toFixed(3), colors: colors.size, sum });
      const [bx, by, bw, bh] = s.bounds;
      imgs.push({ img, bx, by, bw, bh });
      x0 = Math.min(x0, bx); y0 = Math.min(y0, by); x1 = Math.max(x1, bx + bw); y1 = Math.max(y1, by + bh);
    }
    let sheet = null;
    if (imgs.length) {
      const pad = 8, W = Math.min(2400, x1 - x0 + pad * 2), H = Math.min(1600, y1 - y0 + pad * 2);
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d');
      for (let y = 0; y < H; y += 8) for (let x = 0; x < W; x += 8) { g.fillStyle = ((x + y) / 8) % 2 ? '#d8d8d8' : '#f4f4f4'; g.fillRect(x, y, 8, 8); }
      for (const m of imgs) { g.drawImage(m.img, m.bx - x0 + pad, m.by - y0 + pad, m.bw, m.bh); g.strokeStyle = 'rgba(255,0,255,.5)'; g.strokeRect(m.bx - x0 + pad - .5, m.by - y0 + pad - .5, m.bw + 1, m.bh + 1); }
      sheet = c.toDataURL('image/png').slice(22);
    }
    return { out, sheet };
  })()`);
  if (res && !res.__error) {
    let k = 0;
    for (const w of wins) if (w.data) Object.assign(w, res.out[k++]);
    if (res.sheet) writeFileSync(join(dir, `${tag}-sheet.png`), Buffer.from(res.sheet, 'base64'));
  } else if (res?.__error) wins.push({ analysisError: res.__error });
  for (const w of wins) delete w.data;
  return wins;
}

// ---- do the controls work? ----
/**
 * Finds the skin's play / pause / stop controls (each engine says where they are: see
 * debugControls in the WMP runtime and __skinampDebug in the skin SDK), presses pause (or stop)
 * with a real mouse event in its window and checks the player paused, then presses play.
 * Also asks the window whether a press there would reach it or fall through to the desktop.
 */
async function testControls(s, main) {
  const state = () => main.evaluate('window.skinampPlayer?.state');
  const pages = [];
  for (const t of await s.targets()) {
    if (t.type !== 'page' || /^devtools:/.test(t.url)) continue;
    const c = await s.connect(t).catch(() => null);
    const info = c && (await c.evaluate('({ name: window.name, title: document.title, vis: document.visibilityState })'));
    if (info && !info.__error) pages.push({ c, ...info });
  }
  const found = [];
  // Listed again before each press: a skin may show play only once paused (holiday_skin).
  const discover = async () => {
    found.length = 0;
    // WMP: the runtime in the player page lists them by view window (null = main).
    const wmp = await main.evaluate('window.skinampSkin?.debugControls?.() ?? null');
    if (Array.isArray(wmp)) {
      for (const k of wmp) {
        const pg = k.target == null ? pages.find((p) => p.c === main) : pages.find((p) => p.name === k.target);
        if (pg) found.push({ action: k.action, page: pg, x: k.x, y: k.y, solid: () => main.evaluate(`window.skinampHitTest(${JSON.stringify(k.target)}, ${k.x}, ${k.y})`) });
      }
    }
    // Native skins: the SDK in the skin's frame lists them by window title ('' = main window).
    const frameT = (await s.targets()).find((t) => t.type === 'iframe' && /^skin:\/\//.test(t.url));
    if (frameT) {
      const frame = await s.connect(frameT);
      const list = await frame.evaluate('window.__skinampDebug?.controls() ?? null');
      const off = await main.evaluate(`(() => { const f = document.querySelector('iframe'); if (!f) return [0, 0]; const r = f.getBoundingClientRect(); return [r.left, r.top]; })()`);
      if (Array.isArray(list)) {
        for (const k of list) {
          if (k.window === '') found.push({ action: k.action, page: pages.find((p) => p.c === main), x: k.x + off[0], y: k.y + off[1], solid: () => frame.evaluate(`window.__skinampDebug.solidAt(${k.x}, ${k.y})`) });
          else {
            const pg = pages.find((p) => p.title === k.window && p.c !== main);
            if (pg) found.push({ action: k.action, page: pg, x: k.x, y: k.y, solid: async () => true });
          }
        }
      }
    }
  };
  await discover();

  const tests = [];
  const press = async (k) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
      await k.page.c.send('Input.dispatchMouseEvent', { type, x: k.x, y: k.y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
  };
  const tryOne = async (action, want) => {
    const k = found.find((f) => f.action === action && f.page?.vis === 'visible');
    if (!k) return false;
    const before = await state();
    const solid = await k.solid().catch(() => null);
    await press(k);
    await sleep(700);
    const after = await state();
    tests.push({ action, window: k.page.title, at: [Math.round(k.x), Math.round(k.y)], before, after, worked: want.includes(after), solid: solid === null || typeof solid === 'object' ? null : solid });
    return true;
  };
  if ((await state()) !== 'playing') await main.evaluate(`window.skinampMenu?.('play-pause')`);
  await sleep(300);
  if (!(await tryOne('pause', ['paused']))) await tryOne('stop', ['stopped', 'idle', 'ended']);
  const firstFound = [...found];
  await discover();
  if (!(await tryOne('play', ['playing', 'buffering']))) await main.evaluate(`window.skinampMenu?.('play-pause')`);
  return { found: [...new Set([...firstFound, ...found].map((f) => `${f.action}@${f.page?.title ?? '?'}`))], tests };
}

const PROBE = `(() => {
  const p = window.skinampPlayer, s = window.skinampSkin;
  const toast = document.getElementById('toast');
  return {
    hasSkin: !!s,
    skinType: s ? (s.constructor?.name ?? typeof s) : null,
    toast: toast && !toast.hidden && getComputedStyle(toast).opacity !== '0' ? toast.textContent : toast?.textContent ?? '',
    playing: !!p?.isPlaying,
    time: p ? +(p.position ?? 0).toFixed(2) : null,
    mainSize: [innerWidth, innerHeight],
  };
})()`;

// ---- one skin ----
async function runSkin(id) {
  const file = join(ROOT, id);
  const dir = join(OUT, id.replace(/[\\/]/g, '__').replace(/[^\w.-]+/g, '_'));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const rec = { id, kind: id.split('/')[0], file: basename(id), dir: basename(dir), commit, at: new Date().toISOString(), flags: [] };
  const s = await session(file);
  const t0 = Date.now();
  try {
    const mainT = await s.waitFor(async () => (await s.targets()).find((t) => t.type === 'page' && /renderer\/index\.html/.test(t.url)), 20000);
    if (!mainT) throw new Error(s.exited ? 'app exited before its window opened' : 'no player window within 20 s');
    const main = await s.connect(mainT);
    // Loaded: the skin is in, or the load failed with a toast.
    const loaded = await s.waitFor(async () => {
      const p = await main.evaluate(PROBE);
      return p && !p.__error && (p.hasSkin || /could not load/i.test(p.toast)) ? p : null;
    }, 30000);
    rec.loadMs = Date.now() - t0;
    if (!loaded) throw new Error('skin did not load within 30 s');
    await sleep(3000); // let skin windows open and the track start
    await s.attachAll();
    rec.probe = await main.evaluate(PROBE);
    rec.windows = await captureWindows(s, main, dir, 'a');
    // Does anything move while a track plays (time display, visualizer)?
    await sleep(1500);
    const again = await captureWindows(s, main, dir, 'b');
    rec.probe2 = await main.evaluate(PROBE);
    const sums = (ws) => ws.filter((w) => w.sum != null).map((w) => `${w.title}|${w.sum}`).sort().join(',');
    rec.animates = sums(rec.windows) !== sums(again);
    // MilkDrop: toggle it on, see a window or region draw, toggle it off.
    if (MILKDROP && rec.probe?.hasSkin) {
      const before = new Set((await s.targets()).filter((t) => t.type === 'page').map((t) => t.id));
      // The right-click menu's MilkDrop item (the skin's own window, or the player's).
      const r = await main.evaluate(`(async () => { if (!window.skinampMenu) return 'no menu hook'; await window.skinampMenu('toggle-milkdrop'); return window.skinampSkin?.toggleMilkdrop ? 'skin' : 'player'; })()`);
      await sleep(2500);
      // A new window may still be on its way to the screen: give it a few seconds to show.
      await s.waitFor(async () => {
        const fresh = (await s.targets()).filter((t) => t.type === 'page' && !before.has(t.id));
        if (!fresh.length) return true;
        for (const t of fresh) {
          const c = await s.connect(t).catch(() => null);
          if ((await c?.evaluate('document.visibilityState')) !== 'visible') return false;
        }
        return true;
      }, 4000);
      await sleep(500);
      await s.attachAll();
      const md = await captureWindows(s, main, dir, 'md');
      const newWindows = (await s.targets()).filter((t) => t.type === 'page' && !before.has(t.id)).map((t) => t.title);
      // Brightness of the windows that changed when MilkDrop came on (a new window, or a region in one).
      const was = new Map(rec.windows.map((w) => [w.title, w.sum]));
      const changed = md.filter((w) => w.visible && w.sum != null && was.get(w.title) !== w.sum);
      rec.milkdrop = { toggle: r, newWindows, changed: changed.map((w) => w.title), lit: Math.max(0, ...changed.map((w) => w.lit ?? 0)), windows: md };
      await main.evaluate(`window.skinampMenu?.('toggle-milkdrop')`);
      await sleep(800);
    }
    if (!rec.probe2?.playing) rec.flags.push('not-playing');
    if (CONTROLS && rec.probe?.hasSkin) rec.controls = await testControls(s, main);
  } catch (e) {
    rec.runError = String(e?.message ?? e);
  } finally {
    rec.ms = Date.now() - t0;
    rec.errors = [];
    for (const c of s.conns.values()) for (const e of c.errors) rec.errors.push(`[${c.target.type} ${c.target.title || c.target.url.slice(0, 60)}] ${e}`.slice(0, 600));
    rec.log = s.stdout.filter((l) => /error|warn|exception|could not|unsupported|missing|not supported|failed|not in the skin/i.test(l) && !/Electron Security Warning|This warning will not show up/.test(l)).slice(0, 80).map((l) => l.slice(0, 400));
    s.kill();
  }
  // Flags: likely problems worth a look.
  const vis = (rec.windows ?? []).filter((w) => w.visible);
  if (rec.runError) rec.flags.push('run-error');
  if (rec.probe && !rec.probe.hasSkin) rec.flags.push('load-failed');
  if (rec.probe?.skinType && rec.probe.toast && /could not|compatibility note/i.test(rec.probe.toast)) rec.flags.push('toast');
  if (rec.probe?.hasSkin && !vis.length) rec.flags.push('no-visible-window');
  // (A tiny empty window next to a drawn one is a WMP controller view, e.g. Skins Factory's
  // controlView that only opens mainView: WMP shows nothing there either.)
  const drawn = vis.some((w) => w.opaque > 0.02);
  if (vis.some((w) => w.opaque != null && w.opaque < 0.02 && !(drawn && w.bounds[2] <= 64 && w.bounds[3] <= 64))) rec.flags.push('blank-window');
  if (vis.some((w) => w.colors != null && w.colors <= 2 && w.opaque > 0.02)) rec.flags.push('flat-window');
  if (vis.some((w) => w.bounds[2] > 1500 || w.bounds[3] > 1000)) rec.flags.push('huge-window');
  if (rec.probe?.hasSkin && rec.animates === false) rec.flags.push('static');
  if (rec.milkdrop && !rec.milkdrop.newWindows.length && rec.milkdrop.changed.length < 2) rec.flags.push('milkdrop-nothing');
  if (rec.controls) {
    const c = rec.controls;
    if (!c.found.length) rec.flags.push('no-controls-found');
    if (c.tests.some((t) => !t.worked)) rec.flags.push('control-dead');
    if (c.tests.some((t) => t.solid === false)) rec.flags.push('control-click-through');
  }
  if (rec.errors.some((e) => /exception/.test(e))) rec.flags.push('exceptions');
  else if (rec.errors.length) rec.flags.push('console-errors');
  writeFileSync(join(dir, 'result.json'), JSON.stringify(rec, null, 1));
  return rec;
}

// ---- run ----
let stop = false;
process.on('SIGINT', () => {
  if (stop) process.exit(130);
  stop = true;
  console.log('\nstopping after this skin (Ctrl+C again to quit now)');
});
let n = 0;
for (const id of queue) {
  if (stop) break;
  n++;
  process.stdout.write(`[${n}/${queue.length}] ${id} … `);
  const rec = await runSkin(id);
  state.skins[id] = rec;
  saveState();
  console.log(`${(rec.ms / 1000).toFixed(1)}s ${rec.flags.length ? rec.flags.join(' ') : 'ok'}${rec.runError ? `  (${rec.runError})` : ''}`);
}
try {
  rmSync(work, { recursive: true, force: true });
} catch {}
const done = all.filter((id) => state.skins[id]).length;
console.log(`\n${n} run, ${done}/${all.length} done in total. Report: node tests/sweep/report.mjs${opt('out') ? ` --out ${opt('out')}` : ''}`);
