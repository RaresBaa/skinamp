import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';

/**
 * Linux/X11 window moves that the window manager doesn't pull back on screen.
 *
 * KWin keeps a window that its program moves (a plain ConfigureWindow, which is what Electron's
 * setPosition sends) inside the screen, so a skin dragged by its own code can't hang off an
 * edge: Ice's video window, with its empty drawer space below the art, stops well short of the
 * bottom. Moves requested the way pagers and taskbars do (_NET_MOVERESIZE_WINDOW, source
 * "tool") aren't limited. Electron has no API for that client message, so this speaks just
 * enough of the X11 protocol to send it: connect, intern one atom, SendEvent to the root.
 *
 * x11Move() returns false until the connection is up (and for good if it can't be made, or the
 * window manager doesn't list _NET_MOVERESIZE_WINDOW in _NET_SUPPORTED: with no window manager,
 * as in Xvfb, nobody would act on the message); the caller then moves the window the usual way.
 */

let sock: Socket | null = null;
let root = 0;
let atom = 0;
let failed = process.platform !== 'linux' || !process.env.DISPLAY;
let starting = false;

const pad4 = (n: number) => (4 - (n % 4)) % 4;

/** The MIT-MAGIC-COOKIE-1 for display `num` from the Xauthority file, if there is one. */
function cookie(num: string): Buffer | null {
  try {
    const f = readFileSync(process.env.XAUTHORITY || join(homedir(), '.Xauthority'));
    let o = 0;
    let fallback: Buffer | null = null;
    const field = () => {
      const len = f.readUInt16BE(o);
      const v = f.subarray(o + 2, o + 2 + len);
      o += 2 + len;
      return v;
    };
    while (o + 2 <= f.length) {
      o += 2; // family
      field(); // address
      const n = field().toString();
      const name = field().toString();
      const data = field();
      if (name !== 'MIT-MAGIC-COOKIE-1') continue;
      if (n === num) return Buffer.from(data);
      if (!n) fallback ??= Buffer.from(data);
    }
    return fallback;
  } catch {
    return null;
  }
}

function start(): void {
  if (starting || failed) return;
  starting = true;
  const m = /^[^:]*:(\d+)/.exec(process.env.DISPLAY ?? '');
  if (!m) {
    failed = true;
    return;
  }
  const s = connect(`/tmp/.X11-unix/X${m[1]}`);
  const auth = cookie(m[1]);
  const name = auth ? Buffer.from('MIT-MAGIC-COOKIE-1') : Buffer.alloc(0);
  const data = auth ?? Buffer.alloc(0);
  const setup = Buffer.alloc(12 + name.length + pad4(name.length) + data.length + pad4(data.length));
  setup.write('l', 0); // little-endian
  setup.writeUInt16LE(11, 2);
  setup.writeUInt16LE(name.length, 6);
  setup.writeUInt16LE(data.length, 8);
  name.copy(setup, 12);
  data.copy(setup, 12 + name.length + pad4(name.length));

  let buf = Buffer.alloc(0);
  let stage: 'setup' | 'atom' | 'supported' | 'check' | 'ready' = 'setup';
  let supportedAtom = 0;
  const internAtom = (name: string) => {
    const an = Buffer.from(name);
    const req = Buffer.alloc(8 + an.length + pad4(an.length));
    req[0] = 16; // InternAtom
    req.writeUInt16LE(req.length / 4, 2);
    req.writeUInt16LE(an.length, 4);
    an.copy(req, 8);
    s.write(req);
  };
  /** The next complete reply (32 bytes + its extra length), or null until it has all arrived. */
  const reply = (): Buffer | null => {
    if (buf.length < 32) return null;
    const total = 32 + (buf[0] === 1 ? buf.readUInt32LE(4) * 4 : 0);
    if (buf.length < total) return null;
    const r = buf.subarray(0, total);
    buf = buf.subarray(total);
    return r;
  };
  const fail = () => {
    failed = true;
    sock = null;
    s.destroy();
  };
  s.on('error', fail);
  s.on('close', () => {
    sock = null;
    if (stage !== 'ready') failed = true;
  });
  s.on('data', (chunk) => {
    if (stage === 'ready') return; // only X errors can arrive now; nothing to do with them
    buf = Buffer.concat([buf, chunk]);
    if (stage === 'setup') {
      if (buf.length < 8) return;
      if (buf[0] !== 1) return fail();
      const total = 8 + buf.readUInt16LE(6) * 4;
      if (buf.length < total) return;
      const vendorLen = buf.readUInt16LE(8 + 16);
      const formats = buf[8 + 21];
      root = buf.readUInt32LE(8 + 32 + vendorLen + pad4(vendorLen) + 8 * formats);
      buf = buf.subarray(total);
      stage = 'atom';
      internAtom('_NET_MOVERESIZE_WINDOW');
      internAtom('_NET_SUPPORTED');
    }
    if (stage === 'atom') {
      const r = reply();
      if (!r) return;
      if (r[0] !== 1) return fail();
      atom = r.readUInt32LE(8);
      if (!atom) return fail();
      stage = 'supported';
    }
    if (stage === 'supported') {
      const r = reply();
      if (!r) return;
      if (r[0] !== 1) return fail();
      supportedAtom = r.readUInt32LE(8);
      if (!supportedAtom) return fail();
      stage = 'check';
      // Only a window manager that says it handles _NET_MOVERESIZE_WINDOW will act on it; with
      // none (Xvfb) or one without EWMH the message would be lost and the window never move.
      const req = Buffer.alloc(24);
      req[0] = 20; // GetProperty
      req.writeUInt16LE(6, 2);
      req.writeUInt32LE(root, 4);
      req.writeUInt32LE(supportedAtom, 8);
      req.writeUInt32LE(4, 12); // ATOM
      req.writeUInt32LE(0, 16);
      req.writeUInt32LE(4096, 20);
      s.write(req);
    }
    if (stage === 'check') {
      const r = reply();
      if (!r) return;
      if (r[0] !== 1 || r[1] !== 32) return fail();
      const n = r.readUInt32LE(16);
      let found = false;
      for (let i = 0; i < n && 32 + i * 4 + 4 <= r.length; i++) if (r.readUInt32LE(32 + i * 4) === atom) found = true;
      if (!found) return fail();
      stage = 'ready';
      sock = s;
    }
  });
  s.write(setup);
}

/** Moves `bw` to (x, y) in DIPs (`scale` = the display's scale factor). False: not done. */
export function x11Move(bw: BrowserWindow, x: number, y: number, scale = 1): boolean {
  if (failed) return false;
  if (!sock) {
    start();
    return false;
  }
  const xid = bw.getNativeWindowHandle();
  if (xid.length < 4) return false;
  const req = Buffer.alloc(44);
  req[0] = 25; // SendEvent
  req.writeUInt16LE(11, 2);
  req.writeUInt32LE(root, 4);
  req.writeUInt32LE((1 << 19) | (1 << 20), 8); // SubstructureNotify | SubstructureRedirect
  const ev = 12;
  req[ev] = 33; // ClientMessage
  req[ev + 1] = 32; // format
  req.writeUInt32LE(xid.readUInt32LE(0), ev + 4);
  req.writeUInt32LE(atom, ev + 8);
  // Static gravity (10), x and y given, source indication 2 (a tool, not the app itself).
  req.writeUInt32LE(10 | (1 << 8) | (1 << 9) | (2 << 12), ev + 12);
  req.writeInt32LE(Math.round(x * scale), ev + 16);
  req.writeInt32LE(Math.round(y * scale), ev + 20);
  sock.write(req);
  return true;
}
