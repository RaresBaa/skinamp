// Bundles main, preload and renderer with esbuild and copies static renderer files.
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { bundleText } from './bundleText.mjs';

const watch = process.argv.includes('--watch');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/renderer', { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: 'info', target: 'es2022', plugins: [bundleText] };

const builds = [
  { ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main/main.js', platform: 'node', format: 'cjs', external: ['electron', 'ffmpeg-static'] },
  // Sandboxed preloads must be a single CommonJS file that only requires 'electron'.
  { ...common, entryPoints: ['src/preload/preload.ts'], outfile: 'dist/preload/preload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/viewPreload.ts'], outfile: 'dist/preload/viewPreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/libraryPreload.ts'], outfile: 'dist/preload/libraryPreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/ytmusicPreload.ts'], outfile: 'dist/preload/ytmusicPreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/navidromePreload.ts'], outfile: 'dist/preload/navidromePreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/ytPlayerPreload.ts'], outfile: 'dist/preload/ytPlayerPreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/preload/quicksearchPreload.ts'], outfile: 'dist/preload/quicksearchPreload.js', platform: 'node', format: 'cjs', external: ['electron'] },
  { ...common, entryPoints: ['src/renderer/main.ts'], outfile: 'dist/renderer/main.js', platform: 'browser', format: 'esm' },
  // MilkDrop (Butterchurn and its presets), imported by main.js when a skin shows a [data-milkdrop] region.
  { ...common, sourcemap: false, entryPoints: ['src/renderer/skins/html/milkdrop.ts'], outfile: 'dist/renderer/milkdrop.js', platform: 'browser', format: 'esm' },
  { ...common, entryPoints: ['src/library/library.ts'], outfile: 'dist/library/library.js', platform: 'browser', format: 'iife' },
  { ...common, entryPoints: ['src/ytmusic/ytmusic.ts'], outfile: 'dist/ytmusic/ytmusic.js', platform: 'browser', format: 'iife' },
  { ...common, entryPoints: ['src/navidrome/navidrome.ts'], outfile: 'dist/navidrome/navidrome.js', platform: 'browser', format: 'iife' },
  { ...common, entryPoints: ['src/quicksearch/quicksearch.ts'], outfile: 'dist/quicksearch/quicksearch.js', platform: 'browser', format: 'iife' },
  // Injected into native skins (served at skin://<id>/__skinamp/sdk.js).
  { ...common, sourcemap: false, entryPoints: ['src/skin-sdk/sdk.ts'], outfile: 'dist/skin-sdk/skinamp.js', platform: 'browser', format: 'iife' },
];

const copyStatic = () => {
  cpSync('src/renderer/index.html', 'dist/renderer/index.html');
  cpSync('src/renderer/styles.css', 'dist/renderer/styles.css');
  mkdirSync('dist/library', { recursive: true });
  cpSync('src/library/index.html', 'dist/library/index.html');
  cpSync('src/library/library.css', 'dist/library/library.css');
  mkdirSync('dist/quicksearch', { recursive: true });
  cpSync('src/quicksearch/index.html', 'dist/quicksearch/index.html');
  cpSync('src/quicksearch/quicksearch.css', 'dist/quicksearch/quicksearch.css');
  mkdirSync('dist/ytmusic', { recursive: true });
  cpSync('src/ytmusic/index.html', 'dist/ytmusic/index.html');
  cpSync('src/ytmusic/ytmusic.css', 'dist/ytmusic/ytmusic.css');
  mkdirSync('dist/navidrome', { recursive: true });
  cpSync('src/navidrome/index.html', 'dist/navidrome/index.html');
  cpSync('src/navidrome/navidrome.css', 'dist/navidrome/navidrome.css');
  // Window icon (build/icons comes from build/icon.svg: npm run icon).
  cpSync('build/icons/256x256.png', 'dist/icon.png');
};

if (watch) {
  for (const b of builds) await (await esbuild.context(b)).watch();
  copyStatic();
  console.log('watching…');
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
  copyStatic();
}
