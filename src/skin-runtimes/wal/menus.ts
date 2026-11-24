// Winamp's own menus: the main window's File / Play / Options / View / Help titles
// (<menu menu="WA5:File">), the playlist's and Media Library's, and the main menu (the sysmenu
// button, Alt+F…). Winamp builds these itself; here they are rebuilt from the player's commands,
// shown with the skin's PopupMenu windows.
import { sk, state, uiHooks, uiScale } from './ctx';
import { findContainer, runAction, seekBy } from './actions';
import { containers } from './windows';
import { currentTheme, selectTheme, themeNames } from './gamma';
import { PopupMenu, showMenu } from './system';
import { playlistViews } from './components';
import { fallbackVisOpen, toggleFallbackVis } from './milkdropWindow';

type Item =
  | { text: string; key?: string; run: () => void; checked?: boolean; disabled?: boolean }
  | { text: string; sub: Item[] }
  | '-';

const p = sk.player;
const pl = sk.playlist;

/** The playlist window the playlist menus act on (selection commands need one). */
const plView = () => playlistViews().find((v) => v.isShown()) ?? playlistViews()[0];

function fileMenu(): Item[] {
  return [
    { text: 'Play file...', key: 'L', run: () => p.openFiles() },
    { text: 'Add folder...', key: 'Shift+L', run: () => pl.addFolder() },
    '-',
    { text: 'Load playlist...', run: () => pl.load() },
    { text: 'Save playlist...', run: () => pl.save() },
    '-',
    { text: 'Exit', run: () => sk.window.close() },
  ];
}

function playMenu(): Item[] {
  const s = state();
  const playing = s?.playState === 'playing' || s?.playState === 'buffering';
  return [
    { text: 'Previous', key: 'Z', run: () => p.previous() },
    { text: 'Play', key: 'X', run: () => p.play() },
    { text: 'Pause', key: 'C', run: () => p.toggle(), disabled: !playing && s?.playState !== 'paused' },
    { text: 'Stop', key: 'V', run: () => p.stop() },
    { text: 'Next', key: 'B', run: () => p.next() },
    '-',
    { text: 'Back 5 seconds', key: 'Left', run: () => seekBy(-5) },
    { text: 'Forward 5 seconds', key: 'Right', run: () => seekBy(5) },
    { text: 'Volume up', key: 'Up', run: () => s && p.setVolume(Math.min(1, s.volume + 0.05)) },
    { text: 'Volume down', key: 'Down', run: () => s && p.setVolume(Math.max(0, s.volume - 0.05)) },
    '-',
    { text: 'Shuffle', key: 'S', checked: !!s?.shuffle, run: () => s && p.setShuffle(!s.shuffle) },
    { text: 'Repeat', key: 'R', checked: !!s?.repeat, run: () => s && p.setRepeat(!s.repeat) },
    { text: 'Repeat this track', checked: !!s?.repeatOne, run: () => s && p.setRepeatOne(!s.repeatOne) },
  ];
}

function optionsMenu(): Item[] {
  const s = state();
  const themes = themeNames();
  const cur = currentTheme();
  return [
    ...(themes.length > 1 ? [{ text: 'Color themes', sub: themes.map((t, i) => ({ text: t, checked: i === cur, run: () => selectTheme(i) })) } as Item, '-' as const] : []),
    { text: 'Double size', key: 'Ctrl+D', checked: uiScale !== 1, run: () => uiHooks.setScale(uiScale === 1 ? 2 : 1) },
    { text: 'Equalizer on', checked: !!s?.eq.enabled, run: () => s && p.setEqEnabled(!s.eq.enabled) },
    { text: 'Mute', checked: !!s?.muted, run: () => s && p.setMuted(!s.muted) },
    '-',
    { text: 'Skinamp menu...', run: () => sk.window.menu() },
  ];
}

const KEYS: Record<string, string> = { pl: 'Alt+E', eq: 'Alt+G', ml: 'Alt+L', vis: 'Ctrl+Shift+K' };
function windowsMenu(): Item[] {
  const vis = findContainer('avs');
  return containers
    .filter((c) => c.layouts.length && !c.dynamic && c.name)
    .map((c) => {
      const kind = /^(pl|playlist|pledit)$/i.test(c.id) ? 'pl' : /^(eq|equalizer)$/i.test(c.id) ? 'eq' : /^(ml|library)$/i.test(c.id) ? 'ml' : c === vis ? 'vis' : '';
      return { text: c.name, key: KEYS[kind], checked: c.visible, disabled: c.isMain, run: () => c.toggle() } as Item;
    })
    .concat(vis ? [] : [{ text: 'MilkDrop', key: KEYS.vis, checked: fallbackVisOpen(), run: () => toggleFallbackVis() }]);
}

function helpMenu(): Item[] {
  const about = (window.WAL.about || window.WAL.name).split('\n').filter(Boolean);
  return [
    { text: 'About this skin', sub: about.map((line) => ({ text: line, run: () => {}, disabled: true })) },
  ];
}

