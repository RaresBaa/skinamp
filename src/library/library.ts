// The skin library browser window. Lists the library through window.library (see
// src/preload/libraryPreload.ts); clicking a card loads that skin in the player.
import type { LibraryBrowserApi, LibraryEntry } from '../shared/api';

declare global {
  interface Window {
    library: LibraryBrowserApi;
  }
}

const lib = window.library;
const grid = document.getElementById('grid')!;
const empty = document.getElementById('empty')!;
const search = document.getElementById('search') as HTMLInputElement;
const filterButtons = [...document.querySelectorAll<HTMLButtonElement>('.filters button')];

const KIND_LABEL: Record<LibraryEntry['kind'], string> = { native: 'Native', wmp: 'WMP', winamp: 'Winamp', kjofol: 'K-Jöfol', vlc: 'VLC' };

let entries: LibraryEntry[] = [];
let current: string | null = null;
let kind = 'all';

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function card(e: LibraryEntry | null): HTMLElement {
  // null = the built-in default skin.
  const isCurrent = e ? current === e.path : current === null;
  const c = h('div', `card${isCurrent ? ' current' : ''}`);
  c.dataset.key = e ? e.path : '';
  c.setAttribute('role', 'listitem');
  const pick = h('button', 'pick');
  const name = e ? e.name : 'Default skin';
  pick.title = e?.description ? `${name}\n${e.description}` : name;
  pick.setAttribute('aria-label', `Use ${name}${isCurrent ? ' (in use)' : ''}`);
  const thumb = h('div', `thumb${e?.kind === 'winamp' || e?.kind === 'kjofol' ? ' pixel' : ''}`);
  if (e?.preview) {
    const img = h('img');
    img.alt = '';
    img.src = e.preview;
    thumb.append(img);
  } else {
    thumb.append(h('span', 'none', e ? (e.broken ? 'Could not read this skin' : 'No preview') : 'Built in'));
  }
  const info = h('div', 'info');
  info.append(h('div', 'name', name));
  const meta = h('div', 'meta');
  if (e) {
    meta.append(h('span', `badge ${e.broken ? 'broken' : e.kind}`, e.broken ? 'Broken' : KIND_LABEL[e.kind]));
    meta.append(e.author ? `by ${e.author}` : e.description ?? '');
  } else {
    meta.append(h('span', 'badge', 'Built in'), 'Comes with Skinamp');
  }
  info.append(meta);
  pick.append(thumb, info);
  pick.addEventListener('click', () => {
    if (e?.broken) return;
    lib.apply(e ? e.path : null);
  });
  c.append(pick);
  if (isCurrent) c.append(h('span', 'inuse', 'In use'));
  if (e) {
    const rm = h('button', 'remove', '✕');
    rm.title = 'Remove from library';
    rm.setAttribute('aria-label', `Remove ${name} from the library`);
    rm.addEventListener('click', () => void lib.remove(e.path));
    c.append(rm);
    c.addEventListener('keydown', (ev) => {
      if (ev.key === 'Delete') void lib.remove(e.path);
    });
  }
  return c;
}

function render(): void {
  const q = search.value.trim().toLowerCase();
  const shown = entries.filter(
    (e) => (kind === 'all' || e.kind === kind) && (!q || `${e.name} ${e.author ?? ''} ${e.description ?? ''}`.toLowerCase().includes(q)),
  );
  const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.card')?.dataset.key;
  grid.replaceChildren();
  grid.setAttribute('role', 'list');
  if (kind === 'all' && (!q || 'default skin built in'.includes(q))) grid.append(card(null));
  for (const e of shown) grid.append(card(e));
  // Keep keyboard focus on the same skin across refreshes.
  if (focused !== undefined) [...grid.querySelectorAll<HTMLElement>('.card')].find((c) => c.dataset.key === focused)?.querySelector<HTMLElement>('.pick')?.focus();

  empty.hidden = !!grid.children.length && entries.length > 0;
  if (!entries.length) {
    empty.hidden = false;
    empty.textContent = 'The library is empty. Drop .wmz, .wsz, .wal, .vlt or K-Jöfol skins here (or use Import…) to add them.';
  } else if (!grid.children.length) {
    empty.hidden = false;
    empty.textContent = 'No skins match.';
  }
}

// The list is read again whenever the window gets focus, which the click that focuses it also
// does: rebuilding the cards between that click's mousedown and mouseup swapped the button
// under the pointer, and the click was lost (the skin loaded on the second try). So nothing is
// rebuilt while a button is held, nor when nothing changed.
let lastList = '';
let held = false;
let pending = false;
window.addEventListener('mousedown', () => (held = true), true);
window.addEventListener(
  'mouseup',
  () => {
    held = false;
    // After the click that may be on its way (it fires after mouseup).
    if (pending) setTimeout(() => {
      pending = false;
      render();
    });
  },
  true,
);
window.addEventListener('blur', () => (held = false));

async function refresh(): Promise<void> {
  const r = await lib.list();
  if (!r) return;
  const key = JSON.stringify(r);
  if (key === lastList) return;
  lastList = key;
  entries = r.entries;
  current = r.current;
  if (held) pending = true;
  else render();
}

search.addEventListener('input', render);
for (const b of filterButtons) {
  b.addEventListener('click', () => {
    kind = b.dataset.kind ?? 'all';
    filterButtons.forEach((x) => x.classList.toggle('on', x === b));
    render();
  });
}
document.getElementById('import')!.addEventListener('click', () => lib.importSkins());
document.getElementById('folder')!.addEventListener('click', () => lib.openFolder());
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    search.focus();
    search.select();
  } else if (e.key === 'Escape' && document.activeElement === search && search.value) {
    search.value = '';
    render();
  } else if (e.key === 'Escape' || (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w')) {
    e.preventDefault();
    close();
  }
});
lib.onChanged(() => void refresh());
window.addEventListener('focus', () => void refresh());
void refresh();
