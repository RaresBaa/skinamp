// The Navidrome window: connect to a Navidrome (or other Subsonic) server, browse albums,
// artists, playlists, podcasts and stars, search, edit the user's own playlists, and send songs
// to the player. All data comes through window.nd (the main process talks to the server);
// everything shown is set as text.
import type { NavidromeWindowApi } from '../shared/api';
import {
  ndArtUrl, ndPlayable, type NdAccount, type NdAlbumList, type NdEnqueueRequest, type NdItem, type NdLyrics, type NdPage, type NdQueueMode,
  type NdSection, type NdSongSource,
} from '../shared/navidrome';

declare global {
  interface Window {
    nd: NavidromeWindowApi;
  }
}

const nd = window.nd;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const pageEl = $<HTMLElement>('page');
const q = $<HTMLInputElement>('q');
const backBtn = $<HTMLButtonElement>('back');
const menuEl = $<HTMLDivElement>('menu');
const toastEl = $<HTMLDivElement>('toast');

type Route =
  | { kind: 'connect' }
  | { kind: 'albums'; list: NdAlbumList }
  | { kind: 'artists' | 'playlists' | 'starred' | 'radios' | 'lyrics' | 'podcasts' }
  | { kind: 'search'; query: string }
  | { kind: 'album' | 'artist' | 'playlist' | 'podcast'; id: string };

let account: NdAccount = { connected: false };
let nowPlaying = '';
const history: { route: Route; scroll: number }[] = [];
let current: Route = { kind: 'albums', list: 'newest' };
let renderToken = 0;
/** Stars changed since the pages were loaded (here or in the player). */
const stars = new Map<string, boolean>();
/** Ratings changed since the pages were loaded. */
const ratings = new Map<string, number>();
/** Songs, radio stations and downloaded episodes go to the player; the rest open a page. */
const playable = ndPlayable;
const starrable = (it: NdItem) => it.kind === 'song' || it.kind === 'album' || it.kind === 'artist';
/** Episodes the server can still fetch. */
const downloadable = (it: NdItem) => it.kind === 'episode' && (it.status === 'new' || it.status === 'error' || it.status === 'deleted' || it.status === 'skipped');

// ───────── helpers ─────────

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function cover(it: NdItem, size: number): HTMLElement {
  if (!it.coverArt) return el('div', 'noimg');
  const i = el('img');
  i.src = ndArtUrl(it.coverArt, size);
  i.alt = '';
  i.loading = 'lazy';
  // A missing cover shows the empty square instead of a broken image.
  i.onerror = () => i.replaceWith(el('div', 'noimg'));
  return i;
}

let toastTimer = 0;
function toast(msg: string, error = false): void {
  toastEl.textContent = msg;
  toastEl.classList.toggle('err', error);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), error ? 5000 : 2500);
}

