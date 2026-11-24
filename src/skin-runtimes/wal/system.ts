// The non-visual MAKI classes: System (one per running script), Timer, List, Map, PopupMenu,
// Region, and the configuration objects. Method names are `m_<lower-case MAKI name>`.
import { bitmap, dispatch, formatTime, num, pixels, sk, state, uiHooks, warnOnce } from './ctx';
import { Region } from './region';
import type { Group } from './gui';
import { songInfo } from './gui';
import { findContainer, runAction } from './actions';
import { docs } from './windows';

// ───── input tracking (mouse position, keys held) ─────

let mouseX = 0;
let mouseY = 0;
/** The document the last mouse event happened in (menus open there). */
export let lastDoc: Document = document;
const keys = new Set<number>();
export function trackInput(d: Document): void {
  d.addEventListener('mousemove', (e) => {
    mouseX = e.screenX;
    mouseY = e.screenY;
    lastDoc = d;
  }, true);
  d.addEventListener('mousedown', (e) => {
    mouseX = e.screenX;
    mouseY = e.screenY;
    lastDoc = d;
  }, true);
  d.addEventListener('keydown', (e) => keys.add(e.keyCode), true);
  d.addEventListener('keyup', (e) => keys.delete(e.keyCode), true);
  d.defaultView?.addEventListener('blur', () => keys.clear());
}

// ───── VU meters (from the oscilloscope feed, started when a script first asks) ─────

let vu = [0, 0];
let vuOn = false;
function vuLevel(ch: 0 | 1): number {
  if (!vuOn) {
    vuOn = true;
    sk.waveform(64, (samples) => {
      let peak = 0;
      for (const v of samples) peak = Math.max(peak, Math.abs(v));
      const level = Math.min(255, Math.round(peak * 255));
      vu = [level, level];
    });
  }
  return state()?.playState === 'playing' ? vu[ch] : 0;
}

// ───── stored values ─────

const PRIV = 'wal:priv:';
const privKey = (section: string, item: string) => `${PRIV}${String(section).toLowerCase()}:${String(item).toLowerCase()}`;

const EQ_DB = 14;
export const eqToMaki = (db: number) => Math.round((db / EQ_DB) * 127);
export const makiToEq = (v: number) => Math.max(-EQ_DB, Math.min(EQ_DB, (v / 127) * EQ_DB));

/** Builder hooks the runtime fills in (to avoid an import cycle). */
export const hooks: {
  newGroup: (id: string) => Group | null;
} = { newGroup: () => null };

export class SystemObj {
  constructor(
    readonly group: Group | null,
    readonly param: string,
  ) {}

  m_getscriptgroup() { return this.group; }
  m_getparam() { return this.param; }
  m_getcontainer(id: string) { return findContainer(id) ?? null; }
  m_newdynamiccontainer() { return null; }
  m_newgroup(id: string) { return hooks.newGroup(id); }
  m_newgroupaslayout(id: string) { return hooks.newGroup(id); }
  m_getnumcontainers() { return 0; }
  m_enumcontainer() { return null; }

