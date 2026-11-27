import { readFileSync } from 'node:fs';
import { parseMaki } from '../../../src/skin-runtimes/wal/makiParser';
const [file, from, to] = process.argv.slice(2);
const s = parseMaki(new Uint8Array(readFileSync(file)));
const N: Record<number, string> = { 1: 'push', 2: 'pop', 3: 'popTo', 8: '==', 9: '!=', 10: '>', 11: '>=', 12: '<', 13: '<=', 16: 'jf', 17: 'jt', 18: 'jmp', 24: 'call', 112: 'call', 25: 'fcall', 33: 'ret', 40: 'complete', 48: 'mov', 56: 'x++', 57: 'x--', 58: '++x', 59: '--x', 64: '+', 65: '-', 66: '*', 67: '/', 74: '!', 80: '&&', 81: '||', 96: 'new', 97: 'delete' };
const v = (i: number) => { const x = s.variables[i]; if (!x) return `v${i}?`; return x.init != null ? `v${i}=${JSON.stringify(x.init)}` : `v${i}:${x.type}${x.system ? '(sys)' : ''}`; };
for (const b of s.bindings) if (b.start >= +from && b.start <= +to) console.log('BINDING', s.methods[b.method]?.name, 'on', v(b.variable), '@', b.start);
for (let i = +from; i <= +to && i < s.code.length; i++) {
  const c = s.code[i];
  const n = N[c.op] ?? `op${c.op.toString(16)}`;
  let a = '';
  if ([1, 3, 48, 56, 57, 58, 59].includes(c.op)) a = v(c.arg);
  else if ([24, 112].includes(c.op)) a = s.methods[c.arg]?.name ?? '?';
  else if ([16, 17, 18, 25].includes(c.op)) a = `-> ${c.arg}`;
  else if (c.arg) a = String(c.arg);
  console.log(i, n, a);
}
