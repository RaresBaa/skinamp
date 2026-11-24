// Reads compiled MAKI scripts (.maki), the bytecode of Winamp 3 / 5 modern skins. The format was
// reverse engineered by the Webamp project (MIT; packages/webamp-modern/src/maki/maki-bytecode.md):
// header, class GUIDs, methods, variables, string constants, event bindings, code. All little endian.
import table from './makiClasses.json';

export type MakiType = 'i' | 'f' | 'b' | 's' | 'o' | '';

export interface MakiClassDef {
  name: string;
  parent: string | null;
  /** lower-cased method name → "<return type>:<parameter types>" */
  fns: Record<string, string>;
}

export interface MakiMethod {
  /** Lower-cased. */
  name: string;
  /** Offset into the script's class table. */
  classIndex: number;
}

export interface MakiVariable {
  /** 'o' for objects (`classIndex` set), else a primitive type. */
  type: MakiType;
  /** Offset into the class table, objects only. */
  classIndex?: number;
  /** A subclass declared in the script: the variable index of its base. */
  subclassOf?: number;
  global: boolean;
  /** Set on the objects the runtime provides (System, and other predeclared singletons). */
  system: boolean;
  init: number | string | null;
}

export interface MakiBinding {
  variable: number;
  method: number;
  /** Index into `code`. */
  start: number;
}

export interface MakiInstr {
  op: number;
  /** Variable, method or class index, or an index into `code` for jumps and calls. */
  arg: number;
  /** Argument count given by the instruction (stack protection or opcode 0x70), else -1. */
  argc: number;
}

export interface MakiScript {
  version: number;
  /** Class GUIDs, in the key format of makiClasses.json. */
  classes: string[];
  methods: MakiMethod[];
  variables: MakiVariable[];
  bindings: MakiBinding[];
  code: MakiInstr[];
}

const CLASSES = (table as unknown as { classes: Record<string, MakiClassDef> }).classes;
const BY_NAME = new Map(Object.values(CLASSES).map((c) => [c.name.toLowerCase(), c]));

/** The class definition for a GUID from a script's class table, or undefined for an unknown class. */
export function classDef(guid: string): MakiClassDef | undefined {
  return CLASSES[guid];
}

export function classByName(name: string): MakiClassDef | undefined {
  return BY_NAME.get(name.toLowerCase());
}

/** A class and its ancestors' names, most derived first. */
export function classChain(def: MakiClassDef | undefined): string[] {
  const out: string[] = [];
  for (let c = def; c && out.length < 16; c = c.parent ? BY_NAME.get(c.parent.toLowerCase()) : undefined) out.push(c.name);
  return out;
}

/** "<return>:<params>" of a method on a class or its ancestors. */
export function methodSig(def: MakiClassDef | undefined, name: string): string | undefined {
  for (let c = def, n = 0; c && n < 16; c = c.parent ? BY_NAME.get(c.parent.toLowerCase()) : undefined, n++) {
    const s = c.fns[name];
    if (s !== undefined) return s;
  }
  return undefined;
}

// Opcodes and their immediates.
const OP_ARG: Record<number, 'var' | 'jump' | 'method' | 'class'> = {
  0x01: 'var', 0x03: 'var',
  0x10: 'jump', 0x11: 'jump', 0x12: 'jump', 0x19: 'jump',
  0x18: 'method', 0x70: 'method',
  0x60: 'class',
};

