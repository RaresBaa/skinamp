// YouTube Music in the player: the browsing window (search, home, library, pages), the
// sign-in window, the hidden player page, and the IPC between them and the main window.
import { BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import type { Track, YtEnqueueRequest } from '../../shared/api';
import { itemToTrack, ytmUrl, ytmVideoId, type YtItem, type YtPlayerCommand, type YtPlaylistEdit, type YtQueueMode, type YtSearchFilter, type YtVideoSignal } from '../../shared/ytmusic';
import { LIBRARY_PAGES, YTM_ORIGIN, type LibraryPage } from './innertube';
import { YtPlayerHost } from './player';
import { consentAnswered, coverDataUrl, hasSignInCookie, innerTube, signOut, YTM_PARTITION, ytSession } from './session';
import { loadSettings, onSettingsChanged, services } from '../settings';

export interface YtMusicHost {
  mainWindow(): BrowserWindow | null;
  /** The player's playlist (asked of its renderer). */
  playerPlaylist(): Promise<Track[]>;
}

const signedIn = async () => {
  if (!(await hasSignInCookie())) throw new Error('Sign in to YouTube Music to edit playlists');
};
const titleOk = (t: unknown): t is string => typeof t === 'string' && t.trim().length > 0 && t.length <= 150;
const songIds = (v: unknown, max = 500): string[] | null =>
  Array.isArray(v) && v.length > 0 && v.length <= max && v.every((x) => isId(x, 20)) ? (v as string[]) : null;

/** A playlist change from a window, checked field by field. */
function checkEdit(edit: unknown): YtPlaylistEdit {
  const e = edit as YtPlaylistEdit;
  if (!e || typeof e !== 'object') throw new Error('bad change');
  switch (e.type) {
    case 'add': {
      const ids = songIds(e.videoIds);
      if (ids) return { type: 'add', videoIds: ids };
      break;
    }
    case 'addPlaylist':
      if (isId(e.sourceId)) return { type: 'addPlaylist', sourceId: e.sourceId };
      break;
    case 'remove':
      if (Array.isArray(e.items) && e.items.length && e.items.length <= 500 && e.items.every((i) => i && isId(i.videoId, 20) && isId(i.setVideoId, 100)))
        return { type: 'remove', items: e.items.map((i) => ({ videoId: i.videoId, setVideoId: i.setVideoId })) };
      break;
    case 'move':
      if (isId(e.setVideoId, 100) && (e.before === undefined || isId(e.before, 100))) return { type: 'move', setVideoId: e.setVideoId, before: e.before };
      break;
    case 'rename':
      if (titleOk(e.title)) return { type: 'rename', title: e.title.trim() };
      break;
  }
  throw new Error('bad change');
}

/** Creating, changing and deleting the account's playlists (signed in). */
function registerPlaylistEditing(handle: (channel: string, fn: (...args: any[]) => Promise<unknown>) => void): void {
  handle('ytmwin:playlist-targets', async (videoIds: unknown) => {
    await signedIn();
    return innerTube().playlistTargets(songIds(videoIds) ?? []);
  });
  handle('ytmwin:playlist-create', async (title: unknown, videoIds: unknown, sourceId: unknown) => {
    await signedIn();
    if (!titleOk(title)) throw new Error('Give the playlist a name');
    return innerTube().createPlaylist(title.trim(), { videoIds: songIds(videoIds) ?? undefined, sourceId: isId(sourceId) ? sourceId : undefined });
  });
  handle('ytmwin:playlist-delete', async (id: unknown) => {
    await signedIn();
    if (!isId(id)) throw new Error('bad playlist');
    await innerTube().deletePlaylist(id);
  });
  handle('ytmwin:playlist-edit', async (id: unknown, edit: unknown) => {
    await signedIn();
    if (!isId(id)) throw new Error('bad playlist');
    await innerTube().editPlaylist(id, checkEdit(edit));
  });
}

let browser: BrowserWindow | null = null;
let signInWin: BrowserWindow | null = null;
let player: YtPlayerHost | null = null;
let nowPlaying = '';
/** The window's lyrics page is open: send it the playing position. */
let watchingPosition = false;
/** Like status of songs as last seen or set here (the playing song's is looked up when it starts). */
const likes = new Map<string, boolean>();

const FILTERS: YtSearchFilter[] = ['all', 'songs', 'videos', 'albums', 'artists', 'playlists'];
const MODES: YtQueueMode[] = ['play', 'next', 'queue'];
/** Off (right-click → Settings): no windows, no hidden page, no requests to YouTube. */
const enabled = () => services().ytMusic;
export const YTM_OFF = 'YouTube Music is turned off (right-click → Settings)';

const isId = (s: unknown, max = 2000): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && /^[\w.%=+/-]+$/.test(s);

/** Opens (or raises) the YouTube Music window; `show` puts the cursor in the search box or opens the lyrics page. */
export function openYtMusicWindow(show?: 'search' | 'lyrics'): void {
  if (!enabled()) return;
  const channel = show === 'search' ? 'ytmwin:focus-search' : show === 'lyrics' ? 'ytmwin:show-lyrics' : '';
  if (browser && !browser.isDestroyed()) {
    if (browser.isMinimized()) browser.restore();
    browser.focus();
    if (channel) browser.webContents.send(channel);
    return;
  }
  browser = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 560,
    minHeight: 400,
    title: 'YouTube Music',
    backgroundColor: '#101014',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/ytmusicPreload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  browser.setMenu(null);
  browser.webContents.on('will-navigate', (e) => e.preventDefault());
  browser.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  browser.once('ready-to-show', () => browser?.show());
  if (channel) browser.webContents.once('did-finish-load', () => browser?.webContents.send(channel));
  browser.on('closed', () => {
    browser = null;
    watchingPosition = false;
  });
  void browser.loadFile(join(__dirname, '../ytmusic/index.html'));
}

function notifyAccount(): void {
  // Another account (or none): what was liked before no longer says anything.
  likes.clear();
  if (nowPlaying) void fetchLike(nowPlaying);
  if (browser && !browser.isDestroyed()) browser.webContents.send('ytmwin:account');
}

/** music.youtube.com in a normal window, in the shared session: the user signs in with Google there. */
function openSignIn(): void {
  if (!enabled()) return;
  if (signInWin && !signInWin.isDestroyed()) return void signInWin.focus();
  const win = new BrowserWindow({
    width: 520,
    height: 720,
    title: 'Sign in to YouTube Music',
    autoHideMenuBar: true,
    parent: browser ?? undefined,
    webPreferences: { partition: YTM_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  ytSession();
  win.setMenu(null);
  // Google's sign-in opens some steps as popups: keep them in this window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/([\w-]+\.)*(google|youtube)\.com\//.test(url)) void win.loadURL(url);
    return { action: 'deny' };
  });
  const check = async () => {
    if (win.isDestroyed() || !(await hasSignInCookie())) return;
    // Back on YouTube Music with the session cookie: done.
    if (win.webContents.getURL().startsWith(YTM_ORIGIN)) {
      notifyAccount();
      setTimeout(() => !win.isDestroyed() && win.close(), 800);
    }
  };
  win.webContents.on('did-navigate', () => void check());
  win.webContents.on('did-navigate-in-page', () => void check());
  win.on('closed', () => {
    signInWin = null;
    notifyAccount();
  });
  signInWin = win;
  void consentAnswered().then(() => (win.isDestroyed() ? undefined : win.loadURL(`${YTM_ORIGIN}/`)));
}

function rememberLike(videoId: string, liked: boolean): void {
  if (likes.size > 2000) likes.clear();
  likes.set(videoId, liked);
  if (browser && !browser.isDestroyed()) browser.webContents.send('ytmwin:liked', videoId, liked);
}

/** Looks up the playing song's like status, so the menu and the window can show it. */
async function fetchLike(videoId: string): Promise<void> {
  if (!enabled() || !(await hasSignInCookie())) return;
  try {
    const liked = await innerTube().likeStatus(videoId);
    if (liked !== null) rememberLike(videoId, liked);
  } catch (err) {
    console.warn('[ytmusic] like status', err);
  }
}

/** Likes or unlikes a song (`liked` omitted: toggles it). Resolves to the new status. */
export async function setYtLike(videoId: string, liked?: boolean): Promise<boolean> {
  if (!isId(videoId, 20)) throw new Error('bad song');
  if (!enabled()) throw new Error(YTM_OFF);
  if (!(await hasSignInCookie())) throw new Error('Sign in to YouTube Music to like songs');
  const yt = innerTube();
  const next = liked ?? !(likes.get(videoId) ?? (await yt.likeStatus(videoId)) ?? false);
  await yt.setLike(videoId, next);
  rememberLike(videoId, next);
  return next;
}

/** For the player menu: the YouTube Music song playing and whether it's liked (undefined: unknown). */
export function ytNowPlayingLike(): { videoId: string; liked?: boolean } {
  return { videoId: nowPlaying, liked: nowPlaying ? likes.get(nowPlaying) : undefined };
}

/** Tracks for a window request: songs as given, or a playlist / radio / mix fetched here. */
async function resolveTracks(req: YtEnqueueRequest): Promise<{ tracks: Track[]; start: number; continuation?: string }> {
  const yt = innerTube();
  let items: YtItem[] = [];
  let start = 0;
  let continuation: string | undefined;
  if (Array.isArray(req.items)) {
    items = req.items.slice(0, 1000);
    start = Math.max(0, Math.min(items.length - 1, Number(req.start) || 0));
  } else if (isId(req.playlistId)) {
    items = await yt.playlistTracks(req.playlistId);
  } else if (isId(req.radio, 20)) {
    const q = await yt.radio(req.radio);
    items = q.items;
    continuation = q.continuation;
  } else if (req.queue && (isId(req.queue.videoId, 20) || isId(req.queue.playlistId))) {
    const q = await yt.queue({
      videoId: isId(req.queue.videoId, 20) ? req.queue.videoId : undefined,
      playlistId: isId(req.queue.playlistId) ? req.queue.playlistId : undefined,
      params: isId(req.queue.params) ? req.queue.params : undefined,
    });
    items = q.items;
    continuation = q.continuation;
  }
  // Only the chosen song and what follows it go to the player when starting mid-list.
  const tracks: Track[] = [];
  let startTrack = 0;
  items.forEach((it, i) => {
    const t = it && typeof it === 'object' ? itemToTrack(it) : null;
    if (!t) return;
    if (i === start) startTrack = tracks.length;
    tracks.push(t);
  });
  return { tracks, start: startTrack, continuation };
}

export function registerYtMusic(host: YtMusicHost): void {
  player = new YtPlayerHost({
    target: () => host.mainWindow()?.webContents ?? null,
    onConsent: () => openSignIn(),
    gapless: () => loadSettings().ytGapless !== false,
    onAd: (ad, skippable) => {
      if (browser && !browser.isDestroyed()) browser.webContents.send('ytmwin:ad', ad, skippable);
    },
    onStatus: (s) => {
      if (watchingPosition && browser && !browser.isDestroyed() && s.videoId && !s.ad) browser.webContents.send('ytmwin:position', s.videoId, s.position);
    },
    onNowPlaying: (id) => {
      if (id && id !== nowPlaying) void fetchLike(id);
      nowPlaying = id;
      if (browser && !browser.isDestroyed()) browser.webContents.send('ytmwin:now-playing', id);
    },
  });

  // Turned off: everything YouTube goes away at once. The playlist keeps its YouTube Music
  // tracks; they just don't play until it's turned back on.
  onSettingsChanged((s) => {
    if (services(s).ytMusic) return;
    for (const w of [browser, signInWin]) if (w && !w.isDestroyed()) w.destroy();
    browser = signInWin = null;
    player?.dispose();
    nowPlaying = '';
  });

  // ── The YouTube Music window ──
  const fromBrowser = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!browser && !browser.isDestroyed() && e.sender === browser.webContents;
  const handle = (channel: string, fn: (...args: any[]) => Promise<unknown>) =>
    ipcMain.handle(channel, (e, ...args) => {
      if (!fromBrowser(e)) throw new Error('not allowed');
      if (!enabled()) throw new Error(YTM_OFF);
      return fn(...args);
    });

  ipcMain.on('ytmwin:sign-in', (e) => fromBrowser(e) && openSignIn());
  handle('ytmwin:sign-out', async () => {
    await signOut();
    notifyAccount();
  });
  // Browsing: the same calls for the YouTube Music window and for the panel inside skins.
  const calls: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    account: () => innerTube().account(),
    home: () => innerTube().home(),
    search: async (q, filter) => {
      if (typeof q !== 'string' || !q.trim() || q.length > 300) throw new Error('bad query');
      return innerTube().search(q.trim(), FILTERS.includes(filter as YtSearchFilter) ? (filter as YtSearchFilter) : 'all');
    },
    suggestions: async (q) => (typeof q === 'string' && q.trim() && q.length <= 300 ? innerTube().suggestions(q) : []),
    browse: async (id, params) => {
      if (!isId(id)) throw new Error('bad page');
      return innerTube().browse(id, isId(params) ? params : undefined);
    },
    library: async (which) => {
      if (typeof which !== 'string' || !(which in LIBRARY_PAGES)) throw new Error('bad page');
      return innerTube().library(which as LibraryPage);
    },
    more: async (token) => {
      if (typeof token !== 'string' || token.length > 4000) throw new Error('bad token');
      return innerTube().more(token);
    },
    lyrics: async (videoId) => {
      if (!isId(videoId, 20)) throw new Error('bad song');
      return innerTube().lyrics(videoId);
    },
    enqueue: async (req) => {
      const r = req as YtEnqueueRequest;
      const main = host.mainWindow();
      if (!r || typeof r !== 'object' || !MODES.includes(r.mode) || !main) return 0;
      const { tracks, start, continuation } = await resolveTracks(r);
      if (tracks.length) main.webContents.send('ytm:queue', tracks, r.mode, start, continuation);
      return tracks.length;
    },
  };
  for (const [name, fn] of Object.entries(calls)) handle(`ytmwin:${name}`, fn);
  handle('ytmwin:like', async (videoId: unknown, liked: unknown) => {
    if (!isId(videoId, 20) || typeof liked !== 'boolean') throw new Error('bad song');
    return setYtLike(videoId, liked);
  });
  ipcMain.on('ytmwin:watch-position', (e, on: unknown) => {
    if (fromBrowser(e)) watchingPosition = on === true;
  });
  registerPlaylistEditing(handle);
  handle('ytmwin:player-songs', async () => (await host.playerPlaylist()).map((t) => ytmVideoId(t.url)).filter((id): id is string => !!id));
  ipcMain.on('ytmwin:skip-ad', (e) => fromBrowser(e) && player?.command({ type: 'skipAd' }));
  ipcMain.on('ytmwin:now-playing', (e) => {
    if (fromBrowser(e)) e.sender.send('ytmwin:now-playing', nowPlaying);
  });

  // ── The player (main window) ──
  // (While turned off, only "load" answers: with an error, so the player says why it can't play.)
  const fromMain = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => e.sender === host.mainWindow()?.webContents;
  const fromMainOn = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => fromMain(e) && enabled();
  ipcMain.on('ytm:load', (e, videoId: unknown, autoplay: unknown) => {
    if (!fromMain(e) || !isId(videoId, 20)) return;
    if (enabled()) return player?.load(videoId, autoplay === true);
    e.sender.send('ytm:status', { videoId, state: 'error', error: YTM_OFF, position: 0, duration: 0, ad: false });
  });
  ipcMain.on('ytm:preload', (e, videoId: unknown) => {
    if (fromMainOn(e) && isId(videoId, 20)) player?.preload(videoId);
  });
  ipcMain.on('ytm:command', (e, cmd: unknown) => {
    if (!fromMainOn(e) || !cmd || typeof cmd !== 'object') return;
    const c = cmd as YtPlayerCommand;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    switch (c.type) {
      case 'play':
      case 'pause':
      case 'stop':
      case 'skipAd':
        return player?.command({ type: c.type });
      case 'seek':
        return player?.command({ type: 'seek', seconds: n(c.seconds) });
      case 'volume':
        return player?.command({ type: 'volume', volume: n(c.volume), muted: c.muted === true });
      case 'rate':
        return player?.command({ type: 'rate', rate: Math.max(0.25, Math.min(4, n(c.rate) || 1)) });
      case 'eq':
        return player?.command({
          type: 'eq',
          enabled: c.enabled !== false,
          gains: Array.isArray(c.gains) ? c.gains.slice(0, 10).map(n) : [],
          preamp: n(c.preamp),
          balance: n(c.balance),
        });
    }
  });
  ipcMain.on('ytm:video-signal', (e, m: unknown) => {
    if (!fromMainOn(e) || !m || typeof m !== 'object') return;
    const s = m as YtVideoSignal;
    if (s.type === 'hello') return player?.videoSignal({ type: 'hello' });
    if (s.type === 'answer' && Number.isInteger(s.sid) && typeof s.sdp === 'string' && s.sdp.length < 200_000) {
      player?.videoSignal({ type: 'answer', sid: s.sid, sdp: s.sdp });
    }
  });
  ipcMain.handle('ytm:cover', (e, url: unknown) => (fromMainOn(e) && typeof url === 'string' ? coverDataUrl(url) : null));
  ipcMain.handle('ytm:more', async (e, token: unknown) => {
    if (!fromMainOn(e) || typeof token !== 'string' || token.length > 4000) return { tracks: [] };
    const more = await innerTube().more(token);
    return { tracks: more.items.map(itemToTrack).filter((t): t is Track => !!t), continuation: more.continuation };
  });
  ipcMain.on('ytm:open-window', (e) => fromMain(e) && openYtMusicWindow());
  // The YouTube Music panel inside skins (src/skin-sdk/libraryPanel.ts), through the player.
  ipcMain.handle('ytm:lib', (e, method: unknown, ...args: unknown[]) => {
    if (!fromMain(e)) throw new Error('not allowed');
    if (!enabled()) throw new Error(YTM_OFF);
    const fn = typeof method === 'string' && Object.hasOwn(calls, method) ? calls[method] : undefined;
    if (!fn) throw new Error('bad call');
    return fn(...args.slice(0, 3));
  });
  ipcMain.handle('ytm:toggle-like', async (e, videoId: unknown) => {
    if (!fromMain(e) || !isId(videoId, 20)) throw new Error('bad song');
    return setYtLike(videoId);
  });
  // A radio from a YouTube Music song, or from the best song match for a local file's tags.
  ipcMain.handle('ytm:radio', async (e, seed: unknown) => {
    const main = host.mainWindow();
    if (!fromMain(e) || !main || !seed || typeof seed !== 'object') return 0;
    if (!enabled()) throw new Error(YTM_OFF);
    const { videoId, query } = seed as { videoId?: unknown; query?: unknown };
    let id = isId(videoId, 20) ? videoId : undefined;
    if (!id && typeof query === 'string' && query.trim() && query.length <= 300) {
      const page = await innerTube().search(query.trim(), 'songs');
      id = page.sections.flatMap((s) => s.items).find((it) => it.videoId)?.videoId;
    }
    if (!id) return 0;
    // The radio plays after the current song (which is its seed, so it isn't repeated); the
    // playlist and what's playing stay as they are.
    const { tracks, continuation } = await resolveTracks({ mode: 'next', radio: id });
    const rest = tracks.filter((t) => t.url !== ytmUrl(id));
    if (rest.length) main.webContents.send('ytm:queue', rest, 'next', 0, continuation);
    return rest.length;
  });
}

/** Presses YouTube's "Skip ad" in the hidden player (a no-op when no ad plays). */
export function skipYtAd(): void {
  if (enabled()) player?.command({ type: 'skipAd' });
}

export function disposeYtMusic(): void {
  player?.dispose();
}
