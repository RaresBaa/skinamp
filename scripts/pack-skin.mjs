// Packs a skin source folder (with skin.json at its root) into a .skinamp file.
// usage: node scripts/pack-skin.mjs <folder> [out.skinamp]
import { zipSync } from 'fflate';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

const [dir, outArg] = process.argv.slice(2);
if (!dir) {
  console.error('usage: node scripts/pack-skin.mjs <folder> [out.skinamp]');
  process.exit(1);
}
const manifest = JSON.parse(readFileSync(join(dir, 'skin.json'), 'utf8'));
const problems = [];
if (manifest.format !== 'skinamp-skin') problems.push('format must be "skinamp-skin"');
if (manifest.formatVersion !== 1) problems.push('formatVersion must be 1');
if (!manifest.name) problems.push('name is required');
if (!['html', 'wmp'].includes(manifest.engine)) problems.push('engine must be "html" or "wmp"');

const files = {};
const walk = (d) => {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p);
    else files[relative(dir, p).replace(/\\/g, '/')] = new Uint8Array(readFileSync(p));
  }
};
walk(dir);
if (!files[manifest.entry]) problems.push(`entry "${manifest.entry}" not found`);
if (manifest.preview && !files[manifest.preview]) problems.push(`preview "${manifest.preview}" not found`);
if (problems.length) {
  console.error(`invalid skin in ${dir}:\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}

const out = outArg ?? `${basename(dir)}.skinamp`;
writeFileSync(out, zipSync(files, { level: 6 }));
console.log(`packed ${Object.keys(files).length} files → ${out}`);