  // strings
  m_gettoken(str: string, sep: string, n: number) { return sep ? String(str).split(sep)[n] ?? '' : n === 0 ? str : ''; }
  m_strlen(s: string) { return String(s).length; }
  m_strleft(s: string, n: number) { return String(s).slice(0, Math.max(0, n)); }
  m_strright(s: string, n: number) { return n > 0 ? String(s).slice(-n) : ''; }
  m_strmid(s: string, start: number, len: number) { return String(s).substr(Math.max(0, start), Math.max(0, len)); }
  m_strsearch(s: string, sub: string) { return String(s).indexOf(String(sub)); }
  m_strupper(s: string) { return String(s).toUpperCase(); }
  m_strlower(s: string) { return String(s).toLowerCase(); }
  m_integertostring(v: number) { return String(Math.trunc(v)); }
  m_stringtointeger(s: string) { return parseInt(String(s), 10) || 0; }
  m_floattostring(v: number, digits: number) { return Number(v).toFixed(Math.max(0, Math.min(20, digits))); }
  m_stringtofloat(s: string) { return parseFloat(String(s)) || 0; }
  m_integertotime(ms: number) { return formatTime(ms / 1000); }
  m_integertolongtime(ms: number) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }
  m_datetotime(d: number) { return new Date(d * 1000).toLocaleTimeString(); }
  m_datetolongtime(d: number) { return new Date(d * 1000).toLocaleTimeString(); }
  m_formatdate(d: number) { return new Date(d * 1000).toLocaleDateString(); }
  m_formatlongdate(d: number) { return new Date(d * 1000).toLocaleDateString(undefined, { dateStyle: 'full' }); }
  m_getdate() { return Math.floor(Date.now() / 1000); }
  m_getdateyear(d: number) { return new Date(d * 1000).getFullYear() - 1900; }
  m_getdatemonth(d: number) { return new Date(d * 1000).getMonth(); }
  m_getdateday(d: number) { return new Date(d * 1000).getDate(); }
  m_getdatedow(d: number) { return new Date(d * 1000).getDay(); }
  m_getdatedoy(d: number) {
    const t = new Date(d * 1000);
    return Math.floor((t.getTime() - new Date(t.getFullYear(), 0, 1).getTime()) / 86400000);
  }
  m_getdatehour(d: number) { return new Date(d * 1000).getHours(); }
  m_getdatemin(d: number) { return new Date(d * 1000).getMinutes(); }
  m_getdatesec(d: number) { return new Date(d * 1000).getSeconds(); }
  m_getdatedst() { return 0; }
  m_gettimeofday() {
    const n = new Date();
    return n.getTime() - new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  }
  m_removepath(s: string) { return String(s).split(/[\\/]/).pop() ?? ''; }
  m_getpath(s: string) {
    const p = String(s);
    const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
    return i >= 0 ? p.slice(0, i + 1) : '';
  }
  m_getextension(s: string) {
    const m = /\.([^.\\/]*)$/.exec(String(s));
    return m ? m[1] : '';
  }
  m_urlencode(s: string) { return encodeURIComponent(String(s)); }
  m_urldecode(s: string) {
    try {
      return decodeURIComponent(String(s));
    } catch {
      return String(s);
    }
  }
  m_parseatf(s: string) { return String(s); }
  m_translate(s: string) { return String(s); }
  m_getstring(_table: string, id: number) { return String(id); }
  m_getlanguageid() { return 'en-US'; }
  m_selectfile() { return ''; }
  m_selectfolder() { return ''; }

  // maths
  m_random(n: number) { return n > 0 ? Math.floor(Math.random() * n) : 0; }
  m_sin(v: number) { return Math.sin(v); }
  m_cos(v: number) { return Math.cos(v); }
  m_tan(v: number) { return Math.tan(v); }
  m_asin(v: number) { return Math.asin(v); }
  m_acos(v: number) { return Math.acos(v); }
  m_atan(v: number) { return Math.atan(v); }
  m_atan2(y: number, x: number) { return Math.atan2(y, x); }
  m_pow(a: number, b: number) { return Math.pow(a, b); }
  m_sqr(v: number) { return v * v; }
  m_sqrt(v: number) { return Math.sqrt(v); }
  m_log10(v: number) { return Math.log10(v); }
  m_ln(v: number) { return Math.log(v); }
  m_frac(v: number) { return v - Math.trunc(v); }
  m_integer(v: number) { return Math.trunc(v); }
  m_round(v: number) { return Math.round(v); }

  // stored values
  m_setprivateint(section: string, item: string, v: number) { sk.storage.set(privKey(section, item), String(Math.trunc(v))); }
  m_getprivateint(section: string, item: string, d: number) {
    const v = sk.storage.get(privKey(section, item));
    return v == null ? d : parseInt(v, 10) || 0;
  }
  m_setprivatestring(section: string, item: string, v: string) { sk.storage.set(privKey(section, item), String(v)); }
  m_getprivatestring(section: string, item: string, d: string) { return sk.storage.get(privKey(section, item)) ?? d; }
  m_setpublicint(item: string, v: number) { this.m_setprivateint('#public', item, v); }
  m_getpublicint(item: string, d: number) { return this.m_getprivateint('#public', item, d); }
  m_setpublicstring(item: string, v: string) { this.m_setprivatestring('#public', item, v); }
  m_getpublicstring(item: string, d: string) { return this.m_getprivatestring('#public', item, d); }

  // the player
  m_getstatus() {
    const p = state()?.playState;
    return p === 'playing' || p === 'buffering' ? 1 : p === 'paused' ? -1 : 0;
  }
  m_play() { sk.player.play(); }
  m_stop() { sk.player.stop(); }
  m_pause() { sk.player.pause(); }
  m_next() { sk.player.next(); }
  m_previous() { sk.player.previous(); }
  m_eject() { sk.player.openFiles(); }
  m_getposition() { return Math.round((state()?.position ?? 0) * 1000); }
  m_seekto(ms: number) { sk.player.seek(Math.max(0, ms / 1000)); }
  m_getvolume() { return Math.round((state()?.volume ?? 0) * 255); }
  m_setvolume(v: number) { sk.player.setVolume(Math.max(0, Math.min(1, v / 255))); }
  m_getleftvumeter() { return vuLevel(0); }
  m_getrightvumeter() { return vuLevel(1); }
  m_getplayitemlength() { return Math.round((state()?.track?.duration || state()?.duration || 0) * 1000); }
  m_getplayitemstring() {
    const t = state()?.track;
    return t ? [t.artist, t.title].filter(Boolean).join(' - ') || t.fileName || t.url : '';
  }
  m_getplayitemdisplaytitle() { return this.m_getplayitemstring(); }
  m_getplayitemmetadatastring(name: string) {
    const t = state()?.track;
    if (!t) return '';
    switch (String(name).toLowerCase()) {
      case 'title': return t.title;
      case 'artist': return t.artist;
      case 'album': return t.album;
      case 'length': return String(Math.round(t.duration * 1000));
      case 'bitrate': return t.bitrate ? String(t.bitrate) : '';
      case 'samplerate': return t.sampleRate ? String(t.sampleRate) : '';
      default: return '';
    }
  }
  m_getmetadatastring() { return ''; }
  m_getextfamily() { return 'Audio'; }
  m_getdecodername() { return ''; }
  m_getsonginfotext() { return songInfo(); }
  m_getsonginfotexttranslated() { return songInfo(); }
  m_getplaylistlength() { return state()?.playlist.length ?? 0; }
  m_getplaylistindex() { return state()?.index ?? -1; }
  m_isvideo() { return state()?.video ? 1 : 0; }
  m_isvideofullscreen() { return !!state()?.fullscreen; }
  m_getidealvideowidth() { return state()?.video?.width ?? 320; }
  m_getidealvideoheight() { return state()?.video?.height ?? 240; }
  m_geteq() { return state()?.eq.enabled ? 1 : 0; }
  m_seteq(on: number) { sk.player.setEqEnabled(!!on); }
  m_geteqband(band: number) { return eqToMaki(state()?.eq.gains[band] ?? 0); }
  m_seteqband(band: number, v: number) { if (band >= 0 && band < 10) sk.player.setEqGain(band, makiToEq(v)); }
  m_geteqpreamp() { return eqToMaki(state()?.eq.preamp ?? 0); }
  m_seteqpreamp(v: number) { sk.player.setEqPreamp(makiToEq(v)); }
  m_getbalance() { return Math.round((state()?.balance ?? 0) * 127); }
  m_setbalance(v: number) { sk.player.setBalance(Math.max(-1, Math.min(1, v / 127))); }
  m_getskinname() { return window.WAL.name; }
  m_getruntimeversion() { return 5.666; }
  m_getwinampversion() { return '5.666'; }
  m_getbuildnumber() { return 3516; }
  m_isappactive() { return document.hasFocus(); }
  m_isminimized() { return false; }
  m_minimizeapplication() { sk.window.minimize(); }
  m_restoreapplication() {}
  m_activateapplication() {}
  m_getcurappleft() { return window.screenX; }
  m_getcurapptop() { return window.screenY; }
  m_getcurappwidth() { return window.innerWidth; }
  m_getcurappheight() { return window.innerHeight; }
  m_getviewportwidth() { return screen.availWidth; }
  m_getviewportheight() { return screen.availHeight; }
  m_getviewportleft() { return (screen as Screen & { availLeft?: number }).availLeft ?? 0; }
  m_getviewporttop() { return (screen as Screen & { availTop?: number }).availTop ?? 0; }
  m_getviewportwidthfromguiobject() { return screen.availWidth; }
  m_getviewportheightfromguiobject() { return screen.availHeight; }
  m_getviewportleftfromguiobject() { return this.m_getviewportleft(); }
  m_getviewporttopfromguiobject() { return this.m_getviewporttop(); }
  m_getviewportwidthfrompoint() { return screen.availWidth; }
  m_getviewportheightfrompoint() { return screen.availHeight; }
  m_getviewportleftfrompoint() { return this.m_getviewportleft(); }
  m_getviewporttopfrompoint() { return this.m_getviewporttop(); }
  m_getmonitorwidth() { return screen.width; }
  m_getmonitorheight() { return screen.height; }
  m_getmouseposx() { return mouseX; }
  m_getmouseposy() { return mouseY; }
  m_iskeydown(vk: number) { return keys.has(vk) ? 1 : 0; }
  m_isdesktopalphaavailable() { return true; }
  m_istransparencyavailable() { return true; }
  m_isobjectvalid(o: unknown) { return o != null; }
  m_lockui() {}
  m_unlockui() {}
  m_debugstring(s: string) { console.debug(`[wal script] ${s}`); }
  m_messagebox(msg: string, title: string) {
    console.warn(`[wal] ${title}: ${msg}`);
    return 0;
  }
  m_navigateurl() {}
  m_navigateurlbrowser() {}
  m_ddesend() {}
  m_systemmenu() { if (!uiHooks.openMenu('main', null)) sk.window.menu(); }
  m_windowmenu() { if (!uiHooks.openMenu('windows', null)) sk.window.menu(); }
  m_triggeraction(o: Group | null, action: string, param: string) { runAction(String(action), String(param), '', o); }
  m_showwindow(guid: string) {
    const c = findContainer(guid);
    if (c) c.show();
    return null;
  }
  m_hidewindow(guid: string) { findContainer(guid)?.hide(); }
  m_hidenamedwindow(guid: string) { findContainer(guid)?.hide(); }
  m_isnamedwindowvisible(guid: string) { return !!findContainer(guid)?.visible; }
  m_setmenutransparency() {}
  m_getalbumart() { return 0; }
  m_onscriptloaded() {}
  m_getversion() { return '5.666'; }
}

