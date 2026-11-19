// Static compatibility scan of a folder of .wmz skins.
// Usage: npm run corpus -- <folder>
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { decodeText, parseWms, type WmsNode } from '../src/renderer/skins/wmp/wmsParser';
import { preprocessForCheck } from '../src/renderer/skins/wmp/script';

// Keep in sync with ViewRuntime.createElement (src/renderer/skins/wmp/runtime.ts).
const SUPPORTED = new Set([
  'THEME', 'VIEW', 'SUBVIEW', 'BUTTONGROUP', 'BUTTON', 'BUTTONELEMENT', 'IMAGEBUTTON', 'SLIDER', 'SEEKSLIDER',
  'VOLUMESLIDER', 'BALANCESLIDER', 'PROGRESSBAR', 'CUSTOMSLIDER', 'TEXT', 'CURRENTPOSITIONTEXT', 'DURATIONTEXT',
  'STATUSTEXT', 'TRACKNAMETEXT', 'VIDEO', 'WMPVIDEO', 'EFFECTS', 'WMPEFFECTS', 'VISUALIZATION', 'BARS', 'PLAYLIST',
  'ITEMSPLAYLIST', 'DROPDOWNPLAYLIST', 'LISTBOX', 'EDITBOX', 'POPUP', 'EQUALIZERSETTINGS', 'PLAYER', 'CONTROLS',
  'MEDIACENTER', 'NETWORK', 'CURRENTPLAYLIST', 'CURRENTMEDIA', 'AUTOMENU',
]);
const isSupported = (tag: string) =>
  SUPPORTED.has(tag) ||
  /^(PLAY|PAUSE|PLAYPAUSE|STOP|PREV|NEXT|REW|FFWD|MUTE|OPEN|RETURN|REPEAT|SHUFFLE|MINIMIZE|CLOSE|MAXIMIZE|RESTORE)(BUTTON|ELEMENT)$/.test(tag) ||
  /SETTINGS$/.test(tag);

const dir = process.argv[2];
const tagCount = new Map<string, number>();
const tagSkins = new Map<string, Set<string>>();
const attrCount = new Map<string, number>();
const resRefs = new Map<string, number>();
const scriptCalls = new Map<string, number>();
const problems: string[] = [];

const walk = (n: WmsNode, f: (n: WmsNode) => void) => {
  f(n);
  n.children.forEach((c) => walk(c, f));
};

for (const file of readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.wmz'))) {
  const name = file.replace(/\.wmz$/i, '');
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(readFileSync(join(dir, file)));
  } catch (e) {
    problems.push(`${name}: bad zip (${(e as Error).message})`);
    continue;
  }
  const lower = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase().replace(/\\/g, '/'), v]));
  const wmsKey = [...lower.keys()].find((k) => k.endsWith('.wms'));
  if (!wmsKey) {
    problems.push(`${name}: no .wms`);
    continue;
  }
  const doc = parseWms(decodeText(lower.get(wmsKey)!));
  const views: WmsNode[] = [];
  const scriptFiles = new Set<string>();
  walk(doc, (n) => {
    if (n === doc) return;
    tagCount.set(n.tag, (tagCount.get(n.tag) ?? 0) + 1);
    if (!tagSkins.has(n.tag)) tagSkins.set(n.tag, new Set());
    tagSkins.get(n.tag)!.add(name);
    if (n.tag === 'VIEW') views.push(n);
    for (const [k, v] of Object.entries(n.attrs)) {
      const key = `${n.tag}.${k}`;
      attrCount.set(key, (attrCount.get(key) ?? 0) + 1);
      for (const m of v.matchAll(/res:\/\/[^\s"';)]+/gi)) resRefs.set(m[0].toLowerCase(), (resRefs.get(m[0].toLowerCase()) ?? 0) + 1);
      if (k === 'scriptfile') v.split(/[;,]/).map((s) => s.trim()).filter(Boolean).forEach((s) => scriptFiles.add(s));
    }
  });
  if (!views.length) problems.push(`${name}: no VIEW`);

  const sources: { name: string; code: string }[] = [];
  for (const s of scriptFiles) {
    if (/^res:/i.test(s)) continue;
    const bytes = lower.get(s.toLowerCase().replace(/\\/g, '/')) ?? [...lower.entries()].find(([k]) => k.endsWith('/' + s.toLowerCase()))?.[1];
    if (!bytes) {
      problems.push(`${name}: missing script ${s}`);
      continue;
    }
    sources.push({ name: s, code: decodeText(bytes) });
  }
  // Static only: skin scripts are untrusted, so they are compiled for a syntax check
  // but never executed here (outside the renderer sandbox).
  const errors: string[] = [];
  for (const s of sources) {
    try {
      new Function(preprocessForCheck(s.code)); // compiled, never called
    } catch (e) {
      errors.push(`${s.name}: ${(e as Error).message}`);
    }
  }
  errors.forEach((e) => problems.push(`${name}: script ${e}`));
  // Which object-model members do scripts use? (rough, regex-based)
  const allCode = sources.map((s) => s.code).join('\n') + JSON.stringify([...attrCount.keys()]);
  for (const m of allCode.matchAll(/\b(player|theme|view|mediacenter|event)\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)/gi)) {
    const k = `${m[1].toLowerCase()}.${m[2]}`;
    scriptCalls.set(k, (scriptCalls.get(k) ?? 0) + 1);
  }
  console.log(`${name.padEnd(36)} views=${views.length} scripts=${sources.length} errors=${errors.length}`);
}

const sorted = <K>(m: Map<K, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]);
console.log('\n== unsupported elements ==');
for (const [t, c] of sorted(tagCount)) if (!isSupported(t)) console.log(`  ${t} x${c}  (${[...tagSkins.get(t)!].slice(0, 5).join(', ')})`);
console.log('\n== res:// references ==');
for (const [r, c] of sorted(resRefs).slice(0, 25)) console.log(`  ${r} x${c}`);
console.log('\n== object model usage (top 60) ==');
console.log('  ' + sorted(scriptCalls).slice(0, 60).map(([k, c]) => `${k}(${c})`).join('  '));
console.log('\n== attributes (top 120) ==');
console.log('  ' + sorted(attrCount).slice(0, 120).map(([k, c]) => `${k}(${c})`).join('  '));
console.log('\n== problems ==');
problems.forEach((p) => console.log('  ' + p));
