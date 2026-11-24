// YouTube Music (and Navidrome) browsing inside a skin: a compact, text-only panel (search, home,
// the library, album / artist / playlist pages, lyrics) that takes the skin's colours and font.
// Used by the SDK in native skins ([data-library], or a window of the skin's own) and by the WMP
// runtime. Navidrome answers the same calls ("nd." in front) in YouTube Music's shapes.
// It builds everything with DOM calls and sets text as text; it only touches `root`.
import type { YtEnqueueRequest } from '../shared/api';
import type { YtAccount, YtItem, YtLyrics, YtMore, YtPage, YtQueueMode, YtSearchFilter, YtSection } from '../shared/ytmusic';

/** Where the data comes from (the player, through the skin protocol or window.api). */
export interface LibrarySource {
  call(method: 'account'): Promise<YtAccount>;
  call(method: 'home'): Promise<YtPage>;
  call(method: 'search', query: string, filter: YtSearchFilter): Promise<YtPage>;
  call(method: 'browse', id: string, params?: string): Promise<YtPage>;
  call(method: 'library', which: string): Promise<YtPage>;
  call(method: 'more', token: string): Promise<YtMore>;
  call(method: 'enqueue', req: YtEnqueueRequest): Promise<number>;
  call(method: 'lyrics', videoId: string): Promise<YtLyrics | null>;
  /** The YouTube Music (or, as "nd:<id>", Navidrome) song playing, and where in it. */
  nowPlaying(): { videoId: string; position: number } | null;
  /** YouTube Music is turned on. */
  enabled(): boolean;
  /** Navidrome is turned on (the panel can switch to it). */
  ndEnabled?(): boolean;
}

type Source = 'yt' | 'nd';

/** Colours (any CSS colour) and font. Missing ones come from the root element's CSS variables. */
export interface LibraryTheme {
  bg?: string;
  fg?: string;
  muted?: string;
  selBg?: string;
  selFg?: string;
  line?: string;
  font?: string;
}

export interface LibraryPanel {
  focusSearch(): void;
  setTheme(t: LibraryTheme): void;
  refresh(): void;
  destroy(): void;
}

type Route =
  | { kind: 'home' }
  | { kind: 'search'; query: string }
  | { kind: 'browse'; id: string; params?: string }
  | { kind: 'library'; which: string }
  | { kind: 'lyrics' };

const STYLE = `
.skl{--skl-bg:#000;--skl-fg:#0f0;--skl-muted:#7a7;--skl-sel-bg:#00a;--skl-sel-fg:#fff;--skl-line:#333;--skl-font:11px Arial,sans-serif;
  box-sizing:border-box;position:relative;display:flex;flex-direction:column;width:100%;height:100%;overflow:hidden;background:var(--skl-bg);color:var(--skl-fg);font:var(--skl-font);text-align:left;user-select:none}
.skl *{box-sizing:border-box}
.skl,.skl div,.skl span,.skl p,.skl button,.skl input{position:static!important;background-image:none!important}
.skl .skl-menu{position:absolute!important}
.skl button{font:inherit;color:inherit;background:none;border:1px solid var(--skl-line);padding:0 5px;margin:0;cursor:pointer;line-height:1.5}
.skl button:hover,.skl button.on{background:var(--skl-sel-bg);color:var(--skl-sel-fg)}
.skl button:disabled{opacity:.4;cursor:default}
.skl-top{display:flex;gap:3px;padding:3px;border-bottom:1px solid var(--skl-line);flex:none}
.skl-top input{flex:1;min-width:0;font:inherit;color:var(--skl-fg);background:var(--skl-bg);border:1px solid var(--skl-line);padding:1px 4px;outline:none}
.skl-top input:focus{border-color:var(--skl-fg)}
.skl-tabs{display:flex;flex-wrap:wrap;gap:2px;padding:2px 3px;border-bottom:1px solid var(--skl-line);flex:none}
.skl-tabs button{border:0}
.skl-body{flex:1;overflow-y:auto;overflow-x:hidden;outline:none;padding-bottom:4px}
.skl-head{padding:4px 5px;border-bottom:1px solid var(--skl-line)}
.skl-title{font-weight:bold}
.skl-sub,.skl-note,.skl-sec{color:var(--skl-muted)}
.skl-acts{display:flex;flex-wrap:wrap;gap:3px;margin-top:3px}
.skl-sec{padding:5px 5px 1px;font-weight:bold;text-transform:uppercase;font-size:.9em}
.skl-row{display:flex;gap:6px;padding:1px 5px;white-space:nowrap;cursor:default}
.skl-row .skl-t{flex:none;max-width:60%;overflow:hidden;text-overflow:ellipsis}
.skl-row .skl-s{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--skl-muted)}
.skl-row .skl-d{flex:none;color:var(--skl-muted)}
.skl-row.sel{background:var(--skl-sel-bg);color:var(--skl-sel-fg)}
.skl-row.sel .skl-s,.skl-row.sel .skl-d{color:inherit}
.skl-row.playing .skl-t{font-weight:bold}
.skl-note{padding:6px 5px}
.skl-more{margin:3px 5px}
.skl-menu{position:absolute;z-index:10;background:var(--skl-bg);border:1px solid var(--skl-fg);display:flex;flex-direction:column;min-width:120px}
.skl-menu button{border:0;text-align:left;padding:1px 8px}
.skl-lyrics p{margin:0;padding:1px 6px;white-space:pre-wrap}
.skl-lyrics.synced p{color:var(--skl-muted)}
.skl-lyrics.synced p.now{color:var(--skl-fg);font-weight:bold}
`;