// ───── Timer ─────

export class Timer {
  delay = 1000;
  private id = 0;
  private skipped = 0;
  m_setdelay(ms: number) {
    this.delay = Math.max(10, ms);
    if (this.id) {
      this.m_stop();
      this.m_start();
    }
  }
  m_getdelay() { return this.delay; }
  m_start() {
    if (this.id) return;
    this.id = window.setInterval(() => dispatch(this, 'ontimer'), this.delay);
  }
  m_stop() {
    clearInterval(this.id);
    this.id = 0;
  }
  m_isrunning() { return this.id !== 0; }
  m_getskipped() { return this.skipped; }
  m_getclassname() { return 'Timer'; }
  destroy() { this.m_stop(); }
}

// ───── List / BitList ─────

export class List {
  items: unknown[] = [];
  m_additem(o: unknown) { this.items.push(o); }
  m_removeitem(i: number) { this.items.splice(i, 1); }
  m_enumitem(i: number) { return this.items[i] ?? null; }
  m_getitem(i: number) { return this.items[i] ?? null; }
  m_finditem(o: unknown) { return this.items.indexOf(o); }
  m_finditem2(o: unknown, start: number) { return this.items.indexOf(o, start); }
  m_getnumitems() { return this.items.length; }
  m_removeall() { this.items = []; }
  m_getclassname() { return 'List'; }
}

