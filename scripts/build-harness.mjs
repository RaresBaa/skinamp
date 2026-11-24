// Builds the browser harness (tests/harness) into dist/harness.
import * as esbuild from 'esbuild';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { basename } from 'node:path';
import { bundleText } from './bundleText.mjs';

mkdirSync('dist/harness', { recursive: true });
await esbuild.build({
  entryPoints: ['tests/harness/harness.ts'],
  outfile: 'dist/harness/harness.js',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  loader: { '.wmz': 'base64' },
  logLevel: 'warning',
  plugins: [bundleText],
});
// The importers, for tests/harness/skinpage.mjs.
await esbuild.build({
  entryPoints: ['tests/harness/importer.ts'],
  outfile: 'dist/harness/importer.js',
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  logLevel: 'warning',
  plugins: [bundleText],
});
for (const f of ['tests/harness/harness.html', 'src/renderer/styles.css']) copyFileSync(f, `dist/harness/${basename(f)}`);
// MilkDrop is loaded at run time from next to the bundle (WMP EFFECTS); `npm run build` makes it.
if (existsSync('dist/renderer/milkdrop.js')) copyFileSync('dist/renderer/milkdrop.js', 'dist/harness/milkdrop.js');
