// Bundles main, preload and renderer with esbuild and copies static renderer files.
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';

const watch = process.argv.includes('--watch');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/renderer', { recursive: true });

// `import text from './file.ts?bundle'` gives the bundled, minified source of that module as a
// string. Importers use it to embed runtimes into the skin packages they generate.
const bundleText = {
  name: 'bundle-text',
  setup(b) {
    b.onResolve({ filter: /\?bundle$/ }, (a) => ({ path: resolve(a.resolveDir, a.path.replace(/\?bundle$/, '')), namespace: 'bundle-text' }));
    b.onLoad({ filter: /.*/, namespace: 'bundle-text' }, async (a) => {
      const r = await esbuild.build({ entryPoints: [a.path], bundle: true, write: false, format: 'iife', target: 'es2022', minify: true, metafile: true });
      return { contents: r.outputFiles[0].text, loader: 'text', watchFiles: Object.keys(r.metafile.inputs).map((f) => resolve(f)) };
    });
  },
};

const common = { bundle: true, sourcemap: true, logLevel: 'info', target: 'es2022', plugins: [bundleText] };

const builds = [
  { ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.js', platform: 'node', format: 'cjs', external: ['electron', 'ffmpeg-static'] },
  // Sandboxed preloads must be a single CommonJS file that only requires 'electron'.
  { ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload/preload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/libraryPreload.ts'], outfile: 'dist/preload/libraryPreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/renderer/main.ts'], outfile: 'dist/renderer/main.js', platform: 'browser', format: 'esm' },
  { ...common, entryPoints: ['src/library/library.ts'], outfile: 'dist/library/library.js', platform: 'browser', format: 'iife' },
  // Injected into native skins (served at skin://<id>/__skinamp/sdk.js).
  { ...common, sourcemap: false, entryPoints: ['src/skin-sdk/sdk.ts'], outfile: 'dist/skin-sdk/skinamp.js', platform: 'browser', format: 'iife' },
];

const copyStatic = () => {
  cpSync('src/renderer/index.html', 'dist/renderer/index.html');
  cpSync('src/renderer/styles.css', 'dist/renderer/styles.css');
  mkdirSync('dist/library', { recursive: true });
  cpSync('src/library/index.html', 'dist/library/index.html');
  cpSync('src/library/library.css', 'dist/library/library.css');
};

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
  copyStatic();
  console.log('watching…');
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  copyStatic();
}
