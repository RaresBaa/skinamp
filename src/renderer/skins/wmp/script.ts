// Runs WMP skin JScript.
//
// WMP gives every view one script engine: all scriptFile sources share one scope,
// element ids are globals, and `player`, `theme`, `view`, `mediacenter` are
// COM objects whose member names are case-insensitive. We reproduce that with:
//   with (scopeProxy) { (function () { <all script files>; return evaluator })() }
// The evaluator does a direct eval, so inline handlers ("JScript: foo();") see
// the script's functions and variables.
//
// NOTE: this isolates skin code from accidental access to app globals, but it is
// not a security sandbox. What actually limits a hostile skin is that the
// renderer is sandboxed and window.api only exposes harmless operations.

import { wmpString } from './wmpStrings';

const caseMaps = new WeakMap<object, Map<string, string>>();

function memberMap(obj: object): Map<string, string> {
  let map = caseMaps.get(obj);
  if (!map) {
    map = new Map();
    for (let o: object | null = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const k of Object.getOwnPropertyNames(o)) {
        if (k !== 'constructor' && !map.has(k.toLowerCase())) map.set(k.toLowerCase(), k);
      }
    }
    caseMaps.set(obj, map);
  }
  return map;
}

const comProxies = new WeakMap<object, object>();

/** Wraps an object so `obj.Visible`, `obj.visible` and `obj.VISIBLE` all reach the same member. */
export function com<T extends object>(target: T): T {
  const existing = comProxies.get(target);
  if (existing) return existing as T;
  const realKey = (key: string | symbol): string | symbol => {
    if (typeof key !== 'string' || key in target) return key;
    // Members added at runtime (expando props) are picked up by rebuilding the map.
    const k = memberMap(target).get(key.toLowerCase());
    if (k) return k;
    caseMaps.delete(target);
    return memberMap(target).get(key.toLowerCase()) ?? key;
  };
  const proxy = new Proxy(target, {
    get(t, key) {
      const v = Reflect.get(t, realKey(key));
      return typeof v === 'function' ? v.bind(t) : v;
    },
    set(t, key, value) {
      // WMP resolves string-table references on assignment (tooltips, labels, text values).
      if (typeof value === 'string' && /^\s*res:/i.test(value)) value = wmpString(value) ?? value;
      return Reflect.set(t, realKey(key), value);
    },
    has(t, key) {
      return realKey(key) in t;
    },
  });
  comProxies.set(target, proxy);
  return proxy;
}

/** Names never resolved through the skin scope. */
const PASSTHROUGH = new Set(['eval', 'arguments', '__code', '__scope']);
/** Browser globals a skin has no business touching (and that collide with nothing in WMP). */
const BLOCKED = new Set([
  'window', 'self', 'globalThis', 'top', 'parent', 'frames', 'document', 'api', 'localStorage', 'sessionStorage',
  'indexedDB', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'navigator', 'location', 'history', 'opener',
  'require', 'process', 'importScripts', 'Worker', 'SharedWorker', 'open', 'close', 'postMessage',
]);

export class ScriptHost {
  /** Host-provided names (player, theme, element ids…). */
  private host = new Map<string, unknown>();
  private hostLower = new Map<string, string>();
  /** Implicit globals created by sloppy-mode assignments. */
  private store = new Map<string, unknown>();
  private evaluator: (code: string) => unknown = () => undefined;
  /** Last resort for names nothing else defines (see setFallback). */
  private fallback: (name: string) => unknown = () => undefined;
  private comEvents = new Map<string, string>();
  /** The skin's own function names by lower case (see lookup). */
  private functionsLower = new Map<string, string>();
  readonly errors: string[] = [];

  define(name: string, value: unknown): void {
    this.host.set(name, value);
    if (!this.hostLower.has(name.toLowerCase())) this.hostLower.set(name.toLowerCase(), name);
  }

