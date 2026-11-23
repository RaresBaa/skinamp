// Imported Winamp classic skins carry a copy of the classic runtime (classic.js) from the day
// they were imported. Loading one swaps in this version's runtime, so fixes and features reach
// skins already in the library without importing them again. Only for .wsz packages: their
// config.js (WszConfig) has only gained optional fields since the first importer. The VLC and
// K-Jöfol configs changed shape, so those packages keep the runtime they were made with.
import { writeSkinPackage, type SkinPackage } from '../../../shared/skinPackage';
import { wszRuntimeFiles } from './wsz';

const same = (a: Uint8Array | undefined, b: Uint8Array) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);

/** The package's bytes with the current runtime, or null when it already has it (or isn't a .wsz import). */
export function withCurrentRuntime(pkg: SkinPackage): Uint8Array | null {
  if (pkg.manifest.engine !== 'html' || pkg.manifest.source?.type !== 'wsz') return null;
  let changed = false;
  for (const [path, data] of wszRuntimeFiles()) {
    // Only files the package already has: never add a runtime to a package that didn't use it.
    if (!pkg.files.has(path) || same(pkg.files.get(path), data)) continue;
    pkg.files.set(path, data);
    changed = true;
  }
  return changed ? writeSkinPackage(pkg) : null;
}
