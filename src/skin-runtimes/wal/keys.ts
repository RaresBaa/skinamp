// The keyboard: the skin's <accelerators> first (a section names the layout or group they work
// in; without one they work everywhere), then Winamp's own keys: Z X C V B, R / S, L, the arrows,
// Alt+G / Alt+E / Alt+L for the equalizer, playlist and Media Library windows, Ctrl+D for double
// size. The player's own shortcuts (Ctrl+P…) are taken before the skin sees them.
import type { WalNode } from './config';
import { cfg, sk, state, uiHooks, uiScale } from './ctx';
import { runAction, seekBy } from './actions';
import { Group, type GuiObj } from './gui';
import { containers } from './windows';

interface Accel {
  key: string;
  action: string;
  param: string;
  section: string;
}

const NAMES: Record<string, string> = {
  esc: 'escape', del: 'delete', ins: 'insert', return: 'enter', pgup: 'pageup', pgdn: 'pagedown', pageup: 'pageup', pagedown: 'pagedown',
  left: 'arrowleft', right: 'arrowright', up: 'arrowup', down: 'arrowdown', spacebar: ' ', space: ' ', plus: '+', minus: '-',
};

/** "Ctrl+Shift+F" → "ctrl+shift+f" (modifiers in a fixed order). */
function normBind(bind: string): string {
  const parts = bind.toLowerCase().split('+').map((p) => p.trim()).filter(Boolean);
  const mods = ['ctrl', 'alt', 'shift'].filter((m) => parts.includes(m) || (m === 'ctrl' && parts.includes('control')));
  const key = parts.filter((p) => !['ctrl', 'control', 'alt', 'shift'].includes(p)).pop() ?? '';
  return [...mods, NAMES[key] ?? key].join('+');
}
function eventBind(e: KeyboardEvent): string {
  const mods = [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift'].filter(Boolean) as string[];
  // Letters by their key code: Alt / Shift change e.key ("ƒ", "F").
  let key = e.key.toLowerCase();
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase();
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  return [...mods, key].join('+');
}

const accels: Accel[] = [];
function collect(nodes: WalNode[], section: string): void {
  for (const n of nodes) {
    if (n.t === 'accelerators') collect(n.c ?? [], n.a.section ?? '');
    else if (n.t === 'accelerator' && n.a.bind && n.a.action) {
      accels.push({ key: normBind(n.a.bind), action: n.a.action, param: n.a.param ?? '', section: section.toLowerCase() });
    } else if (n.c && n.t !== 'accelerator') collect(n.c, section);
  }
}

/** The visible group (or layout) with this id in a layout. */
function findSection(o: GuiObj, id: string): GuiObj | null {
  if (o.id.toLowerCase() === id && o.visible) return o;
  if (o instanceof Group) {
    for (const c of o.children) {
      const f = findSection(c, id);
      if (f) return f;
    }
  }
  return null;
}

function winampKey(e: KeyboardEvent, from: GuiObj | null): boolean {
  const s = state();
  const p = sk.player;
  const bind = eventBind(e);
  switch (bind) {
    case 'ctrl+d': uiHooks.setScale(uiScale === 1 ? 2 : 1); return true;
    case 'alt+g': runAction('TOGGLE_EQWND', '', '', from); return true;
    case 'alt+e': runAction('TOGGLE_PL', '', '', from); return true;
    case 'alt+l': runAction('TOGGLE_ML', '', '', from); return true;
    case 'ctrl+shift+k': runAction('TOGGLE_VIS', '', '', from); return true;
    case 'z': p.previous(); return true;
    case 'x': p.play(); return true;
    case 'c': p.toggle(); return true;
    case 'v': p.stop(); return true;
    case 'b': p.next(); return true;
    case 'l': p.openFiles(); return true;
    case 'shift+l': sk.playlist.addFolder(); return true;
    case 'r': if (s) p.setRepeat(!s.repeat); return true;
    case 's': if (s) p.setShuffle(!s.shuffle); return true;
    case 'arrowup': if (s) p.setVolume(Math.min(1, s.volume + 0.05)); return true;
    case 'arrowdown': if (s) p.setVolume(Math.max(0, s.volume - 0.05)); return true;
    case 'arrowleft': seekBy(-5); return true;
    case 'arrowright': seekBy(5); return true;
  }
  return false;
}

export function installKeys(d: Document): void {
  if (!accels.length) collect(cfg.root, '');
  d.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey) return;
    if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
    const lay = containers.find((c) => c.visible && c.cur?.el.ownerDocument === d)?.cur ?? null;
    const bind = eventBind(e);
    for (const a of accels) {
      if (a.key !== bind) continue;
      const scope = a.section ? (lay ? findSection(lay, a.section) : null) : lay;
      if (a.section && !scope) continue;
      e.preventDefault();
      runAction(a.action, a.param, '', scope);
      return;
    }
    if (winampKey(e, lay)) e.preventDefault();
  });
}
