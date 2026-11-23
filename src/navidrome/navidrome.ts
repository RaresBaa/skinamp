// The Navidrome window: connect to a Navidrome (or other Subsonic) server, browse albums,
// artists, playlists and stars, search, and send songs to the player. All data comes through
// window.nd (the main process talks to the server); everything shown is set as text.
import type { NavidromeWindowApi } from '../shared/api';
import { ndArtUrl, type NdAccount, type NdAlbumList, type NdEnqueueRequest, type NdItem, type NdLyrics, type NdPage, type NdQueueMode, type NdSection } from '../shared/navidrome';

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
  | { kind: 'artists' | 'playlists' | 'starred' | 'radios' | 'lyrics' }
  | { kind: 'search'; query: string }
  | { kind: 'album' | 'artist' | 'playlist'; id: string };

let account: NdAccount = { connected: false };
let nowPlaying = '';
const history: { route: Route; scroll: number }[] = [];
let current: Route = { kind: 'albums', list: 'newest' };
let renderToken = 0;
/** Stars changed since the pages were loaded (here or in the player). */
const stars = new Map<string, boolean>();
/** Ratings changed since the pages were loaded. */
const ratings = new Map<string, number>();
/** Songs and radio stations go to the player; the rest open a page. */
const playable = (it: NdItem) => it.kind === 'song' || it.kind === 'radio';
const starrable = (it: NdItem) => it.kind === 'song' || it.kind === 'album' || it.kind === 'artist';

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

/** Play / next / queue for any item. A song played from a list plays the list from there. */
function act(it: NdItem, mode: NdQueueMode, list: NdItem[] | null): void {
  if (playable(it)) {
    if (mode === 'play' && list) return void enqueue({ mode, songs: list, start: list.indexOf(it) }, it.title);
    return void enqueue({ mode, songs: [it] }, it.title);
  }
  const key = it.kind === 'album' ? 'albumId' : it.kind === 'artist' ? 'artistId' : 'playlistId';
  void enqueue({ mode, [key]: it.id }, it.title);
}

