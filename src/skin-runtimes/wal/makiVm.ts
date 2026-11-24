// Runs compiled MAKI scripts (see makiParser.ts). A stack machine: values are cells
// {t, v}; variables are cells too, and `push` puts the variable's own cell on the stack, so
// `mov` can write through it. There are no call frames: user functions share the script's
// variable table (MAKI has no recursion). Scripts react to events through their bindings:
// `dispatch(obj, 'onleftbuttondown', [x, y])` runs every binding of that event on a variable
// that holds `obj`. Execution semantics follow Webamp's interpreter (MIT), with C-like integer
// arithmetic where Winamp's VM has it.
import { classDef, methodSig, type MakiClassDef, type MakiScript, type MakiType } from './makiParser';

export interface Cell {
  t: MakiType;
  v: unknown;
}

/** What the scripts can reach: the skin's objects and the classes they can create. */
export interface MakiHost {
  /** Calls `name` (lower-cased) on `obj`; returns its result (undefined = the type's default). */
  call(obj: object, name: string, args: unknown[], cls: MakiClassDef | undefined): unknown;
  /** `new Class` in a script. */
  create(cls: MakiClassDef | undefined, script: ScriptInstance): object | null;
  /** `delete obj`. */
  destroy(obj: object): void;
  warn(msg: string): void;
}

/** Stops a runaway script (an endless loop would freeze the skin). */
const STEP_LIMIT = 2_000_000;
const MAX_DEPTH = 48;

const zero = (t: MakiType): unknown => (t === 's' ? '' : t === 'o' || t === '' ? null : 0);

function coerce(t: MakiType, v: unknown): unknown {
  switch (t) {
    case 'i':
      if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : 0;
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (typeof v === 'string') return Math.trunc(Number(v)) || 0;
      return v == null ? 0 : v;
    case 'f':
      return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : v == null ? 0 : Number(v) || 0;
    case 'b':
      return v ? 1 : 0;
    case 's':
      return v == null ? '' : typeof v === 'string' ? v : String(v);
    default:
      return v ?? null;
  }
}

const isNum = (c: Cell) => c.t === 'i' || c.t === 'f' || c.t === 'b';
const numOf = (c: Cell): number => (typeof c.v === 'number' ? c.v : c.v ? 1 : 0);

interface RunState {
  ip: number;
  stack: Cell[];
  calls: number[];
  steps: number;
  /** The return type of the host call the run is waiting for. */
  waitType?: MakiType;
}

class Paused {
  constructor(readonly wait: Promise<unknown>) {}
}

/** One script, running for one owner (each instance of a group runs its scripts afresh). */
export class ScriptInstance {
  readonly vars: Cell[];
  /** Event name → bindings for it. */
  private events = new Map<string, { variable: number; start: number }[]>();
  /** Variables declared as a subclass of a script class: base variable → its members. */
  private members = new Map<number, number[]>();
  private depth = 0;
  dead = false;
  private reported = new Set<string>();

  constructor(
    readonly script: MakiScript,
    readonly host: MakiHost,
    readonly name: string,
  ) {
    this.vars = script.variables.map((v) => ({ t: v.type, v: v.type === 'o' ? null : coerce(v.type, v.init) }));
    script.variables.forEach((v, i) => {
      if (v.subclassOf == null) return;
      const list = this.members.get(v.subclassOf) ?? [];
      list.push(i);
      this.members.set(v.subclassOf, list);
    });
    for (const b of script.bindings) {
      const ev = script.methods[b.method].name;
      const list = this.events.get(ev) ?? [];
      list.push({ variable: b.variable, start: b.start });
      this.events.set(ev, list);
    }
  }

  /** Does any binding listen for this event? (Lets the host skip work.) */
  listens(event: string): boolean {
    return this.events.has(event);
  }

  /** Does a binding of `event` apply to `obj` (its variable holds it now)? */
  binds(obj: object, event: string): boolean {
    const list = this.events.get(event);
    if (!list) return false;
    return list.some((b) => this.vars[b.variable].v === obj || !!this.members.get(b.variable)?.some((i) => this.vars[i].v === obj));
  }

  /** Runs this script's bindings of `event` on `obj`. Returns the last binding's return value. */
  dispatch(obj: object, event: string, args: unknown[]): unknown {
    const list = this.events.get(event);
    if (!list || this.dead) return undefined;
    let result: unknown;
    for (const b of list) {
      const cell = this.vars[b.variable];
      let match = cell.v === obj;
      if (!match) {
        // A binding on a class the script declared applies to every variable of that class.
        const m = this.members.get(b.variable);
        if (m?.some((i) => this.vars[i].v === obj)) {
          cell.v = obj;
          match = true;
        }
      }
      if (!match) continue;
      const r = this.run(b.start, args, event);
      if (r !== undefined) result = r;
    }
    return result;
  }