function plFileMenu(): Item[] {
  return [
    { text: 'Add files...', run: () => p.openFiles() },
    { text: 'Add folder...', run: () => pl.addFolder() },
    '-',
    { text: 'New playlist', run: () => pl.clear() },
    { text: 'Open playlist...', run: () => pl.load() },
    { text: 'Save playlist...', run: () => pl.save() },
  ];
}

function plSelectionItems(): Item[] {
  const v = plView();
  const none = !v || !v.selectedCount();
  return [
    { text: 'Select all', key: 'Ctrl+A', run: () => v?.selectAll(), disabled: !v },
    { text: 'Select none', run: () => v?.selectNone(), disabled: none },
    { text: 'Invert selection', run: () => v?.invertSelection(), disabled: !v },
    '-',
    { text: 'Remove selected', key: 'Del', run: () => v?.removeSelected(), disabled: none },
    { text: 'Crop (keep selected)', run: () => v?.cropSelected(), disabled: none },
    { text: 'Remove all', run: () => pl.clear() },
  ];
}

/** New orders for the playlist (old index for each new position). */
function sorted(key: (t: { title: string; artist: string; url: string; duration: number }) => string | number): number[] {
  const list = state()?.playlist ?? [];
  const k = list.map(key);
  return list.map((_, i) => i).sort((a, b) => {
    const x = k[a];
    const y = k[b];
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' })) || a - b;
  });
}
const fileName = (u: string) => decodeURIComponent(u.split(/[\\/]/).pop() ?? u);
function plSortMenu(): Item[] {
  const n = state()?.playlist.length ?? 0;
  return [
    { text: 'Sort by title', run: () => pl.reorder(sorted((t) => [t.artist, t.title].filter(Boolean).join(' - ') || fileName(t.url))) },
    { text: 'Sort by file name', run: () => pl.reorder(sorted((t) => fileName(t.url))) },
    { text: 'Sort by length', run: () => pl.reorder(sorted((t) => t.duration || 0)) },
    '-',
    { text: 'Reverse list', run: () => pl.reorder([...Array(n).keys()].reverse()) },
    {
      text: 'Randomize list',
      run: () => {
        const o = [...Array(n).keys()];
        for (let i = o.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [o[i], o[j]] = [o[j], o[i]];
        }
        pl.reorder(o);
      },
    },
  ];
}

function mlMenu(): Item[] {
  const ml = containers.find((c) => /^(ml|library)$/i.test(c.id));
  return [
    { text: 'YouTube Music', key: 'Ctrl+B', checked: !!ml?.visible, run: () => (ml ? ml.toggle() : runAction('TOGGLE_ML', '', '', null)) },
    { text: 'Add files to the playlist...', run: () => p.openFiles() },
  ];
}

function mainMenu(): Item[] {
  return [
    { text: 'File', sub: fileMenu() },
    { text: 'Play', sub: playMenu() },
    { text: 'Options', sub: optionsMenu() },
    { text: 'View', sub: windowsMenu() },
    { text: 'Help', sub: helpMenu() },
    '-',
    { text: 'Exit', run: () => sk.window.close() },
  ];
}

/** Menu names as skins give them (menu="WA5:File", "File", Winamp 3's "Play"…). */
const MENUS: Record<string, () => Item[]> = {
  main: mainMenu,
  sys: mainMenu,
  system: mainMenu,
  file: fileMenu,
  play: playMenu,
  playback: playMenu,
  options: optionsMenu,
  windows: windowsMenu,
  view: windowsMenu,
  help: helpMenu,
  pe_file: plFileMenu,
  pe_playlist: plSelectionItems,
  pe_list: plFileMenu,
  pe_sel: plSelectionItems,
  pe_misc: plSortMenu,
  pe_sort: plSortMenu,
  pe_help: helpMenu,
  ml_file: mlMenu,
  ml_view: mlMenu,
  ml_help: helpMenu,
};

export function menuItems(name: string): Item[] | null {
  const k = String(name).trim().toLowerCase().replace(/^(wa5|wa3|winamp|wasabi):/, '');
  return MENUS[k]?.() ?? null;
}

/** Shows a menu; runs what was chosen. */
export function openMenu(name: string, at: [number, number] | null, closed?: () => void): boolean {
  const items = menuItems(name);
  if (!items) return false;
  const runs = new Map<number, () => void>();
  const build = (list: Item[]): PopupMenu => {
    const m = new PopupMenu();
    for (const it of list) {
      if (it === '-') m.m_addseparator();
      else if ('sub' in it) {
        if (it.sub.length) m.m_addsubmenu(build(it.sub), it.text);
      } else {
        const id = runs.size + 1;
        runs.set(id, it.run);
        m.m_addcommand(it.key ? `${it.text}\t${it.key}` : it.text, id, !!it.checked, !!it.disabled);
      }
    }
    return m;
  };
  void showMenu(build(items), at).then((id) => {
    closed?.();
    runs.get(id)?.();
  });
  return true;
}
