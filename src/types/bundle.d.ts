// `import source from './module.ts?bundle'`: the module bundled into a standalone script,
// as a string (see the bundle-text plugin in scripts/bundleText.mjs).
declare module '*?bundle' {
  const source: string;
  export default source;
}
