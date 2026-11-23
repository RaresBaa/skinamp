// The player's keyboard shortcuts (src/shared/shortcuts.ts), caught before any page sees the
// key, so they work whatever has focus: a skin, its iframe, a view window or another app window.
// The media keys are registered system-wide.
import { app, BrowserWindow, dialog, globalShortcut, session } from 'electron';
import { matchShortcut, OTHER_KEYS, SHORTCUTS, type ShortcutAction } from '../shared/shortcuts';

export interface ShortcutHost {
  /** The player's own windows (main and skin views), where every shortcut applies. */
  isPlayerWindow(bw: BrowserWindow): boolean;
  run(action: ShortcutAction, from: BrowserWindow | null): void;
}

/** Holding these keys repeats them; everything else fires once per press. */
const REPEATS = new Set<ShortcutAction>(['volume-up', 'volume-down', 'seek-forward', 'seek-back']);

export function installShortcuts(host: ShortcutHost): void {
  app.on('browser-window-created', (_e, bw) => {
    // Not in Google's sign-in window or the hidden YouTube page (their own session).
    if (bw.webContents.session !== session.defaultSession) return;
    bw.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const s = matchShortcut(input, host.isPlayerWindow(bw));
      if (!s) return;
      event.preventDefault();
      if (input.isAutoRepeat && !REPEATS.has(s.action)) return;
      host.run(s.action, bw);
    });
  });

  const media: [string, ShortcutAction][] = [
    ['MediaPlayPause', 'play-pause'],
    ['MediaStop', 'stop'],
    ['MediaNextTrack', 'next'],
    ['MediaPreviousTrack', 'previous'],
  ];
  for (const [key, action] of media) {
    try {
      // false when another program already holds the key; the player then just doesn't get it.
      if (!globalShortcut.register(key, () => host.run(action, null))) console.warn(`[shortcuts] ${key} is taken by another program`);
    } catch (err) {
      console.warn(`[shortcuts] could not register ${key}`, err);
    }
  }
  app.on('will-quit', () => globalShortcut.unregisterAll());
}

/** F1: every shortcut, grouped. */
export function showShortcutsHelp(parent: BrowserWindow | null): void {
  const lines: string[] = [];
  let group = '';
  for (const s of SHORTCUTS) {
    if (s.group !== group) {
      group = s.group;
      lines.push('', group.toUpperCase());
    }
    // The dialog's font is proportional and it drops tabs, so no columns: "keys: what".
    lines.push(`  ${s.accelerator}:  ${s.label}${s.scope === 'player' ? '' : ' (in every window)'}`);
  }
  lines.push('', 'ELSEWHERE');
  for (const k of OTHER_KEYS) lines.push(`  ${k.keys}:  ${k.label} (${k.where})`);
  const opts: Electron.MessageBoxOptions = {
    type: 'info',
    title: 'Keyboard shortcuts',
    message: 'Keyboard shortcuts',
    detail: lines.join('\n').trim(),
    buttons: ['Close'],
  };
  if (parent && !parent.isDestroyed()) void dialog.showMessageBox(parent, opts);
  else void dialog.showMessageBox(opts);
}