const errText = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function fmt(sec: number | undefined): string {
  if (!sec) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// ───────── a small form dialog (prompt() doesn't exist in Electron) ─────────

interface Field {
  name: string;
  label: string;
  value?: string | boolean;
  type?: 'text' | 'url' | 'textarea' | 'checkbox';
  placeholder?: string;
}

const dialogEl = $<HTMLDialogElement>('dialog');

/** Shows a form; resolves to its values, or null when cancelled. */
function ask(title: string, fields: Field[], ok: string): Promise<Record<string, string | boolean> | null> {
  hideMenu();
  return new Promise((resolve) => {
    const form = el('form');
    form.method = 'dialog';
    form.append(el('h2', '', title));
    const inputs: [Field, HTMLInputElement | HTMLTextAreaElement][] = [];
    for (const f of fields) {
      const id = `dlg-${f.name}`;
      if (f.type === 'checkbox') {
        const l = el('label', 'check');
        const i = el('input');
        i.type = 'checkbox';
        i.id = id;
        i.checked = f.value === true;
        l.append(i, f.label);
        form.append(l);
        inputs.push([f, i]);
        continue;
      }
      const l = el('label', '', f.label);
      l.htmlFor = id;
      const i = f.type === 'textarea' ? el('textarea') : el('input');
      if (i instanceof HTMLInputElement) i.type = f.type ?? 'text';
      i.id = id;
      i.value = typeof f.value === 'string' ? f.value : '';
      i.placeholder = f.placeholder ?? '';
      i.spellcheck = false;
      form.append(l, i);
      inputs.push([f, i]);
    }
    const bar = el('div', 'bar');
    const cancel = el('button', 'btn', 'Cancel');
    cancel.type = 'button';
    const go = el('button', 'btn primary', ok);
    go.type = 'submit';
    bar.append(cancel, go);
    form.append(bar);
    dialogEl.replaceChildren(form);
    let done = false;
    const finish = (v: Record<string, string | boolean> | null) => {
      if (done) return;
      done = true;
      if (dialogEl.open) dialogEl.close();
      resolve(v);
    };
    cancel.onclick = () => finish(null);
    dialogEl.onclose = () => finish(null);
    form.onsubmit = (e) => {
      e.preventDefault();
      const out: Record<string, string | boolean> = {};
      for (const [f, i] of inputs) out[f.name] = i instanceof HTMLInputElement && i.type === 'checkbox' ? i.checked : i.value;
      finish(out);
    };
    dialogEl.showModal();
    const first = inputs[0]?.[1];
    first?.focus();
    if (first instanceof HTMLInputElement && first.type !== 'checkbox') first.select();
  });
}

// ───────── playing ─────────

async function enqueue(req: NdEnqueueRequest, label: string): Promise<void> {
  try {
    const n = await nd.enqueue(req);
    if (!n) return toast('Nothing playable there', true);
    if (req.mode === 'play') toast(`Playing ${label}`);
    else toast(`${n === 1 ? label : `${n} tracks`} ${req.mode === 'next' ? 'will play next' : 'added to the playlist'}`);
  } catch (err) {
    toast(errText(err), true);
  }
}

const KEYS: Partial<Record<NdItem['kind'], 'albumId' | 'artistId' | 'playlistId' | 'podcastId'>> = {
  album: 'albumId',
  artist: 'artistId',
  playlist: 'playlistId',
  podcast: 'podcastId',
};

/** Play / next / queue for any item. A song played from a list plays the list from there. */
function act(it: NdItem, mode: NdQueueMode, list: NdItem[] | null): void {
  if (playable(it)) {
    if (mode === 'play' && list) return void enqueue({ mode, songs: list, start: list.indexOf(it) }, it.title);
    return void enqueue({ mode, songs: [it] }, it.title);
  }
  if (it.kind === 'episode') return toast('The server has not downloaded this episode yet: right-click → Download on the server', true);
  const key = KEYS[it.kind];
  if (key) void enqueue({ mode, [key]: it.id }, it.title);
}

function open(it: NdItem, list: NdItem[] | null): void {
  if (playable(it) || it.kind === 'episode') return act(it, 'play', list);
  navigate({ kind: it.kind as 'album' | 'artist' | 'playlist' | 'podcast', id: it.id });
}

// ───────── stars ─────────

const isStarred = (it: NdItem) => stars.get(it.id) ?? it.starred ?? false;

async function setStar(it: NdItem, on: boolean): Promise<void> {
  if (!starrable(it)) return;
  try {
    const now = await nd.setStar(it.kind as 'song' | 'album' | 'artist', it.id, on);
    showStar(it.id, now);
    toast(now ? `Starred "${it.title}"` : `Unstarred "${it.title}"`);
  } catch (err) {
    toast(errText(err), true);
  }
}

function showStar(id: string, on: boolean): void {
  stars.set(id, on);
  for (const b of document.querySelectorAll<HTMLButtonElement>('.star')) if (b.dataset.id === id) paintStar(b, on);
}

function paintStar(b: HTMLButtonElement, on: boolean): void {
  b.classList.toggle('on', on);
  b.textContent = on ? '★' : '☆';
  b.title = on ? 'Unstar' : 'Star';
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-pressed', String(on));
}

function starButton(it: NdItem, cls = ''): HTMLButtonElement {
  const b = iconButton('', '', () => void setStar(it, !isStarred(it)));
  b.className = `star ${cls}`.trim();
  b.dataset.id = it.id;
  paintStar(b, isStarred(it));
  return b;
}

// ───────── ratings ─────────

const ratingOf = (it: NdItem) => ratings.get(it.id) ?? it.rating ?? 0;
const ratingText = (r: number) => (r ? '★'.repeat(r) + '☆'.repeat(5 - r) : '');

async function rate(it: NdItem, r: number): Promise<void> {
  try {
    await nd.rate(it.id, r);
    showRating(it.id, r);
    toast(r ? `Rated "${it.title}" ${r} of 5` : `Removed the rating of "${it.title}"`);
  } catch (err) {
    toast(errText(err), true);
  }
}

function showRating(id: string, r: number): void {
  ratings.set(id, r);
  for (const e of document.querySelectorAll<HTMLElement>('.rating')) if (e.dataset.id === id) e.textContent = ratingText(r);
}

/** The menu's rating line: five stars; clicking the current rating removes it. */
function ratingMenuRow(it: NdItem): HTMLElement {
  const cur = ratingOf(it);
  const wrap = el('div', 'rate');
  wrap.append(el('span', '', 'Rating'));
  for (let r = 1; r <= 5; r++) {
    const b = el('button', r <= cur ? 'on' : '', r <= cur ? '★' : '☆');
    b.title = r === cur ? 'Remove the rating' : `${r} of 5`;
    b.setAttribute('aria-label', b.title);
    b.setAttribute('role', 'menuitem');
    b.onclick = () => {
      hideMenu();
      void rate(it, r === cur ? 0 : r);
    };
    wrap.append(b);
  }
  return wrap;
}

// ───────── the server's playlists ─────────

/** Re-renders the current page where it was scrolled to. */
async function refresh(): Promise<void> {
  const top = pageEl.scrollTop;
  await render(current);
  pageEl.scrollTop = top;
}

/** Runs an edit; on failure says why and reloads the page (it may be out of date). */
async function edit(fn: () => Promise<unknown>, done?: string): Promise<boolean> {
  try {
    await fn();
    if (done) toast(done);
    return true;
  } catch (err) {
    toast(errText(err), true);
    void refresh();
    return false;
  }
}

async function newPlaylist(songs?: NdSongSource, label?: string): Promise<void> {
  const v = await ask(label ? `New playlist with ${label}` : 'New playlist', [{ name: 'name', label: 'Name', placeholder: 'My playlist' }], 'Create');
  const name = typeof v?.name === 'string' ? v.name.trim() : '';
  if (!name) return;
  try {
    const p = await nd.createPlaylist(name, songs);
    toast(`Created "${p.title}"`);
    if (current.kind === 'playlists') void refresh();
  } catch (err) {
    toast(errText(err), true);
  }
}

async function addTo(p: NdItem, songs: NdSongSource, label: string): Promise<void> {
  try {
    const n = await nd.addToPlaylist(p.id, songs);
    toast(n ? `Added ${n === 1 ? `"${label}"` : `${n} songs`} to "${p.title}"` : 'Nothing to add', !n);
    if (current.kind === 'playlist' && current.id === p.id) void refresh();
  } catch (err) {
    toast(errText(err), true);
  }
}

/** "Add to a Navidrome playlist": the user's own playlists, and a new one, at the same spot. */
async function playlistPicker(songs: NdSongSource, label: string, x: number, y: number): Promise<void> {
  let lists: NdItem[];
  try {
    lists = ((await nd.playlists()).sections[0]?.items ?? []).filter((p) => p.editable !== false);
  } catch (err) {
    return toast(errText(err), true);
  }
  const entries: [string, () => void][] = [['New playlist…', () => void newPlaylist(songs, `"${label}"`)]];
  for (const p of lists) entries.push([p.title, () => void addTo(p, songs, label)]);
  showMenu(x, y, entries, 'picker');
}

async function renamePlaylist(p: NdItem): Promise<void> {
  const v = await ask(
    'Edit playlist',
    [
      { name: 'name', label: 'Name', value: p.title },
      { name: 'comment', label: 'Comment', value: p.comment ?? '', type: 'textarea' },
      { name: 'public', label: 'Public (other users of the server can see it)', value: p.public === true, type: 'checkbox' },
    ],
    'Save',
  );
  if (!v || typeof v.name !== 'string' || !v.name.trim()) return;
  const change = { name: v.name, comment: String(v.comment ?? ''), public: v.public === true };
  if (await edit(() => nd.updatePlaylist(p.id, change), 'Playlist saved')) void refresh();
}

async function deletePlaylist(p: NdItem): Promise<void> {
  if (!confirm(`Delete the playlist "${p.title}" from the server? Its songs stay in the library.`)) return;
  if (!(await edit(() => nd.deletePlaylist(p.id), `Deleted "${p.title}"`))) return;
  if (current.kind === 'playlist' && current.id === p.id) await goBack();
  else void refresh();
}

/** The open playlist page's songs (in server order) and its id, while the user may edit it. */
let editing: { id: string; songs: NdItem[] } | null = null;

async function moveEntry(i: number, by: -1 | 1): Promise<void> {
  await moveEntryTo(i, i + by);
}

/** Moves the entry at `i` so it ends up at position `j` (drag and drop, Alt+arrows). */
async function moveEntryTo(i: number, j: number): Promise<void> {
  if (!editing) return;
  const ids = editing.songs.map((s) => s.id);
  if (i === j || i < 0 || j < 0 || i >= ids.length || j >= ids.length) return;
  ids.splice(j, 0, ...ids.splice(i, 1));
  const id = editing.id;
  if (await edit(() => nd.reorderPlaylist(id, ids))) {
    await refresh();
    pageEl.querySelectorAll<HTMLElement>('.rows .row')[j]?.focus();
  }
}

async function removeEntry(i: number): Promise<void> {
  if (!editing) return;
  const s = editing.songs[i];
  const id = editing.id;
  if (!s) return;
  if (await edit(() => nd.removeFromPlaylist(id, [{ index: i, songId: s.id }]), `Removed "${s.title}" from the playlist`)) {
    await refresh();
    const rows = pageEl.querySelectorAll<HTMLElement>('.rows .row');
    rows[Math.min(i, rows.length - 1)]?.focus();
  }
}

// ───────── podcasts ─────────

async function addPodcast(): Promise<void> {
  const v = await ask('Add a podcast', [{ name: 'url', label: 'Feed address (RSS)', type: 'url', placeholder: 'https://example.com/feed.xml' }], 'Add');
  const url = typeof v?.url === 'string' ? v.url.trim() : '';
  if (!url) return;
  if (await edit(() => nd.addPodcast(url), 'Added: the server fetches its episodes now (this can take a minute)')) {
    if (current.kind === 'podcasts') {
      void refresh();
      setTimeout(() => current.kind === 'podcasts' && void refresh(), 4000);
    }
  }
}

async function deletePodcast(p: NdItem): Promise<void> {
  if (!confirm(`Remove the podcast "${p.title}" from the server, with its downloaded episodes?`)) return;
  if (!(await edit(() => nd.deletePodcast(p.id), `Removed "${p.title}"`))) return;
  if (current.kind === 'podcast' && current.id === p.id) await goBack();
  else void refresh();
}

async function downloadEpisode(it: NdItem): Promise<void> {
  if (await edit(() => nd.downloadEpisode(it.id), `The server is downloading "${it.title}"`)) {
    void refresh();
    setTimeout(() => (current.kind === 'podcast' || current.kind === 'podcasts') && void refresh(), 3000);
  }
}

async function refreshPodcasts(): Promise<void> {
  if (await edit(() => nd.refreshPodcasts(), 'The server is looking for new episodes')) setTimeout(() => current.kind === 'podcasts' && void refresh(), 4000);
}

// ───────── context menu ─────────

function showMenu(x: number, y: number, entries: ([string, () => void] | HTMLElement)[], cls = ''): void {
  menuEl.className = cls;
  menuEl.replaceChildren(
    ...entries.map((entry) => {
      if (entry instanceof HTMLElement) return entry;
      const [label, fn] = entry;
      const b = el('button', '', label);
      b.setAttribute('role', 'menuitem');
      b.onclick = () => {
        hideMenu();
        fn();
      };
      return b;
    }),
  );
  menuEl.hidden = false;
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.max(4, Math.min(x, innerWidth - r.width - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, innerHeight - r.height - 4))}px`;
  menuEl.querySelector<HTMLElement>('button')?.focus();
}
function hideMenu(): void {
  menuEl.hidden = true;
}
addEventListener('mousedown', (e) => {
  if (!menuEl.hidden && !menuEl.contains(e.target as Node)) hideMenu();
});
addEventListener('blur', hideMenu);

/** Songs of an item, for adding to a server playlist. */
function songSource(it: NdItem): NdSongSource | null {
  if (it.kind === 'song') return { songIds: [it.id] };
  if (it.kind === 'album') return { albumId: it.id };
  if (it.kind === 'artist') return { artistId: it.id };
  if (it.kind === 'playlist') return { playlistId: it.id };
  return null;
}

/** `at`: the entry's position on an editable playlist page. */
function itemMenu(it: NdItem, list: NdItem[] | null, x: number, y: number, at?: number): void {
  const entries: ([string, () => void] | HTMLElement)[] = [];
  if (playable(it) || it.kind === 'album' || it.kind === 'artist' || it.kind === 'playlist' || it.kind === 'podcast') {
    entries.push(['Play', () => act(it, 'play', list)], ['Play next', () => act(it, 'next', list)], ['Add to the player', () => act(it, 'queue', list)]);
  }
  if (!playable(it) && it.kind !== 'episode') entries.unshift(['Open', () => open(it, list)]);
  if (downloadable(it)) entries.push(['Download on the server', () => void downloadEpisode(it)]);
  const src = songSource(it);
  if (src) entries.push(['Add to a Navidrome playlist…', () => void playlistPicker(src, it.title, x, y)]);
  if (at !== undefined && editing) {
    entries.push(['Move up', () => void moveEntry(at, -1)], ['Move down', () => void moveEntry(at, 1)], ['Remove from this playlist', () => void removeEntry(at)]);
  }
  if (it.kind === 'playlist' && it.editable) entries.push(['Edit playlist…', () => void renamePlaylist(it)], ['Delete playlist', () => void deletePlaylist(it)]);
  if (it.kind === 'podcast') entries.push(['Remove podcast', () => void deletePodcast(it)]);
  if (starrable(it)) {
    const on = isStarred(it);
    entries.push([on ? 'Unstar' : 'Star', () => void setStar(it, !on)]);
  }
  if (it.kind === 'song' || it.kind === 'album') entries.push(ratingMenuRow(it));
  if (it.kind !== 'artist' && it.kind !== 'episode' && it.artistId) entries.push([`Go to ${it.artist || 'artist'}`, () => navigate({ kind: 'artist', id: it.artistId! })]);
  if (it.kind === 'song' && it.albumId) entries.push(['Go to album', () => navigate({ kind: 'album', id: it.albumId! })]);
  if (it.kind === 'episode' && it.channelId && !(current.kind === 'podcast' && current.id === it.channelId)) {
    entries.push([`Go to ${it.album || 'podcast'}`, () => navigate({ kind: 'podcast', id: it.channelId! })]);
  }
  if (entries.length) showMenu(x, y, entries);
}

// ───────── rendering ─────────

function iconButton(symbol: string, title: string, fn: () => void): HTMLButtonElement {
  const b = el('button', '', symbol);
  b.title = title;
  b.setAttribute('aria-label', title);
  b.onclick = (e) => {
    e.stopPropagation();
    fn();
  };
  return b;
}

function interactive(node: HTMLElement, it: NdItem, list: NdItem[] | null, at?: number): void {
  node.tabIndex = 0;
  node.onclick = () => open(it, list);
  node.onkeydown = (e) => {
    if (e.target !== node) return;
    if (e.key === 'Enter') open(it, list);
    else if (at !== undefined && editing && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      void moveEntry(at, e.key === 'ArrowUp' ? -1 : 1);
    } else if (at !== undefined && editing && e.key === 'Delete') {
      e.preventDefault();
      void removeEntry(at);
    }
  };
  node.oncontextmenu = (e) => {
    e.preventDefault();
    itemMenu(it, list, e.clientX, e.clientY, at);
  };
}

/** Rows of an editable playlist can be dragged to a new place (a line shows where it lands). */
const ENTRY_TYPE = 'application/x-nd-entry';
function dragToReorder(r: HTMLElement, at: number): void {
  r.draggable = true;
  r.addEventListener('dragstart', (e) => {
    e.dataTransfer?.setData(ENTRY_TYPE, String(at));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    r.classList.add('dragging');
  });
  r.addEventListener('dragend', () => {
    r.classList.remove('dragging');
    for (const x of pageEl.querySelectorAll('.drop-before, .drop-after')) x.classList.remove('drop-before', 'drop-after');
  });
  const below = (e: DragEvent) => e.clientY > r.getBoundingClientRect().top + r.offsetHeight / 2;
  r.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes(ENTRY_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const after = below(e);
    r.classList.toggle('drop-after', after);
    r.classList.toggle('drop-before', !after);
  });
  r.addEventListener('dragleave', () => r.classList.remove('drop-before', 'drop-after'));
  r.addEventListener('drop', (e) => {
    const from = Number(e.dataTransfer?.getData(ENTRY_TYPE));
    r.classList.remove('drop-before', 'drop-after');
    if (!Number.isInteger(from)) return;
    e.preventDefault();
    // Where it goes, counted after it leaves its place.
    let to = at + (below(e) ? 1 : 0);
    if (from < to) to--;
    void moveEntryTo(from, to);
  });
}

/** A song row; on an album page it shows the track number instead of the cover. `at`: editable playlist position. */
function row(it: NdItem, list: NdItem[] | null, numbered: boolean, at?: number): HTMLElement {
  const r = el('div', `row ${it.kind}${numbered ? ' numbered' : ''}${it.kind === 'episode' && !playable(it) ? ' unavailable' : ''}`);
  // The id the player plays it by (an episode's stream), for the "playing" highlight.
  const playId = it.kind === 'episode' ? it.streamId ?? '' : it.kind === 'song' ? it.id : '';
  r.dataset.song = playId;
  if (playId && playId === nowPlaying) r.classList.add('playing');
  const text = el('div');
  text.append(el('div', 't', it.title), el('div', 's', it.subtitle));
  if (it.kind === 'episode' && it.comment) text.title = it.comment.slice(0, 600);
  const acts = el('div', 'acts');
  if (starrable(it)) acts.append(starButton(it));
  if (playable(it)) {
    acts.append(
      iconButton('▶', 'Play', () => act(it, 'play', list)),
      iconButton('⤵', 'Play next', () => act(it, 'next', list)),
      iconButton('+', 'Add to the player', () => act(it, 'queue', list)),
    );
  } else if (downloadable(it)) {
    acts.append(iconButton('⤓', 'Download on the server', () => void downloadEpisode(it)));
  }
  if (at !== undefined && editing) {
    dragToReorder(r, at);
    const last = editing.songs.length - 1;
    const up = iconButton('↑', 'Move up (Alt+↑)', () => void moveEntry(at, -1));
    const down = iconButton('↓', 'Move down (Alt+↓)', () => void moveEntry(at, 1));
    up.disabled = at === 0;
    down.disabled = at === last;
    acts.append(up, down, iconButton('✕', 'Remove from this playlist (Delete)', () => void removeEntry(at)));
  }
  const d = el('div', 'd');
  if (it.kind === 'song') {
    const rating = el('span', 'rating', ratingText(ratingOf(it)));
    rating.dataset.id = it.id;
    rating.title = 'Your rating (right-click to change)';
    d.append(rating);
  }
  d.append(fmt(it.duration));
  const lead = numbered ? el('div', 'n', it.track ? String(it.track) : '') : it.kind === 'radio' ? el('div', 'noimg radio', '📻') : cover(it, 88);
  r.append(lead, text, d, acts);
  interactive(r, it, list, at);
  return r;
}

function card(it: NdItem): HTMLElement {
  const c = el('div', `card ${it.kind}`);
  const art = el('div', 'art');
  art.append(cover(it, 300));
  const play = iconButton('▶', it.kind === 'artist' ? 'Play all' : 'Play', () => act(it, 'play', null));
  play.className = 'play';
  art.append(play);
  c.append(art, el('div', 't', it.title), el('div', 's', it.subtitle));
  interactive(c, it, null);
  return c;
}

function section(s: NdSection, opts: { grid: boolean; numbered?: boolean; letter?: boolean; editable?: boolean }): HTMLElement {
  const sec = el('section', opts.letter ? 'letter' : '');
  if (s.title) sec.append(el('h2', '', s.title));
  const songs = s.items.filter(playable);
  const body = el('div', s.layout === 'cards' ? (opts.grid ? 'grid' : 'cards') : 'rows');
  body.append(...s.items.map((it, i) => (s.layout === 'cards' ? card(it) : row(it, songs, !!opts.numbered, opts.editable ? i : undefined))));
  sec.append(body);
  return sec;
}

function button(label: string, fn: () => void, cls = 'btn'): HTMLButtonElement {
  const b = el('button', cls, label);
  b.onclick = (e) => {
    e.stopPropagation();
    fn();
  };
  return b;
}

function header(p: NdPage): HTMLElement | null {
  const it = p.head;
  if (!it) return null;
  const h = el('div', `head${it.kind === 'artist' ? ' artist' : ''}`);
  const art = cover(it, 320);
  h.append(art);
  const info = el('div');
  info.append(el('h1', '', it.title));
  const items = p.sections[0]?.items ?? [];
  const songs = items.filter((x) => x.kind === 'song');
  const total = it.duration ?? songs.reduce((a, s) => a + (s.duration ?? 0), 0);
  const n = it.kind === 'podcast' ? 0 : it.songCount ?? songs.length;
  const sub = [
    it.kind === 'album' || it.kind === 'artist' || it.kind === 'podcast' ? it.subtitle : '',
    n ? `${n} song${n === 1 ? '' : 's'}` : '',
    it.kind === 'podcast' ? '' : fmt(total),
    it.kind === 'playlist' && it.owner && !it.editable ? `by ${it.owner}` : '',
    it.kind === 'playlist' && it.editable && it.public ? 'public' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (sub) info.append(el('div', 'sub', sub));
  if (it.comment) {
    const d = el('p', 'desc', it.comment);
    d.title = 'Show more';
    d.onclick = () => d.classList.toggle('open');
    info.append(d);
  }
  const actions = el('div', 'actions');
  if (it.kind !== 'podcast' || items.some(playable)) {
    actions.append(
      button(it.kind === 'artist' ? 'Play all' : 'Play', () => act(it, 'play', null), 'btn primary'),
      button('Play next', () => act(it, 'next', null)),
      button('Add to the player', () => act(it, 'queue', null)),
    );
  }
  if (starrable(it)) {
    const star = starButton(it, 'btn');
    star.onclick = (e) => {
      e.stopPropagation();
      void setStar(it, !isStarred(it));
    };
    actions.append(star);
  }
  const src = songSource(it);
  if (src && it.kind !== 'artist') {
    const add = button('Add to a Navidrome playlist…', () => {
      const r = add.getBoundingClientRect();
      void playlistPicker(src, it.title, r.left, r.bottom + 4);
    });
    actions.append(add);
  }
  if (it.kind === 'playlist' && it.editable) actions.append(button('Edit…', () => void renamePlaylist(it)), button('Delete', () => void deletePlaylist(it)));
  if (it.kind === 'podcast') actions.append(button('Remove podcast', () => void deletePodcast(it)));
  if (it.kind === 'album' && it.artistId) actions.append(button(`More by ${it.artist}`, () => navigate({ kind: 'artist', id: it.artistId! })));
  info.append(actions);
  h.append(info);
  return h;
}

function connectForm(): HTMLElement {
  const f = el('form');
  f.id = 'connect';
  f.append(
    el('h1', '', 'Connect to Navidrome'),
    el('p', '', 'Your own Navidrome server, or any server that speaks the Subsonic API. The password is checked by the server and never stored: the player keeps a token made from it.'),
  );
  const field = (label: string, name: string, type: string, auto: AutoFill, placeholder = '') => {
    const l = el('label', '', label);
    const i = el('input');
    i.name = name;
    i.type = type;
    i.autocomplete = auto;
    i.placeholder = placeholder;
    i.spellcheck = false;
    l.htmlFor = i.id = `f-${name}`;
    f.append(l, i);
    return i;
  };
  const server = field('Server address', 'server', 'text', 'off', 'https://music.example.com');
  const user = field('User name', 'user', 'text', 'username');
  const pass = field('Password', 'password', 'password', 'current-password');
  server.value = account.server ?? '';
  user.value = account.user ?? '';
  const btn = el('button', 'btn primary', 'Connect');
  btn.type = 'submit';
  const err = el('div', 'err');
  err.setAttribute('role', 'alert');
  const note = el('div', 'note');
  const warnHttp = () => {
    const plain = /^http:\/\//i.test(server.value.trim()) && !/^http:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/i.test(server.value.trim());
    note.textContent = plain ? 'Plain http: the login token and your music cross the network unencrypted.' : '';
  };
  server.oninput = warnHttp;
  f.append(btn, err, note);
  f.onsubmit = async (e) => {
    e.preventDefault();
    btn.disabled = true;
    btn.textContent = 'Connecting…';
    err.textContent = '';
    try {
      await nd.connect(server.value, user.value, pass.value);
    } catch (e2) {
      err.textContent = errText(e2);
      btn.disabled = false;
      btn.textContent = 'Connect';
    }
  };
  setTimeout(() => (server.value ? (user.value ? pass : user) : server).focus());
  return f;
}

const LIST_TITLES: Record<NdAlbumList, string> = {
  newest: 'Recently added',
  recent: 'Recently played',
  frequent: 'Most played',
  random: 'Random albums',
  starred: 'Starred albums',
  alphabeticalByName: 'All albums',
};

async function load(route: Route): Promise<NdPage> {
  switch (route.kind) {
    case 'albums': return nd.albums(route.list, 0);
    case 'artists': return nd.artists();
    case 'playlists': return nd.playlists();
    case 'starred': return nd.starred();
    case 'radios': return nd.radios();
    case 'podcasts': return nd.podcasts();
    case 'search': return nd.search(route.query);
    case 'album': return nd.album(route.id);
    case 'artist': return nd.artist(route.id);
    case 'playlist': return nd.playlist(route.id);
    case 'podcast': return nd.podcast(route.id);
    default: return { sections: [] };
  }
}

/** A page title with buttons beside it. */
function titleBar(text: string, ...buttons: HTMLButtonElement[]): HTMLElement {
  if (!buttons.length) return el('h1', 'title', text);
  const bar = el('div', 'titlebar');
  bar.append(el('h1', 'title', text), ...buttons);
  return bar;
}

async function render(route: Route): Promise<void> {
  const token = ++renderToken;
  hideMenu();
  for (const b of document.querySelectorAll<HTMLButtonElement>('.nav')) {
    const n = b.dataset.nav;
    b.classList.toggle('on', n === route.kind || (route.kind === 'albums' && n === route.list) || (route.kind === 'podcast' && n === 'podcasts'));
  }
  nd.watchPosition(false);
  lyricLines = [];
  editing = null;
  if (route.kind === 'connect' || !account.connected) {
    pageEl.replaceChildren(connectForm());
    return;
  }
  if (route.kind === 'lyrics') return renderLyrics(token);
  // A reload after an edit keeps the page up until the new one is in (no jump to "Loading…").
  if (!pageEl.querySelector('section')) pageEl.replaceChildren(el('div', 'loading', 'Loading…'));
  let p: NdPage;
  try {
    p = await load(route);
  } catch (err) {
    if (token !== renderToken) return;
    pageEl.replaceChildren(el('div', 'error', `Could not load this page: ${errText(err)}`));
    return;
  }
  if (token !== renderToken) return;
  const out: HTMLElement[] = [];
  if (route.kind === 'albums') out.push(el('h1', 'title', LIST_TITLES[route.list]));
  else if (route.kind === 'playlists') out.push(titleBar('Playlists', button('New playlist…', () => void newPlaylist())));
  else if (route.kind === 'podcasts') {
    out.push(p.notice ? titleBar('Podcasts') : titleBar('Podcasts', button('Add podcast…', () => void addPodcast()), button('Check for new episodes', () => void refreshPodcasts())));
  } else if (route.kind === 'artists' || route.kind === 'starred') {
    out.push(el('h1', 'title', route.kind[0].toUpperCase() + route.kind.slice(1)));
  } else if (route.kind === 'radios') out.push(el('h1', 'title', 'Internet radio'));
  else if (route.kind === 'search') out.push(el('h1', 'title', `Results for "${route.query}"`));
  const h = header(p);
  if (h) out.push(h);
  const editable = route.kind === 'playlist' && p.head?.editable === true;
  if (editable) editing = { id: route.id, songs: p.sections[0]?.items ?? [] };
  for (const s of p.sections) {
    out.push(section(s, { grid: route.kind !== 'search' && route.kind !== 'podcasts', numbered: route.kind === 'album', letter: route.kind === 'artists', editable }));
  }
  if (route.kind === 'albums' && p.next !== undefined) out.push(moreButton(route.list, p.next, out[out.length - 1]));
  if (p.notice) out.push(el('div', 'empty', p.notice));
  else if (!p.sections.some((s) => s.items.length)) {
    const none =
      route.kind === 'search'
        ? 'No results'
        : route.kind === 'radios'
          ? "No radio stations on the server (add them in Navidrome's web UI)"
          : route.kind === 'podcasts'
            ? 'No podcasts yet: add one with its feed address.'
            : route.kind === 'playlists'
              ? 'No playlists yet.'
              : 'Nothing here';
    out.push(el('div', 'empty', none));
  }
  pageEl.replaceChildren(...out);
}

// ───────── lyrics ─────────

/** The synced lines on screen, with their start times. */
let lyricLines: { start: number; node: HTMLElement }[] = [];
let lyricNow = -1;

async function renderLyrics(token: number): Promise<void> {
  const out: HTMLElement[] = [el('h1', 'title', 'Lyrics')];
  if (!nowPlaying) {
    pageEl.replaceChildren(...out, el('div', 'empty', 'Play a song from Navidrome to see its lyrics here.'));
    return;
  }
  const songId = nowPlaying;
  pageEl.replaceChildren(...out, el('div', 'loading', 'Loading…'));
  let ly: NdLyrics | null;
  try {
    ly = await nd.lyrics(songId);
  } catch (err) {
    if (token !== renderToken) return;
    pageEl.replaceChildren(...out, el('div', 'error', `Could not load the lyrics: ${errText(err)}`));
    return;
  }
  if (token !== renderToken) return;
  if (!ly || !ly.lines.some((l) => l.text.trim())) {
    pageEl.replaceChildren(...out, el('div', 'empty', 'The server has no lyrics for this song.'));
    return;
  }
  out.push(el('div', 'lyrics-head', [ly.title, ly.artist].filter(Boolean).join(' · ')));
  const box = el('div', `lyrics${ly.synced ? ' synced' : ''}`);
  lyricLines = [];
  lyricNow = -1;
  for (const l of ly.lines) {
    const p = el('p', '', l.text || ' ');
    box.append(p);
    if (ly.synced && l.start !== undefined) lyricLines.push({ start: l.start, node: p });
  }
  out.push(box);
  pageEl.replaceChildren(...out);
  if (lyricLines.length) nd.watchPosition(true);
}

function followLyrics(songId: string, pos: number): void {
  if (songId !== nowPlaying || !lyricLines.length) return;
  let i = -1;
  // A little early, so the line lights up as it's sung rather than just after.
  while (i + 1 < lyricLines.length && lyricLines[i + 1].start <= pos + 0.2) i++;
  if (i === lyricNow) return;
  lyricLines[lyricNow]?.node.classList.remove('now');
  lyricNow = i;
  const cur = lyricLines[i]?.node;
  if (!cur) return;
  cur.classList.add('now');
  cur.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/** "Load more" under an album list: appends the next page to the grid above it. */
function moreButton(list: NdAlbumList, offset: number, sec: HTMLElement | undefined): HTMLElement {
  let next: number | undefined = offset;
  const more = el('button', 'btn more', 'Load more');
  more.onclick = async () => {
    if (next === undefined) return;
    more.disabled = true;
    more.textContent = 'Loading…';
    try {
      const p = await nd.albums(list, next);
      sec?.querySelector('.grid')?.append(...(p.sections[0]?.items ?? []).map(card));
      next = p.next;
    } catch (err) {
      toast(errText(err), true);
    }
    more.disabled = false;
    more.textContent = 'Load more';
    more.hidden = next === undefined;
  };
  return more;
}

function navigate(route: Route, push = true): void {
  if (push) history.push({ route: current, scroll: pageEl.scrollTop });
  current = route;
  backBtn.disabled = !history.length;
  pageEl.scrollTop = 0;
  pageEl.replaceChildren();
  void render(route);
}

async function goBack(): Promise<void> {
  const prev = history.pop();
  if (!prev) return;
  current = prev.route;
  backBtn.disabled = !history.length;
  pageEl.replaceChildren();
  await render(prev.route);
  pageEl.scrollTop = prev.scroll;
}

// ───────── search, navigation, keys ─────────

$<HTMLFormElement>('searchform').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = q.value.trim();
  if (text && account.connected) navigate({ kind: 'search', query: text });
});

const NAV: Route[] = [
  { kind: 'albums', list: 'newest' },
  { kind: 'artists' },
  { kind: 'playlists' },
  { kind: 'starred' },
  { kind: 'albums', list: 'recent' },
  { kind: 'albums', list: 'frequent' },
  { kind: 'radios' },
  { kind: 'lyrics' },
  { kind: 'podcasts' },
];

document.querySelectorAll<HTMLButtonElement>('.nav').forEach((b) => {
  b.onclick = () => {
    const n = b.dataset.nav!;
    if (n === 'search') {
      q.focus();
      q.select();
    } else if (n === 'artists' || n === 'playlists' || n === 'starred' || n === 'radios' || n === 'lyrics' || n === 'podcasts') navigate({ kind: n });
    else navigate({ kind: 'albums', list: n as NdAlbumList });
  };
});
backBtn.onclick = () => void goBack();
addEventListener('keydown', (e) => {
  if (dialogEl.open) return; // the dialog has its own keys (Esc cancels it)
  const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement;
  if ((e.altKey && e.key === 'ArrowLeft') || (e.key === 'Backspace' && !typing)) {
    e.preventDefault();
    void goBack();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    q.focus();
    q.select();
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
    e.preventDefault();
    close();
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key)) {
    // Ctrl+1 recently added, 2 artists, 3 playlists, 4 starred, 5 recently played, 6 most played,
    // 7 radio, 8 lyrics, 9 podcasts.
    e.preventDefault();
    if (account.connected) navigate(NAV[Number(e.key) - 1]);
  } else if (e.key === 'Escape') {
    if (!menuEl.hidden) hideMenu();
    else if (typing) (document.activeElement as HTMLElement).blur();
    else close();
  }
});
nd.onFocusSearch(() => {
  q.focus();
  q.select();
});
addEventListener('mouseup', (e) => {
  if (e.button === 3) void goBack();
});

// ───────── account ─────────

const signBtn = $<HTMLButtonElement>('sign');
signBtn.onclick = async () => {
  if (!confirm(`Disconnect from ${account.server ?? 'the server'}? Songs from it in the playlist stop playing.`)) return;
  await nd.disconnect();
};

async function refreshAccount(): Promise<void> {
  const was = account.connected;
  account = await nd.account().catch(() => ({ connected: false }) as NdAccount);
  stars.clear();
  ratings.clear();
  $<HTMLElement>('libnav').hidden = !account.connected;
  q.disabled = !account.connected;
  const who = $<HTMLElement>('who');
  who.textContent = account.connected ? `${account.user} @ ${account.server?.replace(/^https?:\/\//, '')}` : 'Not connected';
  who.title = account.connected ? [account.serverName, account.server].filter(Boolean).join('\n') : '';
  signBtn.hidden = !account.connected;
  if (was !== account.connected || !pageEl.childElementCount) {
    history.length = 0;
    navigate(account.connected ? { kind: 'albums', list: 'newest' } : { kind: 'connect' }, false);
  }
}

nd.onAccountChanged(() => void refreshAccount());
nd.onStarred(showStar);
nd.onRated(showRating);
nd.onPosition(followLyrics);
nd.onShowLyrics(() => {
  if (account.connected && current.kind !== 'lyrics') navigate({ kind: 'lyrics' });
});
// The player's "Save the playlist to the server…": a new playlist with its Navidrome songs.
nd.onSaveQueue((ids) => {
  const go = () => {
    if (!account.connected) return toast('Connect to your server first, then save the playlist again from the player menu', true);
    void newPlaylist({ songIds: ids }, `the player's ${ids.length === 1 ? 'song' : `${ids.length} songs`}`);
  };
  // Right after the window opened, the account is still being read.
  if (account.connected) go();
  else void refreshAccount().then(go);
});
nd.onNowPlaying((id) => {
  const changed = id !== nowPlaying;
  nowPlaying = id;
  // The lyrics page follows the player to its next song.
  if (changed && current.kind === 'lyrics' && account.connected) void render(current);
  for (const r of pageEl.querySelectorAll<HTMLElement>('.row')) r.classList.toggle('playing', !!id && r.dataset.song === id);
});

void refreshAccount();