  private fail(msg: string) {
    if (this.reported.has(msg)) return;
    this.reported.add(msg);
    this.host.warn(`[maki ${this.name}] ${msg}`);
  }

  /**
   * Runs code from `start` with the event's arguments, until the binding returns. A host call
   * may answer with a Promise (a popup menu waiting for a choice): the run then pauses there and
   * this returns a Promise of the binding's result.
   */
  run(start: number, args: unknown[], label: string): unknown {
    if (this.depth >= MAX_DEPTH) {
      this.fail(`events nested too deep (${label})`);
      return undefined;
    }
    // The binding pops its parameters first (popTo), so the first argument goes on top.
    const stack: Cell[] = [];
    for (let i = args.length - 1; i >= 0; i--) {
      const v = args[i];
      stack.push({ t: typeof v === 'string' ? 's' : typeof v === 'number' ? (Number.isInteger(v) ? 'i' : 'f') : typeof v === 'boolean' ? 'b' : 'o', v: typeof v === 'boolean' ? (v ? 1 : 0) : v });
    }
    return this.resume({ ip: start, stack, calls: [], steps: 0 }, label);
  }

  private resume(st: RunState, label: string): unknown {
    this.depth++;
    try {
      const r = this.exec(st);
      if (r instanceof Paused) {
        return r.wait.then(
          (v) => {
            const ret = st.waitType ?? 'i';
            st.stack.push({ t: ret, v: v === undefined ? zero(ret) : coerce(ret, v) });
            st.ip++;
            return this.resume(st, label);
          },
          (err) => this.fail(`${label}: ${(err as Error).message}`),
        );
      }
      return r;
    } catch (err) {
      this.fail(`${label}: ${(err as Error).message}`);
      return undefined;
    } finally {
      this.depth--;
    }
  }

