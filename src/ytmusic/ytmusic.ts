// The YouTube Music window: browse and search YouTube Music, and send songs, albums,
// playlists and radios to the player. All data comes through window.ytm (the main process
// talks to YouTube); everything shown is set as text, never as HTML.
import type { YtEnqueueRequest, YtMusicWindowApi } from '../shared/api';
import type { YtAccount, YtItem, YtPage, YtQueueMode, YtSearchFilter, YtSection } from '../shared/ytmusic';

declare global {
  interface Window {
    ytm: YtMusicWindowApi;
  }
}

const ytm = window.ytm;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const pageEl = $<HTMLElement>('page');
const q = $<HTMLInputElement>('q');
const suggestEl = $<HTMLUListElement>('suggest');
const chips = $<HTMLDivElement>('chips');
const backBtn = $<HTMLButtonElement>('back');
const menuEl = $<HTMLDivElement>('menu');
const toastEl = $<HTMLDivElement>('toast');

type Library = 'liked' | 'playlists' | 'albums' | 'artists' | 'songs' | 'history';
type Route =
  | { kind: 'home' }
  | { kind: 'search'; query: string; filter: YtSearchFilter }
  | { kind: 'browse'; id: string; params?: string }
  | { kind: 'library'; which: Library };

let account: YtAccount = { signedIn: false };
let nowPlaying = '';
const history: { route: Route; scroll: number }[] = [];
let current: Route = { kind: 'home' };
let renderToken = 0;

