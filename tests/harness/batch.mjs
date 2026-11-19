// Renders every .wmz in a folder through the browser harness and summarises problems.
// usage: node tests/harness/batch.mjs <skin folder> <out folder> [concurrency] [filter regex]
// Writes <out>/<skin>.png per skin and <out>/summary.json; prints a one-line verdict per skin.
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, out, conc = '3', filter = '', mode = ''] = process.argv.slice(2);
const extra = mode === 'convert' ? '&convert=1' : '';
mkdirSync(out, { recursive: true });
const re = filter ? new RegExp(filter, 'i') : null;
const skins = readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.wmz') && (!re || re.test(f)));

const PROBE = `
  const root = document.querySelector('.wmp-root');
  const toast = document.getElementById('toast').textContent;
  const els = root ? root.querySelectorAll('.wmp-el').length : 0;
  return { loaded: !!root, size: document.title, toast, els, converted: window.__converted ?? null };
`;

function runOne(file) {
  return new Promise((done) => {
    const url = pathToFileURL(resolve(dir, file)).href;
    const png = join(out, file.replace(/\.wmz$/i, '.png'));
    const p = spawn(process.execPath, ['tests/harness/shoot.mjs', `file=${encodeURIComponent(url)}&track=1${extra}`, png, '3500', 'wait:1', PROBE]);
    let text = '';
    p.stdout.on('data', (d) => (text += d));
    p.stderr.on('data', (d) => (text += d));
    const timer = setTimeout(() => p.kill(), 45000);
    p.on('close', () => {
      clearTimeout(timer);
      const probeLine = text.split('\n').find((l) => l.startsWith('probe: '));
      let probe = null;
      try {
        probe = JSON.parse(probeLine.slice(7));
      } catch {}
      const lines = text.split('\n');
      const notes = lines.filter((l) => /^log: \[wmp\]|^log: (unsupported|missing|script|built-in|view|could not)/.test(l)).map((l) => l.slice(5));
      const errors = lines.filter((l) => /^(EXCEPTION|error:|warning: \[wmp)/.test(l));
      done({ file, png, probe, notes, errors });
    });
  });
}

const results = [];
let next = 0;
async function worker() {
  while (next < skins.length) {
    const f = skins[next++];
    const r = await runOne(f);
    results.push(r);
    const verdict = !r.probe ? 'NO-PROBE' : !r.probe.loaded ? 'FAILED' : r.errors.length ? 'ERRORS' : r.notes.length ? 'NOTES' : 'OK';
    console.log(`${verdict.padEnd(8)} ${f}  ${r.probe?.size ?? ''}  notes=${r.notes.length} errors=${r.errors.length}${r.probe?.loaded ? '' : '  ' + (r.probe?.toast ?? '')}`);
  }
}
await Promise.all(Array.from({ length: Number(conc) }, worker));
results.sort((a, b) => a.file.localeCompare(b.file));
writeFileSync(join(out, 'summary.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length} skins, summary in ${join(out, 'summary.json')}`);
