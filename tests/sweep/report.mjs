// Summarises a skin sweep (tests/sweep/sweep.mjs): counts per kind and flag, the flagged skins
// with their first errors, and writes <out>/index.html, a gallery of every skin's window sheets
// to look through in a browser.
//   node tests/sweep/report.mjs [--out sweep-out] [--flag <name>] [--kind <kind>]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? def : argv[i + 1];
};
const OUT = resolve(opt('out', 'sweep-out'));
const STATE = join(OUT, 'state.json');
if (!existsSync(STATE)) throw new Error(`no sweep results in ${OUT}`);
const recs = Object.values(JSON.parse(readFileSync(STATE, 'utf8')).skins)
  .filter((r) => (!opt('flag') || r.flags.includes(opt('flag'))) && (!opt('kind') || r.kind === opt('kind')))
  .sort((a, b) => a.id.localeCompare(b.id));

const byKind = {};
const byFlag = {};
for (const r of recs) {
  const k = (byKind[r.kind] ??= { total: 0, clean: 0 });
  k.total++;
  if (!r.flags.length) k.clean++;
  for (const f of r.flags) (byFlag[f] ??= []).push(r.id);
}
console.log('kind      skins  no flags');
for (const [k, v] of Object.entries(byKind)) console.log(`${k.padEnd(9)} ${String(v.total).padStart(5)}  ${String(v.clean).padStart(8)}`);
console.log('\nflag                 skins');
for (const [f, ids] of Object.entries(byFlag).sort((a, b) => b[1].length - a[1].length)) console.log(`${f.padEnd(20)} ${String(ids.length).padStart(5)}`);
console.log('');
for (const r of recs) {
  if (!r.flags.length) continue;
  console.log(`${r.id}: ${r.flags.join(' ')}${r.runError ? `  (${r.runError})` : ''}`);
  for (const e of [...new Set(r.errors)].slice(0, 3)) console.log(`    ${e.slice(0, 220)}`);
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cards = recs
  .map((r) => {
    const wins = (r.windows ?? []).map((w) => `${esc(w.title)} ${w.visible ? '' : '(hidden) '}${w.bounds?.slice(2).join('×') ?? ''}${w.opaque != null ? ` opaque ${w.opaque}` : ''}`).join('<br>');
    const img = (f) => (existsSync(join(OUT, r.dir, f)) ? `<a href="${r.dir}/${f}"><img loading="lazy" src="${r.dir}/${f}" alt="${f}"></a>` : '');
    return `<section class="${r.flags.length ? 'flagged' : ''}" id="${esc(r.dir)}">
  <h2>${esc(r.id)}</h2>
  <p class="flags">${r.flags.map((f) => `<span>${esc(f)}</span>`).join(' ') || '<em>no flags</em>'} · ${(r.ms / 1000).toFixed(1)} s · ${esc(r.commit)}</p>
  <div class="shots">${img('a-sheet.png')}${img('md-sheet.png')}</div>
  <details><summary>windows, errors</summary><p>${wins}</p><pre>${esc([r.runError, ...r.errors, ...r.log].filter(Boolean).join('\n'))}</pre><pre>${esc(JSON.stringify({ probe: r.probe, milkdrop: r.milkdrop, animates: r.animates }, null, 1))}</pre></details>
</section>`;
  })
  .join('\n');
writeFileSync(
  join(OUT, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>Skin sweep</title>
<style>
body { font: 14px system-ui, sans-serif; margin: 16px; background: #fafafa; color: #222; }
section { background: #fff; border: 1px solid #ddd; border-radius: 6px; padding: 8px 12px; margin: 0 0 12px; }
section.flagged { border-color: #d77; }
h2 { font-size: 15px; margin: 4px 0; }
.flags span { background: #fdd; border-radius: 3px; padding: 1px 5px; margin-right: 3px; }
.shots { display: flex; gap: 8px; flex-wrap: wrap; }
.shots img { max-width: 560px; max-height: 420px; border: 1px solid #ccc; }
pre { white-space: pre-wrap; font-size: 12px; max-height: 300px; overflow: auto; }
</style>
<h1>Skin sweep: ${recs.length} skins</h1>
<p>${Object.entries(byFlag).map(([f, ids]) => `${esc(f)}: ${ids.length}`).join(' · ')}</p>
${cards}`,
);
console.log(`\ngallery: ${join(OUT, 'index.html')}`);