export class BitList {
  bits: boolean[] = [];
  m_getitem(i: number) { return !!this.bits[i]; }
  m_setitem(i: number, v: boolean) { this.bits[i] = !!v; }
  m_setsize(n: number) { this.bits.length = Math.max(0, n); }
  m_getsize() { return this.bits.length; }
  m_getclassname() { return 'BitList'; }
}

// ───── Map: a bitmap read as values (brightness) ─────

export class MakiMap {
  private bmpId = '';
  m_loadmap(id: string) { this.bmpId = String(id); }
  /** The map's pixels (for regions). */
  pixelData(): ImageData | null {
    const b = bitmap(this.bmpId);
    return b ? pixels(b) : null;
  }
  private px(x: number, y: number): [number, number, number, number] | null {
    const b = bitmap(this.bmpId);
    if (!b) return null;
    const d = pixels(b);
    if (!d || x < 0 || y < 0 || x >= d.width || y >= d.height) return null;
    const i = (Math.floor(y) * d.width + Math.floor(x)) * 4;
    return [d.data[i], d.data[i + 1], d.data[i + 2], d.data[i + 3]];
  }
  m_getvalue(x: number, y: number) {
    const p = this.px(x, y);
    return p ? Math.max(p[0], p[1], p[2]) : 0;
  }
  m_getargbvalue(x: number, y: number, channel: number) {
    const p = this.px(x, y);
    if (!p) return 0;
    return channel === 0 ? p[2] : channel === 1 ? p[1] : channel === 2 ? p[0] : p[3];
  }
  m_inregion(x: number, y: number) {
    const p = this.px(x, y);
    return !!p && p[3] > 0;
  }
  m_getwidth() { return bitmap(this.bmpId)?.w ?? 0; }
  m_getheight() { return bitmap(this.bmpId)?.h ?? 0; }
  m_getregion() { return new Region().fromValues(this.pixelData(), 0, false); }
  m_getclassname() { return 'Map'; }
}

export { Region };

// ───── PopupMenu ─────

type MenuItem = { kind: 'cmd'; text: string; id: number; checked: boolean; disabled: boolean } | { kind: 'sep' } | { kind: 'sub'; text: string; menu: PopupMenu };