  private lookup(key: string): unknown {
    if (this.host.has(key)) return this.host.get(key);
    if (this.store.has(key)) return this.store.get(key);
    if (BLOCKED.has(key)) return undefined;
    if (key in globalThis) return (globalThis as Record<string, unknown>)[key];
    const hk = this.hostLower.get(key.toLowerCase());
    if (hk) return this.host.get(hk);
    // A call to one of the skin's own functions with the wrong case (elvis's UpdateMetaData()
    // for UpdateMetadata, holiday_skin's Startvideo()): WMP passes names JScript can't find to its
    // host, which matches them without regard to case, so these work there.
    const fk = this.functionsLower.get(key.toLowerCase());
    if (fk && fk !== key) return this.evaluator(fk);
    return this.fallback(key);
  }

  /**
   * Resolves names that neither the skin nor the host defines. Skins read the player's
   * sub-objects unqualified (`network.bufferingProgress` in a NETWORK handler), which WMP allows.
   * Anything the skin declares, including element ids, still wins.
   */
  setFallback(fn: (name: string) => unknown): void {
    this.fallback = fn;
  }

  private assign(key: string, value: unknown): void {
    if (this.host.has(key)) {
      // e.g. `myText = …` is rare; keep host objects intact but allow overriding plain values.
      this.host.set(key, value);
      return;
    }
    this.store.set(key, value);
  }

  /** Compiles all script sources of a view into one shared scope. */
  load(sources: { name: string; code: string }[]): void {
    const scope = new Proxy(Object.create(null), {
      has: (_t, key) => typeof key === 'string' && !PASSTHROUGH.has(key),
      get: (_t, key) => (typeof key === 'string' ? this.lookup(key) : undefined),
      set: (_t, key, value) => {
        if (typeof key === 'string') this.assign(key, value);
        return true;
      },
      deleteProperty: (_t, key) => (typeof key === 'string' ? this.store.delete(key) : true),
    });

    const usable = sources.filter((s) => {
      try {
        // Syntax check only.
        new Function(preprocess(s.code));
        return true;
      } catch (err) {
        this.errors.push(`${s.name}: ${(err as Error).message}`);
        return false;
      }
    });

    usable.forEach((s) => comEventNames(s.code, this.comEvents));
    for (const s of usable) {
      for (const m of s.code.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (!this.functionsLower.has(m[1].toLowerCase())) this.functionsLower.set(m[1].toLowerCase(), m[1]);
      }
    }
    const body = usable.map((s) => `// ---- ${s.name}\n${preprocess(s.code)}`).join('\n;\n');
    const factorySrc =
      'with (__scope) { return (function () {\n' + body + '\n;return function (__code) { return eval(__code); };\n})(); }';
    try {
      this.evaluator = new Function('__scope', factorySrc)(scope) as (code: string) => unknown;
    } catch (err) {
      // A runtime error at the top level of a script: keep going without it.
      this.errors.push(`script init: ${(err as Error).message}`);
      this.evaluator = new Function('__scope', 'with (__scope) { return function (__code) { return eval(__code); }; }')(scope) as (
        code: string,
      ) => unknown;
    }
  }

