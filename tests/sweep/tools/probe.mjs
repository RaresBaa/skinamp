// node probe.mjs <skin> <track> <exprFile>  — launches the app, evaluates the expression in every frame, prints, kills.
import { spawn, execSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const repo = fileURLToPath(new URL('../../..', import.meta.url));
const require = createRequire(join(repo, 'package.json'));
const electron = require('electron');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [skin, track, exprFile, waitMs = '4000'] = process.argv.slice(2);
const expr = readFileSync(exprFile, 'utf8');
const port = 9900 + Math.floor(Math.random() * 90);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const profile = mkdtempSync(join(tmpdir(), 'probe-'));
const app = spawn(electron, ['.', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : []), `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--skin=${skin}`, '--autoplay', track], { cwd: repo, env, stdio: 'ignore' });
try {
  await sleep(Number(waitMs));
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  for (const t of list) {
    if (t.type !== 'page' && t.type !== 'iframe') continue;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
    const res = await new Promise((r) => {
      ws.onmessage = (m) => r(JSON.parse(m.data));
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
    });
    console.log(`== ${t.type} ${t.title} ${t.url.slice(0, 80)}`);
    console.log(JSON.stringify(res.result?.result?.value ?? res.result?.exceptionDetails?.exception?.description, null, 1));
    ws.close();
  }
} finally {
  if (process.platform === 'win32') execSync(`taskkill /pid ${app.pid} /T /F`, { stdio: 'ignore' });
  else app.kill();
}