export class PopupMenu {
  items: MenuItem[] = [];
  m_addcommand(text: string, id: number, checked: boolean, disabled: boolean) {
    this.items.push({ kind: 'cmd', text: String(text), id, checked: !!checked, disabled: !!disabled });
  }
  m_addseparator() { this.items.push({ kind: 'sep' }); }
  m_addsubmenu(menu: PopupMenu, text: string) { if (menu) this.items.push({ kind: 'sub', text: String(text), menu }); }
  m_checkcommand(id: number, on: boolean) {
    for (const it of this.items) if (it.kind === 'cmd' && it.id === id) it.checked = !!on;
  }
  m_disablecommand(id: number, off: boolean) {
    for (const it of this.items) if (it.kind === 'cmd' && it.id === id) it.disabled = !!off;
  }
  m_getnumcommands() { return this.items.length; }
  m_popatmouse() { return showMenu(this, null); }
  m_popatxy(x: number, y: number) { return showMenu(this, [x, y]); }
  m_getclassname() { return 'PopupMenu'; }
}

/** Shows a menu where the mouse is (or at screen x, y); resolves with the chosen id, or -1. */
export function showMenu(menu: PopupMenu, at: [number, number] | null): Promise<number> {
  return typeof sk.window.open === 'function' ? showMenuWindows(menu, at ?? [mouseX, mouseY]) : showMenuInPage(menu, at);
}

/** Fills a menu box with the items; `pick` gets a command, `sub` a submenu row hovered. */
function fillMenu(d: Document, box: HTMLElement, m: PopupMenu, pick: (id: number) => void, sub: (m: PopupMenu, row: HTMLElement) => void, leave: () => void): void {
  box.className = 'wal-menu';
  for (const it of m.items) {
    if (it.kind === 'sep') {
      box.appendChild(d.createElement('hr'));
      continue;
    }
    const row = d.createElement('div');
    menuLabel(d, row, it.text, it.kind === 'sub');
    if (it.kind === 'cmd') {
      if (it.checked) row.classList.add('checked');
      if (it.disabled) row.classList.add('disabled');
      else row.addEventListener('click', () => pick(it.id));
      row.addEventListener('mouseenter', leave);
    } else row.addEventListener('mouseenter', () => sub(it.menu, row));
    box.appendChild(row);
  }
}

/** A menu row's text ("&Play" marks the access key) and its shortcut after a tab, on the right. */
function menuLabel(d: Document, row: HTMLElement, text: string, sub: boolean): void {
  const [label, key] = text.replace(/&(.)/g, '$1').split('\t');
  row.textContent = label + (sub ? '  ▸' : '');
  if (key) {
    const k = d.createElement('span');
    k.className = 'key';
    k.textContent = key;
    row.appendChild(k);
  }
}

/**
 * The menu in windows of its own at the mouse (a skin's windows can be too small for it): one
 * window per open level. Choosing, Escape, or the menu losing the focus closes it.
 */
function showMenuWindows(menu: PopupMenu, [sx, sy]: [number, number]): Promise<number> {
  return new Promise((resolve) => {
    const open: { name: string; win: Window }[] = [];
    let done = false;
    const finish = (id: number) => {
      if (done) return;
      done = true;
      for (const o of open) sk.window.closeWindow(o.name);
      docs.forEach((d) => d.removeEventListener('mousedown', outside, true));
      resolve(id);
    };
    const outside = () => finish(-1);
    const closeFrom = (level: number) => {
      while (open.length > level) sk.window.closeWindow(open.pop()!.name);
    };
    const build = (m: PopupMenu, x: number, y: number, level: number) => {
      closeFrom(level);
      const name = `walmenu${level}`;
      const win = sk.window.open(name, { x, y, width: 4, height: 4 }, 'Menu');
      if (!win) return finish(-1);
      open.push({ name, win });
      const d = win.document;
      d.body.textContent = '';
      d.body.style.margin = '0';
      const box = d.createElement('div');
      fillMenu(
        d, box, m, finish,
        (subMenu, row) => build(subMenu, x + box.offsetWidth - 2, y + row.offsetTop - 3, level + 1),
        () => closeFrom(level + 1),
      );
      box.style.position = 'absolute';
      box.style.left = '0';
      box.style.top = '0';
      d.body.appendChild(box);
      const w = Math.ceil(box.offsetWidth);
      const h = Math.ceil(box.offsetHeight);
      const scr = screen as Screen & { availLeft?: number; availTop?: number };
      const right = (scr.availLeft ?? 0) + scr.availWidth;
      const bottom = (scr.availTop ?? 0) + scr.availHeight;
      sk.window.setBounds(name, Math.max(scr.availLeft ?? 0, Math.min(x, right - w)), Math.max(scr.availTop ?? 0, Math.min(y, bottom - h)), w, h);
      d.addEventListener('keydown', (e) => e.key === 'Escape' && finish(-1));
      // Clicking anywhere else closes it: in the skin's windows by the mousedown below; in another
      // app by the menu losing the focus, once the mouse has been in it (a menu that never had the
      // focus has nothing to lose).
      let used = false;
      d.addEventListener('mousemove', () => (used = true));
      win.addEventListener('blur', () => setTimeout(() => {
        if (used && !open.some((o) => !o.win.closed && o.win.document.hasFocus())) finish(-1);
      }, 150));
      win.focus();
    };
    build(menu, Math.round(sx), Math.round(sy), 0);
    setTimeout(() => docs.forEach((d) => d.addEventListener('mousedown', outside, true)));
  });
}

