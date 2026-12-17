// Imported skins carry a copy of the runtime from the day they were imported. Swapping in the
// current one lets fixes reach skins already in the library. Only .wsz and .wal imports: their
// configs have only gained optional fields. VLC and K-Jöfol configs changed shape, so those keep
// the runtime they were made with.
import { writeSkinPackage, type SkinPackage } from '../../../shared/skinPackage';
import { wszRuntimeFiles } from './wsz';
import { walRuntimeFiles } from './wal';

const same = (a: Uint8Array | undefined, b: Uint8Array) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);

/** The package's bytes with the current runtime, or null when it already has it or isn't a .wsz/.wal import. */
export function withCurrentRuntime(pkg: SkinPackage): Uint8Array | null {
  const type = pkg.manifest.source?.type;
  if (pkg.manifest.engine !== 'html' || (type !== 'wsz' && type !== 'wal')) return null;
  let changed = false;
  for (const [path, data] of type === 'wal' ? walRuntimeFiles() : wszRuntimeFiles()) {
    // Only files the package already has: never add a runtime to a package that didn't use it.
    if (!pkg.files.has(path) || same(pkg.files.get(path), data)) continue;
    pkg.files.set(path, data);
    changed = true;
  }
  return changed ? writeSkinPackage(pkg) : null;
}