// ───────── helpers ─────────

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function img(src: string | undefined, cls = ''): HTMLElement {
  if (!src) return el('div', `noimg ${cls}`.trim());
  const i = el('img', cls);
  i.src = src;
  i.alt = '';
  i.loading = 'lazy';
  i.referrerPolicy = 'no-referrer';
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

function fmt(sec: number): string {
  if (!sec) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

const playlistOf = (it: YtItem) => it.playlistId ?? (it.browseId?.startsWith('VL') ? it.browseId.slice(2) : undefined);

// ───────── playing ─────────

async function enqueue(req: YtEnqueueRequest, label: string): Promise<void> {
  try {
    const n = await ytm.enqueue(req);
    if (!n) return toast('Nothing playable there', true);
    if (req.mode === 'play') toast(`Playing ${label}`);
    else toast(`${n === 1 ? label : `${n} tracks`} ${req.mode === 'next' ? 'will play next' : 'added to the playlist'}`);
  } catch (err) {
    toast(errText(err), true);
  }
}

/** Plays a song the way YouTube Music does: within its album / playlist page, or as a radio. */
function playSong(it: YtItem, list: YtItem[] | null): void {
  if (!it.videoId) return;
  if (list) {
    const songs = list.filter((x) => x.videoId);
    return void enqueue({ mode: 'play', items: songs, start: songs.indexOf(it) }, it.title);
  }
  void enqueue({ mode: 'play', radio: it.videoId }, it.title);
}

/** Play / next / queue for any item: a song, or a whole album or playlist. */
function act(it: YtItem, mode: YtQueueMode, list: YtItem[] | null): void {
  if (it.videoId) {
    if (mode === 'play') return playSong(it, list);
    return void enqueue({ mode, items: [it] }, it.title);
  }
  const pl = playlistOf(it);
  if (pl) return void enqueue({ mode, playlistId: pl }, it.title);
  if (it.kind === 'artist' && it.browseId) {
    // An artist plays as their mix (the artist page's "Mix" button).
    void ytm.browse(it.browseId).then(
      (p) => (p.radio ? enqueue({ mode, queue: p.radio }, `${it.title} mix`) : toast('No mix for this artist', true)),
      (err) => toast(errText(err), true),
    );
  }
}

function open(it: YtItem, list: YtItem[] | null): void {
  if (it.videoId) return playSong(it, list);
  if (it.browseId) navigate({ kind: 'browse', id: it.browseId, params: it.browseParams });
}

// ───────── liking ─────────

/** Like status changed since the pages were loaded (here, in the player, or looked up). */
const likes = new Map<string, boolean>();
const isLiked = (it: YtItem) => !!it.videoId && (likes.get(it.videoId) ?? it.liked ?? false);

async function setLike(it: YtItem, liked: boolean): Promise<void> {
  if (!it.videoId) return;
  try {
    const now = await ytm.setLike(it.videoId, liked);
    toast(now ? `Liked "${it.title}"` : `Removed "${it.title}" from your liked songs`);
  } catch (err) {
    toast(errText(err), true);
  }
}

function showLike(videoId: string, liked: boolean): void {
  likes.set(videoId, liked);
  for (const b of pageEl.querySelectorAll<HTMLButtonElement>('.row .like')) {
    if (b.closest<HTMLElement>('.row')?.dataset.video === videoId) paintLike(b, liked);
  }
}

function paintLike(b: HTMLButtonElement, liked: boolean): void {
  b.classList.toggle('on', liked);
  b.textContent = liked ? '♥' : '♡';
  b.title = liked ? 'Remove from liked songs' : 'Like';
  b.setAttribute('aria-label', b.title);
  b.setAttribute('aria-pressed', String(liked));
}

// ───────── context menu ─────────

function showMenu(x: number, y: number, entries: [string, () => void][]): void {
  menuEl.replaceChildren(
    ...entries.map(([label, fn]) => {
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
  (menuEl.firstElementChild as HTMLElement | null)?.focus();
}
function hideMenu(): void {
  menuEl.hidden = true;
}
addEventListener('mousedown', (e) => {
  if (!menuEl.hidden && !menuEl.contains(e.target as Node)) hideMenu();
});
addEventListener('blur', hideMenu);

function itemMenu(it: YtItem, list: YtItem[] | null, x: number, y: number): void {
  const entries: [string, () => void][] = [
    ['Play', () => act(it, 'play', list)],
    ['Play next', () => act(it, 'next', list)],
    ['Add to playlist', () => act(it, 'queue', list)],
  ];
  if (it.videoId) entries.push(['Start radio', () => void enqueue({ mode: 'play', radio: it.videoId }, `${it.title} radio`)]);
  if (it.videoId && account.signedIn) {
    const liked = isLiked(it);
    entries.push([liked ? 'Remove from liked songs' : 'Like', () => void setLike(it, !liked)]);
  }
  for (const a of it.artists) if (a.id) entries.push([`Go to ${a.name}`, () => navigate({ kind: 'browse', id: a.id! })]);
  if (it.album?.id) entries.push([`Go to album`, () => navigate({ kind: 'browse', id: it.album!.id! })]);
  if (!it.videoId && it.browseId) entries.unshift(['Open', () => open(it, list)]);
  showMenu(x, y, entries);
}

// ───────── rendering ─────────

const ICON_PLAY = '▶';
const ICON_NEXT = '⤵';
const ICON_QUEUE = '+';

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

function row(it: YtItem, list: YtItem[] | null): HTMLElement {
  const r = el('div', `row ${it.kind}`);
  r.tabIndex = 0;
  r.dataset.video = it.videoId ?? '';
  if (it.videoId && it.videoId === nowPlaying) r.classList.add('playing');
  const text = el('div');
  text.append(el('div', 't', it.title), el('div', 's', it.subtitle));
  const acts = el('div', 'acts');
  if (it.videoId && account.signedIn) {
    const heart = iconButton('', '', () => void setLike(it, !isLiked(it)));
    heart.classList.add('like');
    paintLike(heart, isLiked(it));
    acts.append(heart);
  }
  if (it.videoId || playlistOf(it)) {
    acts.append(
      iconButton(ICON_PLAY, 'Play', () => act(it, 'play', list)),
      iconButton(ICON_NEXT, 'Play next', () => act(it, 'next', list)),
      iconButton(ICON_QUEUE, 'Add to playlist', () => act(it, 'queue', list)),
    );
  }
  r.append(img(it.thumbnail), text, el('div', 'd', fmt(it.duration)), acts);
  r.onclick = () => open(it, list);
  r.onkeydown = (e) => {
    if (e.key === 'Enter') open(it, list);
  };
  r.oncontextmenu = (e) => {
    e.preventDefault();
    itemMenu(it, list, e.clientX, e.clientY);
  };
  return r;
}

function card(it: YtItem, list: YtItem[] | null): HTMLElement {
  const c = el('div', `card ${it.kind}`);
  c.tabIndex = 0;
  const art = el('div', 'art');
  art.append(img(it.thumbnail));
  if (it.videoId || playlistOf(it) || it.kind === 'artist') {
    art.append(iconButton(ICON_PLAY, it.kind === 'artist' ? 'Play mix' : 'Play', () => act(it, 'play', list)));
    (art.lastElementChild as HTMLElement).className = 'play';
  }
  c.append(art, el('div', 't', it.title), el('div', 's', it.subtitle));
  c.onclick = () => open(it, list);
  c.onkeydown = (e) => {
    if (e.key === 'Enter') open(it, list);
  };
  c.oncontextmenu = (e) => {
    e.preventDefault();
    itemMenu(it, list, e.clientX, e.clientY);
  };
  return c;
}

/** Songs on an album or playlist page play as that list; elsewhere a song starts its radio. */
function section(s: YtSection, collection: boolean, grid = false): HTMLElement {
  const sec = el('section');
  if (s.title || s.more) {
    const h = el('h2', '', s.title || '');
    if (s.more) {
      const all = el('button', 'all', 'See all');
      all.onclick = () => navigate({ kind: 'browse', id: s.more!.browseId, params: s.more!.params });
      h.append(all);
    }
    sec.append(h);
  }
  const list = collection ? s.items : null;
  const body = el('div', s.layout === 'cards' ? (grid ? 'grid' : 'cards') : 'rows');
  const add = (items: YtItem[]) => body.append(...items.map((it) => (s.layout === 'cards' ? card(it, list) : row(it, list))));
  add(s.items);
  sec.append(body);
  if (s.continuation) {
    let token: string | undefined = s.continuation;
    const more = el('button', 'btn more', 'Load more');
    more.onclick = async () => {
      if (!token) return;
      more.disabled = true;
      more.textContent = 'Loading…';
      try {
        const m = await ytm.more(token);
        s.items.push(...m.items);
        add(m.items);
        token = m.continuation;
      } catch (err) {
        toast(errText(err), true);
      }
      more.disabled = false;
      more.textContent = 'Load more';
      more.hidden = !token;
    };
    sec.append(more);
  }
  return sec;
}

function header(p: YtPage, route: Route): HTMLElement | null {
  if (!p.title) return null;
  const isArtist = route.kind === 'browse' && /^(UC|MPLA)/.test(route.id);
  const h = el('div', `head${isArtist ? ' artist' : ''}`);
  if (p.thumbnail) h.append(img(p.thumbnail));
  const info = el('div');
  info.append(el('h1', '', p.title));
  if (p.subtitle) info.append(el('div', 'sub', p.subtitle));
  if (p.description) {
    const d = el('p', 'desc', p.description);
    d.title = 'Show more';
    d.onclick = () => d.classList.toggle('open');
    info.append(d);
  }
  const actions = el('div', 'actions');
  const label = p.title;
  if (p.play?.playlistId && !p.play.videoId) {
    const play = el('button', 'btn primary', 'Play');
    play.onclick = () => void enqueue({ mode: 'play', playlistId: p.play!.playlistId }, label);
    const next = el('button', 'btn', 'Play next');
    next.onclick = () => void enqueue({ mode: 'next', playlistId: p.play!.playlistId }, label);
    const queue = el('button', 'btn', 'Add to playlist');
    queue.onclick = () => void enqueue({ mode: 'queue', playlistId: p.play!.playlistId }, label);
    actions.append(play, next, queue);
  } else if (p.play) {
    const play = el('button', 'btn primary', 'Shuffle');
    play.onclick = () => void enqueue({ mode: 'play', queue: p.play }, label);
    actions.append(play);
  }
  if (p.radio) {
    const radio = el('button', 'btn', isArtist ? 'Mix' : 'Radio');
    radio.onclick = () => void enqueue({ mode: 'play', queue: p.radio }, `${label} ${isArtist ? 'mix' : 'radio'}`);
    actions.append(radio);
  }
  if (actions.childElementCount) info.append(actions);
  h.append(info);
  return h;
}

function signInBanner(): HTMLElement {
  const b = el('div', 'banner');
  b.append(el('p', '', 'Sign in with your Google account to see your library, liked songs and your own recommendations. Your password goes to Google only.'));
  const btn = el('button', 'btn primary', 'Sign in');
  btn.onclick = () => ytm.signIn();
  b.append(btn);
  return b;
}

const isCollection = (r: Route) =>
  (r.kind === 'browse' && /^(MPRE|VL|OLAK)/.test(r.id)) || (r.kind === 'library' && (r.which === 'liked' || r.which === 'songs' || r.which === 'history'));

async function render(route: Route): Promise<void> {
  const token = ++renderToken;
  hideMenu();
  chips.hidden = route.kind !== 'search';
  for (const b of chips.querySelectorAll<HTMLButtonElement>('button')) b.classList.toggle('on', route.kind === 'search' && b.dataset.filter === route.filter);
  for (const b of document.querySelectorAll<HTMLButtonElement>('.nav')) {
    const n = b.dataset.nav;
    b.classList.toggle('on', n === route.kind || (route.kind === 'library' && n === route.which));
  }
  pageEl.replaceChildren(el('div', 'loading', 'Loading…'));
  let p: YtPage;
  try {
    p =
      route.kind === 'home'
        ? await ytm.home()
        : route.kind === 'search'
          ? await ytm.search(route.query, route.filter)
          : route.kind === 'library'
            ? await ytm.library(route.which)
            : await ytm.browse(route.id, route.params);
  } catch (err) {
    if (token !== renderToken) return;
    pageEl.replaceChildren(el('div', 'error', `Could not load this page: ${errText(err)}`));
    return;
  }
  if (token !== renderToken) return;
  const out: HTMLElement[] = [];
  if (!account.signedIn && (route.kind === 'home' || route.kind === 'library')) out.push(signInBanner());
  const h = header(p, route);
  if (h) out.push(h);
  const collection = isCollection(route);
  const grid = route.kind === 'library' || (route.kind === 'browse' && p.sections.length === 1);
  p.sections.forEach((s, i) => out.push(section(s, collection && i === 0, grid)));
  if (!p.sections.length) out.push(el('div', 'empty', route.kind === 'search' ? 'No results' : 'Nothing here'));
  pageEl.replaceChildren(...out);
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

// ───────── search box ─────────

let suggestTimer = 0;
let suggestSel = -1;
function closeSuggest(): void {
  suggestEl.hidden = true;
  suggestSel = -1;
}
function runSearch(query: string): void {
  closeSuggest();
  const text = query.trim();
  if (!text) return;
  q.value = text;
  const filter = current.kind === 'search' ? current.filter : 'all';
  navigate({ kind: 'search', query: text, filter });
}
q.addEventListener('input', () => {
  clearTimeout(suggestTimer);
  const text = q.value;
  if (!text.trim()) return closeSuggest();
  suggestTimer = window.setTimeout(async () => {
    const list = await ytm.suggestions(text).catch(() => [] as string[]);
    if (q.value !== text || !list.length) return closeSuggest();
    suggestEl.replaceChildren(
      ...list.map((s) => {
        const li = el('li', '', s);
        li.setAttribute('role', 'option');
        li.onmousedown = (e) => {
          e.preventDefault();
          runSearch(s);
        };
        return li;
      }),
    );
    suggestSel = -1;
    suggestEl.hidden = false;
  }, 180);
});
q.addEventListener('keydown', (e) => {
  const items = [...suggestEl.children] as HTMLElement[];
  if (suggestEl.hidden || !items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    // -1 = back in the text box.
    const n = items.length;
    suggestSel = e.key === 'ArrowDown' ? (suggestSel + 1 >= n ? -1 : suggestSel + 1) : suggestSel < 0 ? n - 1 : suggestSel - 1;
    items.forEach((li, i) => li.classList.toggle('sel', i === suggestSel));
  } else if (e.key === 'Escape') {
    e.stopPropagation();
    closeSuggest();
  }
});
q.addEventListener('blur', () => setTimeout(closeSuggest, 100));
$<HTMLFormElement>('searchform').addEventListener('submit', (e) => {
  e.preventDefault();
  const sel = suggestEl.hidden ? null : (suggestEl.children[suggestSel] as HTMLElement | undefined);
  runSearch(sel?.textContent ?? q.value);
});
chips.addEventListener('click', (e) => {
  const f = (e.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.filter as YtSearchFilter | undefined;
  if (f && current.kind === 'search' && f !== current.filter) navigate({ kind: 'search', query: current.query, filter: f });
});

// ───────── navigation, account ─────────

document.querySelectorAll<HTMLButtonElement>('.nav').forEach((b) => {
  b.onclick = () => {
    const n = b.dataset.nav!;
    if (n === 'home') navigate({ kind: 'home' });
    else if (n === 'search') {
      q.focus();
      q.select();
    } else navigate({ kind: 'library', which: n as Library });
  };
});
backBtn.onclick = () => void goBack();
addEventListener('keydown', (e) => {
  if ((e.altKey && e.key === 'ArrowLeft') || (e.key === 'Backspace' && document.activeElement === document.body)) {
    e.preventDefault();
    void goBack();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    q.focus();
    q.select();
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
    e.preventDefault();
    close();
  } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-7]$/.test(e.key)) {
    // Ctrl+1 home, Ctrl+2… the library pages (signed in).
    e.preventDefault();
    const n = Number(e.key);
    if (n === 1) navigate({ kind: 'home' });
    else if (account.signedIn) navigate({ kind: 'library', which: LIBRARY_KEYS[n - 2] });
  } else if (e.key === 'Escape') {
    // Esc closes a menu or the suggestions first, then leaves the search box, then closes the window.
    if (!menuEl.hidden) hideMenu();
    else if (document.activeElement === q) q.blur();
    else close();
  }
});
const LIBRARY_KEYS: Library[] = ['liked', 'playlists', 'albums', 'artists', 'songs', 'history'];
ytm.onFocusSearch(() => {
  q.focus();
  q.select();
});
addEventListener('mouseup', (e) => {
  if (e.button === 3) void goBack();
});

const signBtn = $<HTMLButtonElement>('sign');
signBtn.onclick = async () => {
  if (!account.signedIn) return ytm.signIn();
  if (!confirm('Sign out of YouTube Music in this player?')) return;
  await ytm.signOut();
};

async function refreshAccount(): Promise<void> {
  const was = account.signedIn;
  account = await ytm.account().catch(() => ({ signedIn: false }) as YtAccount);
  likes.clear();
  $<HTMLElement>('libnav').hidden = !account.signedIn;
  $<HTMLElement>('who').textContent = account.signedIn ? account.name ?? 'Signed in' : 'Not signed in';
  const av = $<HTMLImageElement>('avatar');
  av.hidden = !account.photo;
  if (account.photo) av.src = account.photo;
  signBtn.textContent = account.signedIn ? 'Sign out' : 'Sign in';
  if (was !== account.signedIn) navigate({ kind: 'home' }, false);
}

ytm.onAccountChanged(() => void refreshAccount());
const adbar = $<HTMLDivElement>('adbar');
const skipAd = $<HTMLButtonElement>('skipad');
skipAd.onclick = () => ytm.skipAd();
ytm.onAd((ad, skippable) => {
  adbar.hidden = !ad;
  skipAd.hidden = !skippable;
});
ytm.onLiked(showLike);
ytm.onNowPlaying((id) => {
  nowPlaying = id;
  for (const r of pageEl.querySelectorAll<HTMLElement>('.row')) r.classList.toggle('playing', !!id && r.dataset.video === id);
});

void refreshAccount().then(() => {
  if (!pageEl.childElementCount) navigate({ kind: 'home' }, false);
});