/** Without windows of its own (other hosts): the menu inside the window the mouse is in. */
function showMenuInPage(menu: PopupMenu, at: [number, number] | null): Promise<number> {
  const doc = docs.has(lastDoc) ? lastDoc : document;
  const view = doc.defaultView ?? window;
  return new Promise((resolve) => {
    const open: HTMLElement[] = [];
    let done = false;
    const finish = (id: number) => {
      if (done) return;
      done = true;
      open.forEach((m) => m.remove());
      doc.removeEventListener('mousedown', outside, true);
      doc.removeEventListener('keydown', esc, true);
      resolve(id);
    };
    const outside = (e: Event) => {
      if (!open.some((m) => m.contains(e.target as Node))) finish(-1);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') finish(-1);
    };
    const build = (m: PopupMenu, x: number, y: number, level: number) => {
      while (open.length > level) open.pop()!.remove();
      const box = doc.createElement('div');
      box.className = 'wal-menu';
      for (const it of m.items) {
        if (it.kind === 'sep') {
          box.appendChild(doc.createElement('hr'));
          continue;
        }
        const row = doc.createElement('div');
        menuLabel(doc, row, it.text, it.kind === 'sub');
        if (it.kind === 'cmd') {
          if (it.checked) row.classList.add('checked');
          if (it.disabled) row.classList.add('disabled');
          else row.addEventListener('click', () => finish(it.id));
          row.addEventListener('mouseenter', () => { while (open.length > level + 1) open.pop()!.remove(); });
        } else {
          row.addEventListener('mouseenter', () => {
            const r = row.getBoundingClientRect();
            build(it.menu, r.right - 2, r.top - 3, level + 1);
          });
        }
        box.appendChild(row);
      }
      doc.body.appendChild(box);
      // Keep it inside the window (the skin's windows are small; the menu may be clipped).
      const W = view.innerWidth;
      const H = view.innerHeight;
      const r = box.getBoundingClientRect();
      box.style.left = `${Math.max(0, Math.min(x, W - r.width))}px`;
      box.style.top = `${Math.max(0, Math.min(y, H - r.height))}px`;
      open.push(box);
    };
    const [x, y] = at ? [at[0] - view.screenX, at[1] - view.screenY] : [mouseX - view.screenX, mouseY - view.screenY];
    build(menu, x, y, 0);
    setTimeout(() => {
      doc.addEventListener('mousedown', outside, true);
      doc.addEventListener('keydown', esc, true);
    });
  });
}

// ───── configuration ─────

/** Winamp's own settings that skins read (shuffle, repeat…), mapped to the player's. */
function playerSetting(name: string): { get: () => string; set: (v: string) => void } | null {
  const st = () => state();
  switch (name.toLowerCase()) {
    case 'shuffle':
      return { get: () => (st()?.shuffle ? '1' : '0'), set: (v) => sk.player.setShuffle(v !== '0' && v !== '') };
    case 'repeat':
      return {
        get: () => (st()?.repeatOne ? '-1' : st()?.repeat ? '1' : '0'),
        set: (v) => {
          sk.player.setRepeatOne(v === '-1' || v === '2');
          sk.player.setRepeat(v === '1');
        },
      };
    default:
      return null;
  }
}

export const configAttributes: ConfigAttribute[] = [];