function open(it: NdItem, list: NdItem[] | null): void {
  if (playable(it)) return act(it, 'play', list);
  navigate({ kind: it.kind as 'album' | 'artist' | 'playlist', id: it.id });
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

// ───────── context menu ─────────

function showMenu(x: number, y: number, entries: ([string, () => void] | HTMLElement)[]): void {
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
  menuEl.style.left = `${Math.min(x, innerWidth - r.width - 4)}px`;
  menuEl.style.top = `${Math.min(y, innerHeight - r.height - 4)}px`;
  menuEl.querySelector<HTMLElement>('button')?.focus();
}
function hideMenu(): void {
  menuEl.hidden = true;
}
addEventListener('mousedown', (e) => {
  if (!menuEl.hidden && !menuEl.contains(e.target as Node)) hideMenu();
});
addEventListener('blur', hideMenu);

function itemMenu(it: NdItem, list: NdItem[] | null, x: number, y: number): void {
  const entries: ([string, () => void] | HTMLElement)[] = [
    ['Play', () => act(it, 'play', list)],
    ['Play next', () => act(it, 'next', list)],
    ['Add to playlist', () => act(it, 'queue', list)],
  ];
  if (!playable(it)) entries.unshift(['Open', () => open(it, list)]);
  if (starrable(it)) {
    const on = isStarred(it);
    entries.push([on ? 'Unstar' : 'Star', () => void setStar(it, !on)]);
  }
  if (it.kind === 'song' || it.kind === 'album') entries.push(ratingMenuRow(it));
  if (it.kind !== 'artist' && it.artistId) entries.push([`Go to ${it.artist || 'artist'}`, () => navigate({ kind: 'artist', id: it.artistId! })]);
  if (it.kind === 'song' && it.albumId) entries.push(['Go to album', () => navigate({ kind: 'album', id: it.albumId! })]);
  showMenu(x, y, entries);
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

function interactive(node: HTMLElement, it: NdItem, list: NdItem[] | null): void {
  node.tabIndex = 0;
  node.onclick = () => open(it, list);
  node.onkeydown = (e) => {
    if (e.key === 'Enter') open(it, list);
  };
  node.oncontextmenu = (e) => {
    e.preventDefault();
    itemMenu(it, list, e.clientX, e.clientY);
  };
}

/** A song row; on an album page it shows the track number instead of the cover. */
function row(it: NdItem, list: NdItem[] | null, numbered: boolean): HTMLElement {
  const r = el('div', `row ${it.kind}${numbered ? ' numbered' : ''}`);
  r.dataset.song = it.kind === 'song' ? it.id : '';
  if (it.kind === 'song' && it.id === nowPlaying) r.classList.add('playing');
  const text = el('div');
  text.append(el('div', 't', it.title), el('div', 's', it.subtitle));
  const acts = el('div', 'acts');
  if (starrable(it)) acts.append(starButton(it));
  acts.append(
    iconButton('▶', 'Play', () => act(it, 'play', list)),
    iconButton('⤵', 'Play next', () => act(it, 'next', list)),
    iconButton('+', 'Add to playlist', () => act(it, 'queue', list)),
  );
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
  interactive(r, it, list);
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

function section(s: NdSection, opts: { grid: boolean; numbered?: boolean; letter?: boolean }): HTMLElement {
  const sec = el('section', opts.letter ? 'letter' : '');
  if (s.title) sec.append(el('h2', '', s.title));
  const songs = s.items.filter(playable);
  const body = el('div', s.layout === 'cards' ? (opts.grid ? 'grid' : 'cards') : 'rows');
  body.append(...s.items.map((it) => (s.layout === 'cards' ? card(it) : row(it, songs, !!opts.numbered))));
  sec.append(body);
  return sec;
}

function header(p: NdPage): HTMLElement | null {
  const it = p.head;
  if (!it) return null;
  const h = el('div', `head${it.kind === 'artist' ? ' artist' : ''}`);
  const art = cover(it, 320);
  h.append(art);
  const info = el('div');
  info.append(el('h1', '', it.title));
  const songs = p.sections[0]?.items.filter((x) => x.kind === 'song') ?? [];
  const total = it.duration ?? songs.reduce((a, s) => a + (s.duration ?? 0), 0);
  const n = it.songCount ?? songs.length;
  const sub = [it.kind === 'album' ? it.subtitle : it.kind === 'artist' ? it.subtitle : '', n ? `${n} song${n === 1 ? '' : 's'}` : '', fmt(total)]
    .filter(Boolean)
    .join(' · ');
  if (sub) info.append(el('div', 'sub', sub));
  const actions = el('div', 'actions');
  const play = el('button', 'btn primary', it.kind === 'artist' ? 'Play all' : 'Play');
  play.onclick = () => act(it, 'play', null);
  const next = el('button', 'btn', 'Play next');
  next.onclick = () => act(it, 'next', null);
  const queue = el('button', 'btn', 'Add to playlist');
  queue.onclick = () => act(it, 'queue', null);
  actions.append(play, next, queue);
  if (starrable(it)) {
    const star = starButton(it, 'btn');
    star.onclick = (e) => {
      e.stopPropagation();
      void setStar(it, !isStarred(it));
    };
    actions.append(star);
  }
  if (it.kind === 'album' && it.artistId) {
    const artist = el('button', 'btn', `More by ${it.artist}`);
    artist.onclick = () => navigate({ kind: 'artist', id: it.artistId! });
    actions.append(artist);
  }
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
    case 'search': return nd.search(route.query);
    case 'album': return nd.album(route.id);
    case 'artist': return nd.artist(route.id);
    case 'playlist': return nd.playlist(route.id);
    default: return { sections: [] };
  }
}

async function render(route: Route): Promise<void> {
  const token = ++renderToken;
  hideMenu();
  for (const b of document.querySelectorAll<HTMLButtonElement>('.nav')) {
    const n = b.dataset.nav;
    b.classList.toggle('on', n === route.kind || (route.kind === 'albums' && n === route.list));
  }
  nd.watchPosition(false);
  lyricLines = [];
  if (route.kind === 'connect' || !account.connected) {
    pageEl.replaceChildren(connectForm());
    return;
  }
  if (route.kind === 'lyrics') return renderLyrics(token);
  pageEl.replaceChildren(el('div', 'loading', 'Loading…'));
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
  else if (route.kind === 'artists' || route.kind === 'playlists' || route.kind === 'starred') {
    out.push(el('h1', 'title', route.kind[0].toUpperCase() + route.kind.slice(1)));
  } else if (route.kind === 'radios') out.push(el('h1', 'title', 'Internet radio')); else if (route.kind === 'search') out.push(el('h1', 'title', `Results for "${route.query}"`));
  const h = header(p);
  if (h) out.push(h);
  for (const s of p.sections) {
    out.push(section(s, { grid: route.kind !== 'search', numbered: route.kind === 'album', letter: route.kind === 'artists' }));
  }
  if (route.kind === 'albums' && p.next !== undefined) out.push(moreButton(route.list, p.next, out[out.length - 1]));
  if (!p.sections.some((s) => s.items.length)) {
    const none =
      route.kind === 'search' ? 'No results' : route.kind === 'radios' ? "No radio stations on the server (add them in Navidrome's web UI)" : 'Nothing here';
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
    const p = el('p', '', l.text || '\u00a0');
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
  void render(route);
}

async function goBack(): Promise<void> {
  const prev = history.pop();
  if (!prev) return;
  current = prev.route;
  backBtn.disabled = !history.length;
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
];

document.querySelectorAll<HTMLButtonElement>('.nav').forEach((b) => {
  b.onclick = () => {
    const n = b.dataset.nav!;
    if (n === 'search') {
      q.focus();
      q.select();
    } else if (n === 'artists' || n === 'playlists' || n === 'starred' || n === 'radios' || n === 'lyrics') navigate({ kind: n });
    else navigate({ kind: 'albums', list: n as NdAlbumList });
  };
});
backBtn.onclick = () => void goBack();
addEventListener('keydown', (e) => {
  const typing = document.activeElement instanceof HTMLInputElement;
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
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-8]$/.test(e.key)) {
    // Ctrl+1 recently added, 2 artists, 3 playlists, 4 starred, 5 recently played, 6 most played,
    // 7 radio, 8 lyrics.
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
nd.onNowPlaying((id) => {
  const changed = id !== nowPlaying;
  nowPlaying = id;
  // The lyrics page follows the player to its next song.
  if (changed && current.kind === 'lyrics' && account.connected) void render(current);
  for (const r of pageEl.querySelectorAll<HTMLElement>('.row')) r.classList.toggle('playing', !!id && r.dataset.song === id);
});

void refreshAccount();
