// esbuild plugin: `import text from './file.ts?bundle'` gives the bundled, minified source of that
// module as a string. Importers use it to embed runtimes into the skin packages they generate.
import * as esbuild from 'esbuild';
import { resolve } from 'node:path';

export const bundleText = {
  name: 'bundle-text',
  setup(b) {
    b.onResolve({ filter: /\?bundle$/ }, (a) => ({ path: resolve(a.resolveDir, a.path.replace(/\?bundle$/, '')), namespace: 'bundle-text' }));
    b.onLoad({ filter: /.*/, namespace: 'bundle-text' }, async (a) => {
      const r = await esbuild.build({ entryPoints: [a.path], bundle: true, write: false, format: 'iife', target: 'es2022', minify: true, metafile: true });
      return { contents: r.outputFiles[0].text, loader: 'text', watchFiles: Object.keys(r.metafile.inputs).map((f) => resolve(f)) };
    });
  },
};