export class ConfigAttribute {
  constructor(readonly item: string, readonly name: string, private value: string) {
    const stored = sk.storage.get(this.key());
    if (stored != null) this.value = stored;
    // MilkDrop changes presets by itself unless told not to.
    else if (this.isVisRandom() && this.value === '') this.value = '1';
    configAttributes.push(this);
    this.applyVis();
  }
  private isVisRandom(): boolean {
    return this.item.replace(/[{}]/g, '').toLowerCase() === '0000000a-000c-0010-ff7b-01014263450c' && this.name.toLowerCase() === 'random';
  }
  /** The visualizer's Random setting turns MilkDrop's automatic preset changes on or off. */
  private applyVis(): void {
    if (this.isVisRandom()) sk.milkdrop?.setRandom(this.value !== '0' && this.value !== '');
  }
  private key() { return `wal:cfg:${this.item.toLowerCase()}:${this.name.toLowerCase()}`; }
  get(): string {
    return playerSetting(this.name)?.get() ?? this.value;
  }
  set(v: string): void {
    const s = playerSetting(this.name);
    if (s) s.set(v);
    else {
      this.value = v;
      sk.storage.set(this.key(), v);
      this.applyVis();
    }
    this.changed();
  }
  changed(): void {
    dispatch(this, 'ondatachanged');
  }
  m_getdata() { return this.get(); }
  m_setdata(v: string) { this.set(String(v)); }
  m_getattributename() { return this.name; }
  m_getparentitem() { return configItem(this.item); }
  m_getclassname() { return 'ConfigAttribute'; }
}

const items = new Map<string, ConfigItem>();
export function configItem(name: string): ConfigItem {
  const k = String(name).toLowerCase();
  let it = items.get(k);
  if (!it) {
    it = new ConfigItem(String(name));
    items.set(k, it);
  }
  return it;
}

export class ConfigItem {
  attrs = new Map<string, ConfigAttribute>();
  constructor(readonly name: string) {}
  attr(name: string, def = ''): ConfigAttribute {
    const k = name.toLowerCase();
    let a = this.attrs.get(k);
    if (!a) {
      a = new ConfigAttribute(this.name, name, def);
      this.attrs.set(k, a);
    }
    return a;
  }
  m_getattribute(name: string) { return this.attr(String(name)); }
  m_newattribute(name: string, def: string) { return this.attr(String(name), String(def)); }
  m_getguid() { return this.name; }
  m_getname() { return this.name; }
  m_getclassname() { return 'ConfigItem'; }
}

export class Config {
  m_getitem(name: string) { return configItem(name); }
  m_getitembyguid(guid: string) { return configItem(guid); }
  m_newitem(name: string) { return configItem(name); }
  m_getclassname() { return 'Config'; }
}

/** cfgattrib="{guid};Name" on toggle buttons and sliders. */
export function cfgAttrib(spec: string): ConfigAttribute | null {
  const [guid, name] = String(spec).split(';');
  if (!guid || !name) return null;
  return configItem(guid).attr(name, '0');
}

export class WinampConfigGroup {
  constructor(readonly name: string) {}
  private store(item: string) { return `wal:wcfg:${this.name.toLowerCase()}:${String(item).toLowerCase()}`; }
  m_getint(item: string) {
    const s = playerSetting(String(item));
    if (s) return parseInt(s.get(), 10) || 0;
    return parseInt(sk.storage.get(this.store(item)) ?? '0', 10) || 0;
  }
  m_setint(item: string, v: number) {
    const s = playerSetting(String(item));
    if (s) s.set(String(v));
    else sk.storage.set(this.store(item), String(v));
  }
  m_getbool(item: string) { return this.m_getint(item) !== 0; }
  m_setbool(item: string, v: boolean) { this.m_setint(item, v ? 1 : 0); }
  m_getstring(item: string) { return sk.storage.get(this.store(item)) ?? ''; }
  m_setstring(item: string, v: string) { sk.storage.set(this.store(item), String(v)); }
  m_getclassname() { return 'WinampConfigGroup'; }
}

export class WinampConfig {
  m_getgroup(name: string) { return new WinampConfigGroup(String(name)); }
  m_getclassname() { return 'WinampConfig'; }
}

export class Application {
  m_getapplicationname() { return 'Skinamp'; }
  m_getversionstring() { return '5.666'; }
  m_getversionnumber() { return 5666; }
  m_getbuildnumber() { return 3516; }
  m_getguid() { return ''; }
  m_getmainthreadhandle() { return 0; }
  m_getapplicationpath() { return ''; }
  m_getsettingspath() { return ''; }
  m_getcommandline() { return ''; }
  m_shutdown() { sk.window.close(); }
  m_cancelshutdown() {}
  m_isshuttingdown() { return false; }
  m_getclassname() { return 'Application'; }
}

