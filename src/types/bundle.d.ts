// `import source from './module.ts?bundle'`: the module bundled into a standalone script,
// as a string (produced by the build's bundle-text plugin).
declare module '*?bundle' {
  const source: string;
  export default source;
}