const LIBRARY_TABS: [string, string][] = [
  ['liked', 'Liked'],
  ['playlists', 'Playlists'],
  ['albums', 'Albums'],
  ['artists', 'Artists'],
];
const ND_TABS: [string, string][] = [
  ['starred', 'Starred'],
  ['playlists', 'Playlists'],
  ['albums', 'Albums'],
  ['artists', 'Artists'],
];
const NAMES: Record<Source, string> = { yt: 'YouTube Music', nd: 'Navidrome' };
const fmt = (sec: number) => (sec ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '');
const errText = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const playlistOf = (it: YtItem) => it.playlistId ?? (it.browseId?.startsWith('VL') ? it.browseId.slice(2) : undefined);
const isCollection = (r: Route) => (r.kind === 'browse' && /^(MPRE|VL|OLAK|ndal:|ndpl:)/.test(r.id)) || (r.kind === 'library' && r.which === 'liked');

export function mountLibraryPanel(root: HTMLElement, src: LibrarySource, theme: LibraryTheme = {}): LibraryPanel {
  const doc = root.ownerDocument;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const button = (label: string, title: string, fn: () => void) => {
    const b = el('button', '', label);
    b.title = title;
    b.onclick = (e) => {
      e.stopPropagation();
      fn();
    };
    return b;
  };

  const panel = el('div', 'skl');
  // The panel sits in the skin: keep the skin's window dragging and shortcuts out of it.
  panel.dataset.noDrag = '';
  const top = el('div', 'skl-top');
  const back = button('◂', 'Back (Backspace)', () => goBack());
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Search YouTube Music';
  input.spellcheck = false;
  // YouTube Music or Navidrome, when both are on.
  const which = button('', 'Switch between YouTube Music and Navidrome', () => setSource(source === 'yt' ? 'nd' : 'yt'));
  top.append(back, input, which);
  const tabs = el('div', 'skl-tabs');
  const body = el('div', 'skl-body');
  body.tabIndex = 0;
  const status = el('div', 'skl-note');
  // The stylesheet travels with the panel (skins move their windows' elements between documents).
  const style = el('style');
  style.textContent = STYLE;
  panel.append(style, top, tabs, body);
  root.replaceChildren(panel);
  if (getComputedStyle(root).position === 'static') root.style.position = 'relative';

  let account: YtAccount = { signedIn: false };
  let source: Source = !src.enabled() && src.ndEnabled?.() ? 'nd' : 'yt';
  const on = (s: Source) => (s === 'nd' ? !!src.ndEnabled?.() : src.enabled());
  /** The selected service's call ("nd.home" for Navidrome). */
  const call = ((method: string, ...args: unknown[]) =>
    (src.call as (m: string, ...a: unknown[]) => Promise<unknown>)(source === 'nd' ? `nd.${method}` : method, ...args)) as LibrarySource['call'];
  let route: Route = { kind: 'home' };
  const history: Route[] = [];
  let token = 0;
  /** The rows on screen, in order, for the keyboard. */
  let rows: { it: YtItem; node: HTMLElement; list: YtItem[] | null }[] = [];
  let sel = -1;
  let menu: HTMLElement | null = null;
  let lyricLines: { start: number; node: HTMLElement }[] = [];
  let lyricTimer = 0;
  let lyricNow = -1;

  const setTheme = (t: LibraryTheme) => {
    const set = (k: string, v?: string) => v && panel.style.setProperty(k, v);
    set('--skl-bg', t.bg);
    set('--skl-fg', t.fg);
    set('--skl-muted', t.muted);
    set('--skl-sel-bg', t.selBg);
    set('--skl-sel-fg', t.selFg);
    set('--skl-line', t.line);
    set('--skl-font', t.font);
  };
  setTheme(theme);

  const note = (text: string) => body.replaceChildren(el('div', 'skl-note', text));

  function setSource(s: Source): void {
    if (s === source || !on(s)) return;
    source = s;
    history.length = 0;
    route = { kind: 'home' };
    account = { signedIn: false };
    loadAccount();
    void render();
  }
  function loadAccount(): void {
    const from = source;
    void call('account').then(
      (a) => {
        if (from !== source) return;
        account = a;
        drawTabs();
      },
      () => undefined,
    );
  }

  function drawTabs(): void {
    // Switched off meanwhile: the other one, if it's on.
    if (!on(source) && on(source === 'yt' ? 'nd' : 'yt')) source = source === 'yt' ? 'nd' : 'yt';
    which.hidden = !(src.enabled() && src.ndEnabled?.());
    which.textContent = source === 'yt' ? 'YT' : 'ND';
    which.title = `${NAMES[source]} (click for ${NAMES[source === 'yt' ? 'nd' : 'yt']})`;
    input.placeholder = `Search ${NAMES[source]}`;
    const all: [string, string, Route][] = [
      ['home', 'Home', { kind: 'home' }],
      ...(account.signedIn ? (source === 'nd' ? ND_TABS : LIBRARY_TABS).map(([w, l]): [string, string, Route] => [w, l, { kind: 'library', which: w }]) : []),
      ['lyrics', 'Lyrics', { kind: 'lyrics' }],
    ];
    tabs.replaceChildren(
      ...all.map(([key, label, r]) => {
        const b = button(label, label, () => navigate(r));
        const cur = route.kind === 'library' ? route.which : route.kind;
        b.classList.toggle('on', cur === key);
        return b;
      }),
    );
  }

  async function enqueue(req: YtEnqueueRequest): Promise<void> {
    try {
      const n = await call('enqueue', req);
      if (!n) flash('Nothing playable there');
    } catch (err) {
      flash(errText(err));
    }
  }
  function flash(text: string): void {
    status.textContent = text;
    body.prepend(status);
    setTimeout(() => status.remove(), 4000);
  }

  /** Songs on album / playlist pages play as that list; elsewhere a song starts its radio. */
  function act(it: YtItem, mode: YtQueueMode, list: YtItem[] | null): void {
    if (it.videoId) {
      if (mode !== 'play') return void enqueue({ mode, items: [it] });
      if (list) {
        const songs = list.filter((x) => x.videoId);
        return void enqueue({ mode: 'play', items: songs, start: songs.indexOf(it) });
      }
      return void enqueue({ mode: 'play', radio: it.videoId });
    }
    const pl = playlistOf(it);
    if (pl) return void enqueue({ mode, playlistId: pl });
    if (it.kind === 'artist' && it.browseId) {
      void call('browse', it.browseId).then((p) => (p.radio ? enqueue({ mode, queue: p.radio }) : flash('No mix for this artist')), (err) => flash(errText(err)));
    }
  }
  function open(it: YtItem, list: YtItem[] | null): void {
    if (it.videoId) return act(it, 'play', list);
    if (it.browseId) navigate({ kind: 'browse', id: it.browseId, params: it.browseParams });
  }

  function hideMenu(): void {
    menu?.remove();
    menu = null;
  }
  function showMenu(it: YtItem, list: YtItem[] | null, x: number, y: number): void {
    hideMenu();
    const entries: [string, () => void][] = [];
    if (!it.videoId && it.browseId) entries.push(['Open', () => open(it, list)]);
    if (it.videoId || playlistOf(it) || it.kind === 'artist') {
      entries.push(['Play', () => act(it, 'play', list)], ['Play next', () => act(it, 'next', list)], ['Add to playlist', () => act(it, 'queue', list)]);
    }
    if (it.videoId && source === 'yt') entries.push(['Start radio', () => void enqueue({ mode: 'play', radio: it.videoId })]);
    for (const a of it.artists) if (a.id) entries.push([`Go to ${a.name}`, () => navigate({ kind: 'browse', id: a.id! })]);
    if (it.album?.id) entries.push(['Go to album', () => navigate({ kind: 'browse', id: it.album!.id! })]);
    if (!entries.length) return;
    menu = el('div', 'skl-menu');
    for (const [label, fn] of entries) {
      const b = el('button', '', label);
      b.onclick = (e) => {
        e.stopPropagation();
        hideMenu();
        fn();
      };
      menu.append(b);
    }
    panel.append(menu);
    const pr = panel.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(0, Math.min(x - pr.left, pr.width - mr.width))}px`;
    menu.style.top = `${Math.max(0, Math.min(y - pr.top, pr.height - mr.height))}px`;
  }

  function select(i: number, scroll = true): void {
    rows[sel]?.node.classList.remove('sel');
    sel = Math.max(-1, Math.min(rows.length - 1, i));
    const r = rows[sel];
    if (!r) return;
    r.node.classList.add('sel');
    if (scroll) r.node.scrollIntoView({ block: 'nearest' });
  }

  function row(it: YtItem, list: YtItem[] | null): HTMLElement {
    const r = el('div', 'skl-row');
    const kind = it.videoId ? '' : it.kind === 'album' ? 'Album' : it.kind === 'artist' ? 'Artist' : it.kind === 'playlist' ? 'Playlist' : '';
    // The length has its own column: not again at the end of the subtitle.
    const len = fmt(it.duration);
    const sub = len && it.subtitle.endsWith(` • ${len}`) ? it.subtitle.slice(0, -len.length - 3) : it.subtitle;
    r.append(el('span', 'skl-t', it.title), el('span', 'skl-s', sub || kind), el('span', 'skl-d', len));
    const playing = src.nowPlaying()?.videoId;
    if (it.videoId && it.videoId === playing) r.classList.add('playing');
    const i = rows.length;
    rows.push({ it, node: r, list });
    r.onclick = () => select(i, false);
    r.ondblclick = () => open(it, list);
    r.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      select(i, false);
      showMenu(it, list, e.clientX, e.clientY);
    };
    return r;
  }

  function section(s: YtSection, list: YtItem[] | null): HTMLElement[] {
    const out: HTMLElement[] = [];
    if (s.title) out.push(el('div', 'skl-sec', s.title));
    const holder = el('div');
    holder.append(...s.items.map((it) => row(it, list)));
    out.push(holder);
    if (s.continuation) {
      let next: string | undefined = s.continuation;
      const more = button('Load more', 'Load more', async () => {
        if (!next) return;
        more.disabled = true;
        try {
          const m = await call('more', next);
          s.items.push(...m.items);
          holder.append(...m.items.map((it) => row(it, list ? s.items : null)));
          next = m.continuation;
        } catch (err) {
          flash(errText(err));
        }
        more.disabled = false;
        more.hidden = !next;
      });
      more.className = 'skl-more';
      out.push(more);
    }
    return out;
  }

  function header(p: YtPage): HTMLElement | null {
    if (!p.title) return null;
    const h = el('div', 'skl-head');
    h.append(el('div', 'skl-title', p.title));
    if (p.subtitle) h.append(el('div', 'skl-sub', p.subtitle));
    const acts = el('div', 'skl-acts');
    const pl = p.play?.playlistId && !p.play.videoId ? p.play.playlistId : undefined;
    if (pl) {
      acts.append(
        button('Play', 'Play', () => void enqueue({ mode: 'play', playlistId: pl })),
        button('Play next', 'Play next', () => void enqueue({ mode: 'next', playlistId: pl })),
        button('Add', 'Add to the playlist', () => void enqueue({ mode: 'queue', playlistId: pl })),
      );
    } else if (p.play) {
      acts.append(button('Shuffle', 'Shuffle', () => void enqueue({ mode: 'play', queue: p.play })));
    }
    if (p.radio) acts.append(button('Radio', 'Radio', () => void enqueue({ mode: 'play', queue: p.radio })));
    if (acts.childElementCount) h.append(acts);
    return h;
  }

  function stopLyrics(): void {
    clearInterval(lyricTimer);
    lyricTimer = 0;
    lyricLines = [];
    lyricNow = -1;
  }

  async function renderLyrics(my: number): Promise<void> {
    const now = src.nowPlaying();
    if (!now) return note('Play a song from YouTube Music or Navidrome to see its lyrics here.');
    // The playing song's service answers, whichever one the panel shows.
    const fromNd = now.videoId.startsWith('nd:');
    if (!on(fromNd ? 'nd' : 'yt')) return note(`${NAMES[fromNd ? 'nd' : 'yt']} is turned off (right-click → Settings).`);
    note('Loading…');
    let ly: YtLyrics | null;
    try {
      ly = await (src.call as (m: string, ...a: unknown[]) => Promise<YtLyrics | null>)(fromNd ? 'nd.lyrics' : 'lyrics', now.videoId);
    } catch (err) {
      if (my === token) note(`Could not load the lyrics: ${errText(err)}`);
      return;
    }
    if (my !== token) return;
    if (!ly || !ly.lines.some((l) => l.text.trim())) return note(`${NAMES[fromNd ? 'nd' : 'yt']} has no lyrics for this song.`);
    const box = el('div', `skl-lyrics${ly.synced ? ' synced' : ''}`);
    for (const l of ly.lines) {
      const p = el('p', '', l.text || ' ');
      box.append(p);
      if (ly.synced && l.start !== undefined) lyricLines.push({ start: l.start, node: p });
    }
    body.replaceChildren(box);
    if (ly.source) body.append(el('div', 'skl-note', ly.source));
    const videoId = now.videoId;
    if (lyricLines.length) {
      lyricTimer = (doc.defaultView ?? window).setInterval(() => {
        const n = src.nowPlaying();
        if (!n || n.videoId !== videoId) return;
        let i = -1;
        while (i + 1 < lyricLines.length && lyricLines[i + 1].start <= n.position + 0.2) i++;
        if (i === lyricNow) return;
        lyricLines[lyricNow]?.node.classList.remove('now');
        lyricNow = i;
        const cur = lyricLines[i]?.node;
        if (!cur) return;
        cur.classList.add('now');
        cur.scrollIntoView({ block: 'center' });
      }, 250);
    }
  }

  async function render(): Promise<void> {
    const my = ++token;
    hideMenu();
    stopLyrics();
    rows = [];
    sel = -1;
    back.disabled = !history.length;
    drawTabs();
    if (!on(source)) return note(`${NAMES[source]} is turned off (right-click → Settings).`);
    if (route.kind === 'lyrics') return renderLyrics(my);
    note('Loading…');
    let p: YtPage;
    try {
      const r = route;
      p =
        r.kind === 'home'
          ? await call('home')
          : r.kind === 'search'
            ? await call('search', r.query, 'all')
            : r.kind === 'library'
              ? await call('library', r.which)
              : await call('browse', r.id, r.params);
    } catch (err) {
      if (my === token) note(`Could not load this page: ${errText(err)}`);
      return;
    }
    if (my !== token) return;
    const out: HTMLElement[] = [];
    const h = header(p);
    if (h) out.push(h);
    const collection = isCollection(route);
    p.sections.forEach((s, i) => out.push(...section(s, collection && i === 0 ? s.items : null)));
    if (!p.sections.length) out.push(el('div', 'skl-note', route.kind === 'search' ? 'No results' : 'Nothing here'));
    body.replaceChildren(...out);
    body.scrollTop = 0;
  }

  function navigate(r: Route): void {
    history.push(route);
    if (history.length > 50) history.shift();
    route = r;
    void render();
  }
  function goBack(): void {
    const prev = history.pop();
    if (!prev) return;
    route = prev;
    void render();
  }

  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the skin's own hotkeys (Winamp's z x c v b) stay out of the box
    if (e.key === 'Enter' && input.value.trim()) navigate({ kind: 'search', query: input.value.trim().slice(0, 300) });
    else if (e.key === 'Escape') input.blur();
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      body.focus();
      select(0);
    }
  });
  input.addEventListener('keyup', (e) => e.stopPropagation());
  body.addEventListener('keydown', (e) => {
    const r = rows[sel];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') select(sel + (e.key === 'ArrowDown' ? 1 : -1));
    else if (e.key === 'Enter' && r) e.shiftKey ? act(r.it, 'queue', r.list) : open(r.it, r.list);
    else if (e.key === 'Backspace') goBack();
    else if (e.key === 'ContextMenu' && r) {
      const b = r.node.getBoundingClientRect();
      showMenu(r.it, r.list, b.left + 20, b.bottom);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  panel.addEventListener('mousedown', (e) => {
    if (menu && !menu.contains(e.target as Node)) hideMenu();
  });

  loadAccount();
  void render();

  return {
    focusSearch: () => {
      input.focus();
      input.select();
    },
    setTheme,
    refresh: () => {
      if (!on(source) && on(source === 'yt' ? 'nd' : 'yt')) source = source === 'yt' ? 'nd' : 'yt';
      void call('account').then(
        (a) => {
          account = a;
          void render();
        },
        () => void render(),
      );
    },
    destroy: () => {
      stopLyrics();
      token++;
      panel.remove();
    },
  };
}