/** Playlist access (pldir.mi): enough for skins that show the current entry. */
export class PlEdit {
  m_getnumtracks() { return state()?.playlist.length ?? 0; }
  m_getcurrentindex() { return state()?.index ?? -1; }
  m_getnumselectedtracks() { return 0; }
  m_getnextselectedtrack() { return -1; }
  m_playtrack(i: number) { sk.player.playIndex(i); }
  m_gettitle(i: number) { return state()?.playlist[i]?.title ?? ''; }
  m_getlength(i: number) { return formatTime(state()?.playlist[i]?.duration ?? 0); }
  m_getmetadata(i: number, field: string) {
    const p = state()?.playlist[i];
    if (!p) return '';
    const f = String(field).toLowerCase();
    return f === 'artist' ? p.artist : f === 'album' ? p.album : f === 'title' ? p.title : '';
  }
  m_getfilename(i: number) { return state()?.playlist[i]?.url ?? ''; }
  m_showcurrentlyplayingtrack() {}
  m_showtrack() {}
  m_removetrack(i: number) { sk.playlist.remove([i]); }
  m_clear() { sk.playlist.clear(); }
  m_getrating() { return 0; }
  m_setrating() {}
  m_enqueuefile(url: string) { if (/^https:\/\//.test(String(url))) sk.playlist.addUrl(String(url)); }
  m_swaptracks() {}
  m_moveup() {}
  m_movedown() {}
  m_moveto() {}
  m_getclassname() { return 'PlEdit'; }
}

export class PlDir {
  m_showcurrentlyplayingentry() {}
  m_getnumitems() { return 0; }
  m_getitemname() { return ''; }
  m_refresh() {}
  m_renameitem() {}
  m_enqueueitem() {}
  m_playitem() {}
  m_getclassname() { return 'PlDir'; }
}

// ───── File / XmlDoc: the skin's own text files ─────
// Skins can't reach the disk; they can read their own XML / text files, which the importer
// packages (window.WAL.files). A path is matched by its tail, whatever folder the skin
// thinks it lives in (@SKINPATH@, Winamp's install folder…).

/** The packaged file a skin path stands for. */
function skinFile(path: string): string | null {
  const files = window.WAL.files ?? {};
  const parts = String(path).replace(/\\/g, '/').toLowerCase().split('/').filter((x) => x && x !== '.');
  for (let i = 0; i < parts.length; i++) {
    const url = files[parts.slice(i).join('/')];
    if (url) return url;
  }
  return null;
}
function readText(url: string): string | null {
  try {
    const x = new XMLHttpRequest();
    x.open('GET', url, false);
    x.send();
    return x.status === 200 || x.status === 0 ? x.responseText : null;
  } catch {
    return null;
  }
}

export class FileObj {
  protected path = '';
  protected text: string | null = null;
  m_setfile(path: string) {
    this.path = String(path);
    this.text = null;
  }
  m_load() {
    const url = skinFile(this.path);
    this.text = url ? readText(url) : null;
  }
  m_save() {}
  m_exists() { return skinFile(this.path) ? 1 : 0; }
  m_getsize() {
    if (this.text == null) this.m_load();
    return this.text ? new TextEncoder().encode(this.text).length : 0;
  }
  m_getclassname() { return 'File'; }
}

/** XmlDoc: reads an XML file, calling the script back for the paths it asked for. */
export class XmlDoc extends FileObj {
  private callbacks: string[] = [];
  m_parser_addcallback(path: string) { this.callbacks.push(String(path).toLowerCase()); }
  m_parser_destroy() { this.callbacks = []; }
  m_parser_start() {
    if (this.text == null) this.m_load();
    if (this.text == null) {
      dispatch(this, 'parser_onerror', [this.path, 0, '', 1, 'file not found']);
      return;
    }
    const doc = new DOMParser().parseFromString(this.text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) {
      dispatch(this, 'parser_onerror', [this.path, 0, '', 2, 'not well-formed']);
      return;
    }
    const wants = (p: string) => this.callbacks.some((c) => c === '*' || c === p || (c.endsWith('/*') && p.startsWith(c.slice(0, -1))));
    const walk = (el: Element, parent: string) => {
      const path = parent ? `${parent}/${el.tagName.toLowerCase()}` : el.tagName.toLowerCase();
      if (wants(path)) {
        const names = new List();
        const values = new List();
        for (const a of el.attributes) {
          names.m_additem(a.name);
          values.m_additem(a.value);
        }
        dispatch(this, 'parser_oncallback', [path, el.tagName, names, values]);
      }
      for (const c of el.children) walk(c, path);
      if (wants(path)) dispatch(this, 'parser_onclosecallback', [path, el.tagName]);
    };
    if (doc.documentElement) walk(doc.documentElement, '');
  }
  override m_getclassname() { return 'XmlDoc'; }
}

export function numParam(v: unknown, d = 0): number {
  return num(String(v ?? ''), d);
}

export function unsupported(cls: string, method: string): void {
  warnOnce(`${cls}.${method} is not supported`);
}
