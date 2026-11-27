// Gapless local files: plays two sine-tone WAVs (no silence at their edges) in the built app and
// measures the silence the player's own output (the analyser, after the EQ) has between them.
//   npm run build && node tests/harness/local-gapless.mjs
import { spawn, execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
};

/** A 16-bit stereo WAV of a sine at `freq` Hz. */
function wav(path, seconds, freq) {
  const rate = 44100;
  const n = Math.round(seconds * rate);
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
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 16000);
    b.writeInt16LE(v, 44 + i * 4);
    b.writeInt16LE(v, 46 + i * 4);
  }
  writeFileSync(path, b);
}

async function connect(port) {
  for (let i = 0; i < 120; i++) {
    let list = [];
    try {
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    } catch {}
    const t = list.find((x) => x.type === 'page' && x.url.includes('/renderer/index.html'));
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
  throw new Error('player window not found');
}

const dir = mkdtempSync(join(tmpdir(), 'skinamp-local-gapless-'));
const a = join(dir, 'a.wav');
const b = join(dir, 'b.wav');
wav(a, 14, 440);
wav(b, 8, 660);
const port = 9371;
const env = { ...process.env, SKINAMP_LOG: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${join(dir, 'profile')}`, a, b], { env, stdio: 'ignore' });
try {
  const main = await connect(port);
  for (let i = 0; i < 40; i++) {
    if ((await main.evaluate('window.skinampPlayer?.playlist.length')) === 2) break;
    await sleep(250);
  }
  // Watch the output sample by sample (a tap after the analyser): the longest run of silence.
  await main.evaluate(`(() => {
    const p = window.skinampPlayer;
    window.__gap = { longest: 0, run: 0, on: false };
    const arm = () => {
      if (!p.audioCtx || !p.analyser) return setTimeout(arm, 50);
      const tap = p.audioCtx.createScriptProcessor(1024, 2, 2);
      p.analyser.connect(tap);
      tap.connect(p.audioCtx.destination);
      tap.onaudioprocess = (e) => {
        const g = window.__gap;
        if (!g.on) return;
        const d = e.inputBuffer.getChannelData(0);
        for (let i = 0; i < d.length; i++) {
          if (Math.abs(d[i]) < 0.003) g.run++;
          else { if (g.run > g.longest) g.longest = g.run; g.run = 0; }
        }
      };
    };
    arm();
  })()`);
  const pass = async (gapless) => {
    await main.evaluate(`(() => {
      const p = window.skinampPlayer;
      ${gapless ? '' : "p.preloadStandby = () => {};"}
      p.load(0, true);
    })()`);
    await sleep(2500);
    // Near the end of the first file: the second one preloads, then the switch.
    await main.evaluate('window.skinampPlayer.seek(11); Object.assign(window.__gap, { longest: 0, run: 0, on: true });');
    await sleep(6000);
    const r = await main.evaluate(`(() => { const p = window.skinampPlayer; window.__gap.on = false; return { index: p.index, state: p.state, pos: p.position, skewMs: Math.round(p.handoffSkew * 1000), handedBack: !p.handingOff && (!p.standby || p.standby.paused) && p.mainGain.gain.value > 0.99, gap: Math.round((window.__gap.longest / p.audioCtx.sampleRate) * 1000) }; })()`);
    const name = gapless ? 'gapless' : 'without the standby';
    check(`[${name}] second file plays, from the main element again`, r.index === 1 && r.state === 'playing' && r.pos > 1 && r.handedBack, JSON.stringify(r));
    return r.gap;
  };
  const on = await pass(true);
  const off = await pass(false);
  console.log(`silence between the files: ${on} ms gapless, ${off} ms without`);
  check('no audible gap', on < 5, `${on} ms`);
  check('quicker than without the standby', on < off, `${on} < ${off}`);
  main.close();
} finally {
  try {
    if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
    else app.kill();
  } catch {
    app.kill();
  }
}
process.exit(failed ? 1 : 0);