  private exec(st: RunState): unknown {
    const { code, methods, classes } = this.script;
    const vars = this.vars;
    const { stack, calls } = st;
    const pop = (): Cell => stack.pop() ?? { t: 'i', v: 0 };
    let ip = st.ip;
    while (ip < code.length) {
      if (++st.steps > STEP_LIMIT) throw new Error('script ran too long; stopped');
      const ins = code[ip];
      switch (ins.op) {
        case 0x01: // push
          stack.push(vars[ins.arg] ?? { t: 'i', v: 0 });
          break;
        case 0x02: // pop
          pop();
          break;
        case 0x03: { // popTo
          const a = pop();
          const dst = vars[ins.arg];
          if (dst) dst.v = coerce(dst.t, a.v);
          break;
        }
        case 0x08: // ==
        case 0x09: { // !=
          const a = pop();
          const b = pop();
          let eq: boolean;
          if (typeof a.v === 'string' && typeof b.v === 'string') eq = a.v.toLowerCase() === b.v.toLowerCase();
          else if (isNum(a) && isNum(b)) eq = numOf(a) === numOf(b);
          else eq = (a.v ?? 0) === (b.v ?? 0) || (a.v == null && b.v === 0) || (b.v == null && a.v === 0);
          stack.push({ t: 'b', v: (ins.op === 0x08) === eq ? 1 : 0 });
          break;
        }
        case 0x0a: case 0x0b: case 0x0c: case 0x0d: { // > >= < <=
          const a = pop();
          const b = pop();
          const x = typeof b.v === 'string' ? b.v : numOf(b);
          const y = typeof a.v === 'string' ? a.v : numOf(a);
          const r = ins.op === 0x0a ? x > y : ins.op === 0x0b ? x >= y : ins.op === 0x0c ? x < y : x <= y;
          stack.push({ t: 'b', v: r ? 1 : 0 });
          break;
        }
        case 0x10: // jump if false
          if (!pop().v) { ip = ins.arg; continue; }
          break;
        case 0x11: // jump if true
          if (pop().v) { ip = ins.arg; continue; }
          break;
        case 0x12: // jump
          ip = ins.arg;
          continue;
        case 0x18: // call
        case 0x70: {
          const m = methods[ins.arg];
          const guid = classes[m.classIndex];
          const cls = classDef(guid);
          const sig = methodSig(cls, m.name) ?? ':';
          const [ret, params] = sig.split(':') as [MakiType, string];
          const argc = ins.argc >= 0 ? ins.argc : params.length;
          const callArgs: unknown[] = [];
          for (let i = 0; i < argc; i++) {
            const c = pop();
            callArgs.push(params[i] === 'b' ? !!c.v : c.v);
          }
          const obj = pop().v;
          let result: unknown;
          if (obj == null || typeof obj !== 'object') {
            this.fail(`${cls?.name ?? guid}.${m.name} called on a null object`);
          } else {
            result = this.host.call(obj, m.name, callArgs, cls);
            if (result instanceof Promise) {
              st.ip = ip;
              st.waitType = ret;
              return new Paused(result);
            }
          }
          stack.push({ t: ret, v: result === undefined ? zero(ret) : coerce(ret, result) });
          break;
        }
        case 0x19: // call a function of the script
          calls.push(ip + 1);
          ip = ins.arg;
          continue;
        case 0x21: // return (the value stays on the stack for the caller)
          if (!calls.length) return stack.length ? stack[stack.length - 1].v : undefined;
          ip = calls.pop()!;
          continue;
        case 0x28: // "complete": no effect
        case 0x00:
          break;
        case 0x30: { // mov: b = a, leaves a
          const a = pop();
          const b = pop();
          b.v = coerce(b.t, a.v);
          stack.push(a);
          break;
        }
        case 0x38: case 0x39: { // x++ x--
          const a = pop();
          const old = numOf(a);
          a.v = coerce(a.t, old + (ins.op === 0x38 ? 1 : -1));
          stack.push({ t: a.t, v: old });
          break;
        }
        case 0x3a: case 0x3b: { // ++x --x
          const a = pop();
          a.v = coerce(a.t, numOf(a) + (ins.op === 0x3a ? 1 : -1));
          stack.push(a);
          break;
        }
        case 0x40: case 0x41: case 0x42: case 0x43: case 0x44: { // + - * / %
          const a = pop();
          const b = pop();
          if (ins.op === 0x40 && (typeof a.v === 'string' || typeof b.v === 'string')) {
            stack.push({ t: 's', v: String(b.v ?? '') + String(a.v ?? '') });
            break;
          }
          const x = numOf(b);
          const y = numOf(a);
          // Division gives a float even for two ints (skins rely on it: x / width * length);
          // assigning to an Int truncates.
          const isFloat = a.t === 'f' || b.t === 'f' || ins.op === 0x43;
          let r: number;
          switch (ins.op) {
            case 0x40: r = x + y; break;
            case 0x41: r = x - y; break;
            case 0x42: r = x * y; break;
            case 0x43: r = y === 0 ? 0 : x / y; break;
            default: r = Math.trunc(y) === 0 ? 0 : Math.trunc(x) % Math.trunc(y);
          }
          stack.push({ t: isFloat && ins.op !== 0x44 ? 'f' : 'i', v: isFloat || ins.op === 0x44 ? r : r | 0 });
          break;
        }
        case 0x48: case 0x49: case 0x4d: case 0x58: case 0x59: case 0x5a: case 0x5b: { // & | ^ << >>
          const y = numOf(pop()) | 0;
          const x = numOf(pop()) | 0;
          const r = ins.op === 0x48 ? x & y : ins.op === 0x49 ? x | y : ins.op === 0x4d ? x ^ y : ins.op === 0x58 || ins.op === 0x5a ? x << y : x >> y;
          stack.push({ t: 'i', v: r });
          break;
        }
        case 0x4a: // !
          stack.push({ t: 'b', v: pop().v ? 0 : 1 });
          break;
        case 0x4b: // ~
          stack.push({ t: 'i', v: ~(numOf(pop()) | 0) });
          break;
        case 0x4c: { // unary -
          const a = pop();
          stack.push({ t: a.t === 'f' ? 'f' : 'i', v: -numOf(a) });
          break;
        }
        case 0x50: { // &&
          const a = pop();
          const b = pop();
          stack.push({ t: 'b', v: a.v && b.v ? 1 : 0 });
          break;
        }
        case 0x51: { // ||
          const a = pop();
          const b = pop();
          stack.push({ t: 'b', v: a.v || b.v ? 1 : 0 });
          break;
        }
        case 0x60: { // new
          const obj = this.host.create(classDef(classes[ins.arg]), this);
          if (!obj) this.fail(`can't create a ${classDef(classes[ins.arg])?.name ?? classes[ins.arg]}`);
          stack.push({ t: 'o', v: obj });
          break;
        }
        case 0x61: { // delete
          const a = pop();
          if (a.v && typeof a.v === 'object') this.host.destroy(a.v);
          break;
        }
        default:
          throw new Error(`unknown opcode 0x${ins.op.toString(16)}`);
      }
      ip++;
    }
    return undefined;
  }
}