  /**
   * Runs a handler attribute (e.g. `JScript: player.controls.play();`). Errors are logged, not thrown.
   * `elementScope` (a restricted view of the element) makes the element's own properties
   * resolvable unqualified, as WMP does: `value_onchange="player.settings.volume = value"`.
   */
  run(code: string | undefined, context?: Record<string, unknown>, elementScope?: object): unknown {
    if (!code) return undefined;
    let src = comPropertyCalls(stripHandlerPrefix(code));
    if (!src.trim()) return undefined;
    const ctx: Record<string, unknown> = { ...context };
    if (elementScope) {
      ctx.__thisEl = elementScope;
      src = `with (__thisEl) {\n${src}\n}`;
    }
    const saved = new Map<string, unknown>();
    for (const [k, v] of Object.entries(ctx)) {
      saved.set(k, this.host.get(k));
      this.define(k, v);
    }
    try {
      return this.evaluator(src);
    } catch (err) {
      console.warn('[wmp script]', (err as Error).message, '\n  in:', src);
      return undefined;
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) this.host.delete(k);
        else this.host.set(k, v);
      }
    }
  }

  /**
   * Evaluates an expression; throws on error (bindings decide what to do).
   * With `elementScope`, the element's own properties resolve unqualified, as in handlers:
   * Classic.wmz's `height="jscript:view.height - top"` means the subview's own top.
   */
  evaluate(expr: string, elementScope?: object): unknown {
    // Skins often end expressions with ';' (left="jscript:eq1.left+15;").
    const e = comPropertyCalls(stripPrefix(expr)).trim().replace(/;+$/, '');
    const scoped = (src: string) => (elementScope ? `with (__thisEl) {\n${src}\n}` : src);
    const saved = this.host.get('__thisEl');
    if (elementScope) this.define('__thisEl', elementScope);
    try {
      try {
        return this.evaluator(scoped(`(${e}\n)`));
      } catch (err) {
        // Not a single expression (e.g. "a; b"): evaluate as statements, keep the last value.
        if (err instanceof SyntaxError) return this.evaluator(scoped(e));
        throw err;
      }
    } finally {
      if (elementScope) {
        if (saved === undefined) this.host.delete('__thisEl');
        else this.host.set('__thisEl', saved);
      }
    }
  }

  /** Assigns to an expression such as `player.settings.volume`. */
  assignTo(expr: string, value: unknown): void {
    this.define('__bindValue', value);
    try {
      this.evaluator(`${stripPrefix(expr)} = __bindValue`);
    } catch (err) {
      console.warn('[wmp script] cannot assign', expr, err);
    }
  }

  /** Fires a `function object::event()` style handler, if the skin declared one. */
  fireComEvent(object: string, event: string, ...args: unknown[]): void {
    const fn = this.comEvents.get(`${object}.${event}`.toLowerCase());
    if (fn) this.callIfDefined(fn, ...args);
  }

  /** Calls a global function declared by the skin's scripts, if present. */
  callIfDefined(name: string, ...args: unknown[]): void {
    let fn: unknown;
    try {
      fn = this.evaluator(`typeof ${name} === 'function' ? ${name} : undefined`);
    } catch {
      return;
    }
    if (typeof fn === 'function') {
      try {
        fn(...args);
      } catch (err) {
        console.warn(`[wmp script] ${name}() failed`, err);
      }
    }
  }
}

export function stripPrefix(code: string): string {
  return code.replace(/^\s*(?:jscript|javascript)\s*:/i, '');
}

/** Handler code is sometimes written with a (meaningless) wmpprop: prefix too. */
function stripHandlerPrefix(code: string): string {
  return code.replace(/^\s*(?:jscript|javascript|wmpprop)\s*:/i, '');
}

const COM_EVENT = /function\s+([A-Za-z_$][\w$]*)::([A-Za-z_$][\w$]*)\s*\(/g;

/** Smooths over JScript-only syntax. */
function preprocess(code: string): string {
  // JScript COM event binding syntax: `function player::PlayStateChange(x) { … }`.
  // (Conditional compilation /*@cc_on … @*/ is left alone: it is just a comment to us.)
  return comPropertyCalls(code.replace(COM_EVENT, 'function __evt_$1_$2('));
}

/**
 * Through COM, JScript lets a property getter be invoked like a method:
 * `mediacenter.effectType()` reads the property. mediacenter only has properties, so
 * dropping the empty parentheses is exact.
 */
function comPropertyCalls(code: string): string {
  return code.replace(/\bmediacenter\.([A-Za-z_$][\w$]*)\s*\(\s*\)/gi, 'mediacenter.$1');
}

/** The same JScript→JS rewriting the host applies, for static syntax checks. */
export const preprocessForCheck = preprocess;

/** `object.event` (lower-cased) → generated function name, for `function obj::Event()` handlers. */
function comEventNames(code: string, out: Map<string, string>): void {
  for (const m of code.matchAll(COM_EVENT)) out.set(`${m[1]}.${m[2]}`.toLowerCase(), `__evt_${m[1]}_${m[2]}`);
}