class Reader {
  i = 0;
  private dv: DataView;
  constructor(private b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  need(n: number) {
    if (this.i + n > this.b.length) throw new Error('truncated .maki');
  }
  u8() { this.need(1); return this.b[this.i++]; }
  u16() { this.need(2); const v = this.dv.getUint16(this.i, true); this.i += 2; return v; }
  u32() { this.need(4); const v = this.dv.getUint32(this.i, true); this.i += 4; return v; }
  i32() { this.need(4); const v = this.dv.getInt32(this.i, true); this.i += 4; return v; }
  peek32() { return this.i + 4 <= this.b.length ? this.dv.getUint32(this.i, true) : -1; }
  str() {
    const n = this.u16();
    this.need(n);
    const s = new TextDecoder('latin1').decode(this.b.subarray(this.i, this.i + n));
    this.i += n;
    return s;
  }
  /** A count that can't be larger than the bytes left (each item takes at least `min` bytes). */
  count(min: number) {
    const n = this.u32();
    if (n * min > this.b.length - this.i) throw new Error('corrupt .maki');
    return n;
  }
}

const hex8 = (n: number) => n.toString(16).padStart(8, '0');

/** The GUID as written in the file (four u32s), in makiClasses.json's key format. */
function guidKey(r: Reader): string {
  const raw = hex8(r.u32()) + hex8(r.u32()) + hex8(r.u32()) + hex8(r.u32());
  return raw.replace(/(........)(....)(....)(..)(..)(..)(..)(..)(..)(..)(..)/, '$1$3$2$7$6$5$4$11$10$9$8').toLowerCase();
}

const PRIMITIVE: Record<number, MakiType> = { 2: 'i', 3: 'f', 4: 'f', 5: 'b', 6: 's' };

export function parseMaki(bytes: Uint8Array): MakiScript {
  const r = new Reader(bytes);
  if (r.u8() !== 0x46 || r.u8() !== 0x47) throw new Error('not a .maki file');
  r.u16();
  const version = r.u32();

  const classes: string[] = [];
  for (let n = r.count(16); n--; ) classes.push(guidKey(r));

  const methods: MakiMethod[] = [];
  for (let n = r.count(6); n--; ) {
    const classIndex = r.u16() & 0xff;
    r.u16();
    methods.push({ classIndex, name: r.str().toLowerCase() });
  }

  const variables: MakiVariable[] = [];
  for (let n = r.count(14); n--; ) {
    const typeIndex = r.u8();
    const isObject = r.u8();
    const subclass = r.u16();
    const a = r.u16();
    const b = r.u16();
    r.u16();
    r.u16();
    const global = r.u8() !== 0;
    const system = version > 22 ? r.u8() !== 0 : false;
    if (subclass) {
      const base = variables[typeIndex];
      variables.push({ type: 'o', classIndex: base?.classIndex, subclassOf: typeIndex, global, system, init: null });
    } else if (isObject) {
      variables.push({ type: 'o', classIndex: typeIndex, global, system, init: null });
    } else {
      const type = PRIMITIVE[typeIndex] ?? 'i';
      let init: number | string | null = null;
      if (type === 'i' || type === 'b') init = a;
      else if (type === 'f') {
        // A float32 split into two u16s.
        const dv = new DataView(new ArrayBuffer(4));
        dv.setUint16(0, a, true);
        dv.setUint16(2, b, true);
        init = dv.getFloat32(0, true);
      } else init = '';
      // Ints are stored as two u16 halves too (negative constants come out of the high half).
      if (type === 'i') init = (a | (b << 16)) | 0;
      variables.push({ type, global, system, init });
    }
  }

  for (let n = r.count(6); n--; ) {
    const v = r.u32();
    const s = r.str();
    if (variables[v]) variables[v].init = s;
  }

  const rawBindings: { variable: number; method: number; offset: number }[] = [];
  for (let n = r.count(12); n--; ) rawBindings.push({ variable: r.u32(), method: r.u32(), offset: r.u32() });

  const length = r.u32();
  const start = r.i;
  if (start + length > bytes.length) throw new Error('truncated .maki');
  const code: MakiInstr[] = [];
  const offsets: number[] = [];
  const indexAt = new Map<number, number>();
  while (r.i < start + length) {
    const pos = r.i - start;
    const op = r.u8();
    const kind = OP_ARG[op];
    let arg = 0;
    let argc = -1;
    if (kind === 'jump') arg = r.i32() + 5 + pos;
    else if (kind) arg = r.u32();
    if (kind) {
      // Stack protection after an instruction with an immediate: 0xffff00nn, nn = argument count.
      const p = r.peek32();
      if (r.i + 4 <= start + length && p >= 0xffff0000 && p <= 0xffff000f) {
        r.u32();
        if (op === 0x18) argc = p & 0xffff;
      }
      if (op === 0x70) argc = r.u8();
    }
    indexAt.set(pos, code.length);
    offsets.push(pos);
    code.push({ op, arg, argc });
  }
  // Jumps and bindings point at byte offsets; turn them into instruction indexes.
  for (const ins of code) {
    if (OP_ARG[ins.op] === 'jump') ins.arg = indexAt.get(ins.arg) ?? code.length;
  }
  const bindings = rawBindings
    .filter((b) => indexAt.has(b.offset) && b.variable < variables.length && b.method < methods.length)
    .map((b) => ({ variable: b.variable, method: b.method, start: indexAt.get(b.offset)! }));
  return { version, classes, methods, variables, bindings, code };
}
