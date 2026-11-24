// Browser side of tests/harness/skinpage.mjs: runs the real importers on a raw skin file.
import { readSkinPackage } from '../../src/shared/skinPackage';
import { importKjofol, isKjofol } from '../../src/renderer/skins/import/kjofol';
import { importVlt, isVlt } from '../../src/renderer/skins/import/vlt';
import { importWsz, isWsz } from '../../src/renderer/skins/import/wsz';
import { importWal, isWal } from '../../src/renderer/skins/import/wal';

const toB64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Imports a skin (base64) and returns the package's files (base64), manifest and warnings. */
async function importSkin(b64: string, name: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const res = isVlt(bytes)
    ? await importVlt(`${name}.vlt`, bytes)
    : isKjofol(bytes)
      ? await importKjofol(`${name}.kjofol`, bytes)
      : isWal(bytes)
        ? await importWal(`${name}.wal`, bytes)
        : isWsz(bytes)
          ? await importWsz(`${name}.wsz`, bytes)
          : null;
  if (!res) throw new Error('not a VLC, K-Jöfol or Winamp classic / modern skin');
  const pkg = readSkinPackage(res.bytes);
  const files: Record<string, string> = { 'skin.json': btoa(JSON.stringify(pkg.manifest)) };
  for (const [p, d] of pkg.files) files[p] = toB64(d);
  return { files, manifest: pkg.manifest, warnings: res.warnings };
}

(window as unknown as { importSkin: typeof importSkin }).importSkin = importSkin;
