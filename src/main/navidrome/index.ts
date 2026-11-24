// Navidrome (any Subsonic server) in the player: the login, the Navidrome window, and the
// media://nd/ and media://nd-art/ hosts that stream songs and cover art from the server, so the
// player's <audio> element plays them like local files and no renderer sees the credentials.
import { BrowserWindow, ipcMain, net, safeStorage } from 'electron';
import { join } from 'node:path';
import type { QuickResult, Track, YtEnqueueRequest } from '../../shared/api';
import { parsePanelId, toNdRequest, toPanelLyrics, toPanelPage } from './panel';
import {
  ND_ALBUM_LISTS, ND_ART_HOST, ND_EPISODE_HOST, ND_HOST, ND_RADIO_HOST, isNdId, ndArtUrl, ndEpisodeId, ndEpisodeUrl, ndPlayable, ndRadioUrl, ndSongId, ndUrl,
  type NdAccount, type NdAlbumList, type NdEnqueueRequest, type NdItem, type NdPlaylistEntry, type NdQueueMode, type NdSongSource,
} from '../../shared/navidrome';
import { NATIVE_EXTENSIONS, serveMediaHost } from '../mediaProtocol';
import { loadSettings, onSettingsChanged, saveSettings, services } from '../settings';
import { makeToken, normalizeServer, Subsonic, SubsonicError, type SubsonicLogin } from './subsonic';

export interface NavidromeHost {
  mainWindow(): BrowserWindow | null;
}

let browser: BrowserWindow | null = null;
/** The client for the saved login (undefined: not read yet). */
let client: Promise<Subsonic | null> | undefined;
let serverName = '';
/** The Navidrome song playing, whether it's starred and its rating (looked up when it starts). */
let nowPlaying: { id: string; starred?: boolean; rating?: number } = { id: '' };
/** The window's lyrics page is open: the player then reports the position (for synced lyrics). */
let watchingPosition = false;
let hostRef: NavidromeHost | null = null;

/** Off (right-click → Settings): no window, no requests to the server. The login is kept. */
const enabled = () => services().navidrome;
export const ND_OFF = 'Navidrome is turned off (right-click → Settings)';

const MODES: NdQueueMode[] = ['play', 'next', 'queue'];
const fetchFn = (url: string, init?: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) =>
  net.fetch(url, { ...init, cache: 'no-store' } as RequestInit);

// ───────── login ─────────

async function loadLogin(): Promise<SubsonicLogin | null> {
  const s = loadSettings().navidrome;
  if (!s || typeof s.server !== 'string' || typeof s.user !== 'string' || typeof s.token !== 'string' || typeof s.salt !== 'string') return null;
  let token = s.token;
  if (s.enc) {
    try {
      token = (await safeStorage.decryptStringAsync(Buffer.from(s.token, 'base64'))).result;
    } catch {
      return null;
    }
  }
  return { server: s.server, user: s.user, token, salt: s.salt };
}

async function saveLogin(login: SubsonicLogin | null): Promise<void> {
  if (!login) return saveSettings({ navidrome: undefined });
  // The token stands in for the password (Subsonic's protocol): keep it encrypted when the OS can.
  const enc = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
  const token = enc ? (await safeStorage.encryptStringAsync(login.token)).toString('base64') : login.token;
  saveSettings({ navidrome: { server: login.server, user: login.user, salt: login.salt, token, enc } });
}

function api(): Promise<Subsonic | null> {
  client ??= loadLogin().then((login) => (login ? new Subsonic(login, fetchFn) : null));
  return client;
}

async function need(): Promise<Subsonic> {
  if (!enabled()) throw new Error(ND_OFF);
  const c = await api();
  if (!c) throw new Error('Connect to a Navidrome server first');
  return c;
}

async function account(): Promise<NdAccount> {
  const c = await api();
  if (!c) return { connected: false };
  if (!serverName) serverName = await c.ping().catch(() => '');
  return { connected: true, server: c.login.server, user: c.login.user, serverName: serverName || undefined };
}

async function connect(server: unknown, user: unknown, password: unknown): Promise<NdAccount> {
  const base = typeof server === 'string' ? normalizeServer(server) : null;
  if (!base) throw new Error('Enter the server address, like https://music.example.com');
  if (typeof user !== 'string' || !user.trim() || user.length > 200) throw new Error('Enter your user name');
  if (typeof password !== 'string' || !password || password.length > 1000) throw new Error('Enter your password');
  const c = new Subsonic({ server: base, user: user.trim(), ...makeToken(password) }, fetchFn);
  serverName = await c.ping();
  client = Promise.resolve(c);
  await saveLogin(c.login);
  notifyAccount();
  return account();
}

async function disconnect(): Promise<void> {
  client = Promise.resolve(null);
  serverName = '';
  nowPlaying = { id: '' };
  await saveLogin(null);
  notifyAccount();
}

function notifyAccount(): void {
  if (browser && !browser.isDestroyed()) browser.webContents.send('ndwin:account');
}

// ───────── songs as player tracks ─────────

const NATIVE = new Set(NATIVE_EXTENSIONS);

export function ndTrack(s: NdItem): Track | null {
  if (s.kind === 'radio' && isNdId(s.id)) {
    // A live stream: no duration; the main process looks up its address on the server.
    return { url: ndRadioUrl(s.id), title: s.title, artist: '', album: '', duration: 0, fileName: s.title };
  }
  if (s.kind === 'episode') {
    // A podcast episode streams like a song, by its streamId (once the server has downloaded it).
    if (!ndPlayable(s) || !isNdId(s.streamId)) return null;
    const ext = s.suffix ?? '';
    return {
      url: ndEpisodeUrl(s.streamId, !!ext && !NATIVE.has(ext)),
      title: s.title,
      artist: s.artist ?? '',
      album: s.album ?? '',
      duration: s.duration ?? 0,
      fileName: `${[s.artist, s.title].filter(Boolean).join(' - ')}${ext ? `.${ext}` : ''}`,
      art: s.coverArt && isNdId(s.coverArt) ? ndArtUrl(s.coverArt, 600) : undefined,
      bitrate: s.bitRate,
    };
  }
  if (s.kind !== 'song' || !isNdId(s.id)) return null;
  const ext = s.suffix ?? '';
  return {
    url: ndUrl(s.id, !!ext && !NATIVE.has(ext)),
    title: s.title,
    artist: s.artist ?? '',
    album: s.album ?? '',
    duration: s.duration ?? 0,
    fileName: `${[s.artist, s.title].filter(Boolean).join(' - ')}${ext ? `.${ext}` : ''}`,
    art: s.coverArt && isNdId(s.coverArt) ? ndArtUrl(s.coverArt, 600) : undefined,
    bitrate: s.bitRate,
  };
}

async function resolve(req: NdEnqueueRequest): Promise<{ tracks: Track[]; start: number }> {
  const c = await need();
  let songs: NdItem[] = [];
  let start = 0;
  if (Array.isArray(req.songs)) {
    songs = req.songs.slice(0, 2000).filter((s) => s && typeof s === 'object');
    start = Math.max(0, Math.min(songs.length - 1, Number(req.start) || 0));
  } else if (isNdId(req.albumId)) songs = (await c.album(req.albumId)).sections[0]?.items ?? [];
  else if (isNdId(req.playlistId)) songs = (await c.playlist(req.playlistId)).sections[0]?.items ?? [];
  else if (isNdId(req.artistId)) songs = await c.artistSongs(req.artistId);
  else if (isNdId(req.podcastId)) songs = (await c.podcast(req.podcastId)).sections[0]?.items ?? [];
  const tracks: Track[] = [];
  let startTrack = 0;
  songs.forEach((s, i) => {
    const t = ndTrack(s);
    if (!t) return;
    if (i === start) startTrack = tracks.length;
    tracks.push(t);
  });
  return { tracks, start: startTrack };
}

/** Ctrl+K: songs on the server matching the query (with small covers). */
export async function ndQuickSearch(query: string): Promise<QuickResult[]> {
  const c = enabled() ? await api() : null;
  if (!c) throw new Error('Not connected to a Navidrome server');
  const page = await c.search(query);
  const out: QuickResult[] = [];
  for (const s of page.sections.flatMap((x) => x.items)) {
    if (s.kind !== 'song' || out.length >= 12) continue;
    const track = ndTrack(s);
    if (!track) continue;
    out.push({ source: 'navidrome', track, title: s.title, subtitle: s.subtitle, duration: s.duration ?? 0, thumbnail: s.coverArt && isNdId(s.coverArt) ? ndArtUrl(s.coverArt, 80) : undefined });
  }
  return out;
}

/** For playlists: the location written for a Navidrome track (no credentials), and back. */
export async function ndPlaylistLocation(url: string): Promise<string | null> {
  const ep = ndEpisodeId(url);
  const id = ndSongId(url) ?? ep;
  const c = id ? await api() : null;
  if (!id || !c) return null;
  return `${c.login.server}/rest/stream?id=${encodeURIComponent(id)}${url.endsWith('?mp3') ? '&format=mp3' : ''}${ep ? '&episode=1' : ''}`;
}

export async function ndTrackFromLocation(location: string, title: string, artist: string, duration: number): Promise<Track | null> {
  if (!enabled() || !/^https?:\/\/.*\/rest\/stream/.test(location)) return null;
  const c = await api();
  if (!c || !location.startsWith(`${c.login.server}/rest/stream`)) return null;
  let u: URL;
  try {
    u = new URL(location);
  } catch {
    return null;
  }
  const id = u.searchParams.get('id');
  if (!isNdId(id)) return null;
  const mp3 = u.searchParams.get('format') === 'mp3';
  return {
    url: u.searchParams.has('episode') ? ndEpisodeUrl(id, mp3) : ndUrl(id, mp3),
    title: title || id,
    artist,
    album: '',
    duration,
    fileName: [artist, title].filter(Boolean).join(' - ') || id,
    // Navidrome finds a song's cover from the song's own id.
    art: ndArtUrl(id, 600),
  };
}

// ───────── editing playlists ─────────

const MAX_SONGS = 2000;

/** A playlist name or comment from the window: trimmed, or an error. */
function text(v: unknown, what: string, max: number, allowEmpty = false): string {
  if (typeof v !== 'string') throw new Error(`bad ${what}`);
  const t = v.trim();
  if ((!t && !allowEmpty) || t.length > max) throw new Error(allowEmpty ? `The ${what} is too long` : `Enter a ${what} (up to ${max} characters)`);
  return t;
}

function idList(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAX_SONGS || !v.every(isNdId)) throw new Error('bad song list');
  return v;
}

/** The song ids of a source: as given, or every song of an album, artist or playlist. */
async function sourceSongIds(c: Subsonic, src: unknown): Promise<string[]> {
  const s = (src && typeof src === 'object' ? src : {}) as NdSongSource;
  let ids: string[];
  if (s.songIds !== undefined) ids = idList(s.songIds);
  else if (isNdId(s.albumId)) ids = ((await c.album(s.albumId)).sections[0]?.items ?? []).map((x) => x.id);
  else if (isNdId(s.playlistId)) ids = await c.playlistSongIds(s.playlistId);
  else if (isNdId(s.artistId)) ids = (await c.artistSongs(s.artistId, MAX_SONGS)).map((x) => x.id);
  else throw new Error('bad songs');
  return ids.filter(isNdId).slice(0, MAX_SONGS);
}

/** Same songs, same number of times each: a new order of the playlist as it is on the server. */
function sameSongs(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((v, i) => v === y[i]);
}

const STALE = 'The playlist changed on the server meanwhile: it has been reloaded, try again';

// ───────── media://nd/<songId>, media://nd-art/<coverId> ─────────

const PASS_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

async function proxy(target: string, request: Request, extra: Record<string, string> = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  const range = request.headers.get('range');
  if (range) headers.Range = range;
  let res: Response;
  try {
    res = await fetchFn(target, { headers });
  } catch (err) {
    return new Response(`Navidrome: ${(err as Error).message}`, { status: 502 });
  }
  // Errors come back as a Subsonic JSON (or XML) answer instead of the file.
  const type = res.headers.get('content-type') ?? '';
  if (!res.ok || /json|xml/.test(type)) {
    void res.body?.cancel();
    return new Response('Navidrome refused the request', { status: res.ok ? 502 : res.status });
  }
  const out = new Headers({ 'Access-Control-Allow-Origin': '*', ...extra });
  for (const h of PASS_HEADERS) {
    const v = res.headers.get(h);
    if (v) out.set(h, v);
  }
  return new Response(res.body, { status: res.status, headers: out });
}

function idOf(url: URL): string | null {
  try {
    const id = decodeURIComponent(url.pathname.replace(/^\//, ''));
    return isNdId(id) ? id : null;
  } catch {
    return null;
  }
}

function serveMedia(): void {
  // Songs, and podcast episodes (by their stream id): the same stream call.
  for (const host of [ND_HOST, ND_EPISODE_HOST]) {
    serveMediaHost(host, async (request, url) => {
      if (!enabled()) return new Response(ND_OFF, { status: 503 });
      const id = idOf(url);
      const c = await api();
      if (!id || !c) return new Response('not found', { status: 404 });
      return proxy(c.streamUrl(id, url.search === '?mp3'), request);
    });
  }
  // Stations: the address is the server's (looked up again after a while, in case it changes).
  const stations = new Map<string, { url: string | null; at: number }>();
  serveMediaHost(ND_RADIO_HOST, async (request, url) => {
    if (!enabled()) return new Response(ND_OFF, { status: 503 });
    const id = idOf(url);
    const c = await api();
    if (!id || !c) return new Response('not found', { status: 404 });
    let st = stations.get(id);
    if (!st || Date.now() - st.at > 10 * 60_000) {
      try {
        st = { url: await c.radioStream(id), at: Date.now() };
      } catch (err) {
        return new Response(`Navidrome: ${message(err)}`, { status: 502 });
      }
      stations.set(id, st);
    }
    if (!st.url) return new Response('This station is no longer on the server', { status: 404 });
    return proxy(st.url, request);
  });
  serveMediaHost(ND_ART_HOST, async (request, url) => {
    if (!enabled()) return new Response(ND_OFF, { status: 503 });
    const id = idOf(url);
    const c = await api();
    if (!id || !c) return new Response('not found', { status: 404 });
    const size = Number(url.searchParams.get('size')) || undefined;
    return proxy(c.coverUrl(id, size && Math.max(32, Math.min(1200, size))), request, { 'Cache-Control': 'max-age=86400' });
  });
}

// ───────── the Navidrome window ─────────

/** Songs the player asked to save as a server playlist, until the window takes them. */
let pendingSave: string[] | null = null;
function sendPendingSave(): void {
  if (!pendingSave || !browser || browser.isDestroyed()) return;
  browser.webContents.send('ndwin:save-queue', pendingSave);
  pendingSave = null;
}

/** Opens (or focuses) the Navidrome window, optionally on its search box or lyrics page. */
export function openNavidromeWindow(page?: 'search' | 'lyrics' | 'save-queue'): void {
  if (!enabled()) return;
  const channel = page === 'search' ? 'ndwin:focus-search' : page === 'lyrics' ? 'ndwin:show-lyrics' : '';
  if (browser && !browser.isDestroyed()) {
    if (browser.isMinimized()) browser.restore();
    browser.focus();
    if (channel) browser.webContents.send(channel);
    if (page === 'save-queue' && !browser.webContents.isLoading()) sendPendingSave();
    return;
  }
  browser = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 560,
    minHeight: 400,
    title: 'Navidrome',
    backgroundColor: '#101216',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/navidromePreload.js'),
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
  browser.webContents.once('did-finish-load', sendPendingSave);
  browser.on('closed', () => {
    browser = null;
    watchPosition(false);
  });
  void browser.loadFile(join(__dirname, '../navidrome/index.html'));
}

function showStar(id: string, starred: boolean): void {
  if (nowPlaying.id === id) nowPlaying.starred = starred;
  if (browser && !browser.isDestroyed()) browser.webContents.send('ndwin:starred', id, starred);
}

/** Stars or unstars a song (`on` omitted: toggles it). Resolves to the new status. */
export async function setNdStar(id: string, on?: boolean): Promise<boolean> {
  const c = await need();
  const next = on ?? !(nowPlaying.id === id && nowPlaying.starred !== undefined ? nowPlaying.starred : (await c.song(id)).starred);
  await c.setStar('song', id, next);
  showStar(id, next);
  return next;
}

/** Rates a song (1-5, 0 removes the rating). */
export async function setNdRating(id: string, rating: number): Promise<void> {
  const r = Math.max(0, Math.min(5, Math.round(rating)));
  await (await need()).setRating(id, r);
  if (nowPlaying.id === id) nowPlaying.rating = r;
  if (browser && !browser.isDestroyed()) browser.webContents.send('ndwin:rated', id, r);
}

/** For the player menu: the Navidrome song playing, whether it's starred and its rating. */
export function ndNowPlayingStar(): { id: string; starred?: boolean; rating?: number } {
  return { ...nowPlaying };
}

function watchPosition(on: boolean): void {
  if (on === watchingPosition) return;
  watchingPosition = on;
  const main = hostRef?.mainWindow();
  if (main && !main.isDestroyed()) main.webContents.send('nd:watch-position', on);
}

const message = (err: unknown) => (err instanceof SubsonicError || err instanceof Error ? err.message : String(err));

export function registerNavidrome(host: NavidromeHost): void {
  hostRef = host;
  serveMedia();
  onSettingsChanged((s) => {
    if (services(s).navidrome) return;
    if (browser && !browser.isDestroyed()) browser.destroy();
    browser = null;
    nowPlaying = { id: '' };
    watchPosition(false);
  });

  const fromBrowser = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!browser && !browser.isDestroyed() && e.sender === browser.webContents;
  const handle = (channel: string, fn: (...args: any[]) => Promise<unknown>) =>
    ipcMain.handle(channel, async (e, ...args) => {
      if (!fromBrowser(e)) throw new Error('not allowed');
      if (!enabled()) throw new Error(ND_OFF);
      try {
        return await fn(...args);
      } catch (err) {
        // Only the message crosses over (Electron prefixes it otherwise).
        throw new Error(message(err));
      }
    });

  handle('ndwin:account', () => account());
  handle('ndwin:connect', (server, user, password) => connect(server, user, password));
  handle('ndwin:disconnect', async () => disconnect());
  handle('ndwin:albums', async (type: unknown, offset: unknown) => {
    const t = ND_ALBUM_LISTS.includes(type as NdAlbumList) ? (type as NdAlbumList) : 'newest';
    return (await need()).albumList(t, Math.max(0, Math.min(100_000, Math.floor(Number(offset) || 0))));
  });
  handle('ndwin:album', async (id: unknown) => (isNdId(id) ? (await need()).album(id) : Promise.reject(new Error('bad album'))));
  handle('ndwin:artist', async (id: unknown) => (isNdId(id) ? (await need()).artist(id) : Promise.reject(new Error('bad artist'))));
  handle('ndwin:playlist', async (id: unknown) => (isNdId(id) ? (await need()).playlist(id) : Promise.reject(new Error('bad playlist'))));
  handle('ndwin:artists', async () => (await need()).artists());
  handle('ndwin:playlists', async () => (await need()).playlists());
  handle('ndwin:starred', async () => (await need()).starred());
  handle('ndwin:radios', async () => (await need()).radios());
  handle('ndwin:rate', async (id: unknown, rating: unknown) => {
    if (!isNdId(id) || typeof rating !== 'number' || !Number.isInteger(rating) || rating < 0 || rating > 5) throw new Error('bad rating');
    await setNdRating(id, rating);
  });
  handle('ndwin:lyrics', async (id: unknown) => (isNdId(id) ? (await need()).lyrics(id) : Promise.reject(new Error('bad song'))));
  ipcMain.on('ndwin:watch-position', (e, on: unknown) => fromBrowser(e) && watchPosition(on === true && enabled()));
  handle('ndwin:search', async (q: unknown) => {
    if (typeof q !== 'string' || !q.trim() || q.length > 300) throw new Error('bad query');
    return (await need()).search(q.trim());
  });
  handle('ndwin:enqueue', async (req: unknown) => {
    const r = req as NdEnqueueRequest;
    const main = host.mainWindow();
    if (!r || typeof r !== 'object' || !MODES.includes(r.mode) || !main) return 0;
    const { tracks, start } = await resolve(r);
    if (tracks.length) main.webContents.send('nd:queue', tracks, r.mode, start);
    return tracks.length;
  });
  handle('ndwin:star', async (kind: unknown, id: unknown, on: unknown) => {
    if (!isNdId(id) || typeof on !== 'boolean' || !['song', 'album', 'artist'].includes(kind as string)) throw new Error('bad item');
    if (kind === 'song') return setNdStar(id, on);
    await (await need()).setStar(kind as 'album' | 'artist', id, on);
    return on;
  });
  ipcMain.on('ndwin:now-playing', (e) => {
    if (fromBrowser(e)) e.sender.send('ndwin:now-playing', nowPlaying.id);
  });

  // ── Editing the server's playlists (the server checks ownership too) ──
  handle('ndwin:playlist-create', async (name: unknown, src: unknown) => {
    const c = await need();
    const n = text(name, 'playlist name', 200);
    return c.createPlaylist(n, src === undefined || src === null ? [] : await sourceSongIds(c, src));
  });
  handle('ndwin:playlist-update', async (id: unknown, change: unknown) => {
    if (!isNdId(id) || !change || typeof change !== 'object') throw new Error('bad playlist');
    const ch = change as { name?: unknown; comment?: unknown; public?: unknown };
    await (await need()).updatePlaylist(id, {
      name: ch.name === undefined ? undefined : text(ch.name, 'playlist name', 200),
      comment: ch.comment === undefined ? undefined : text(ch.comment, 'comment', 2000, true),
      public: typeof ch.public === 'boolean' ? ch.public : undefined,
    });
  });
  handle('ndwin:playlist-delete', async (id: unknown) => {
    if (!isNdId(id)) throw new Error('bad playlist');
    await (await need()).deletePlaylist(id);
  });
  handle('ndwin:playlist-add', async (id: unknown, src: unknown) => {
    if (!isNdId(id)) throw new Error('bad playlist');
    const c = await need();
    const ids = await sourceSongIds(c, src);
    if (ids.length) await c.updatePlaylist(id, { add: ids });
    return ids.length;
  });
  handle('ndwin:playlist-remove', async (id: unknown, entries: unknown) => {
    if (!isNdId(id) || !Array.isArray(entries) || !entries.length || entries.length > MAX_SONGS) throw new Error('bad entries');
    const list = entries as NdPlaylistEntry[];
    if (!list.every((x) => x && Number.isInteger(x.index) && x.index >= 0 && isNdId(x.songId))) throw new Error('bad entries');
    const c = await need();
    const now = await c.playlistSongIds(id);
    if (!list.every((x) => now[x.index] === x.songId)) throw new Error(STALE);
    await c.updatePlaylist(id, { remove: [...new Set(list.map((x) => x.index))] });
  });
  handle('ndwin:playlist-reorder', async (id: unknown, order: unknown) => {
    if (!isNdId(id)) throw new Error('bad playlist');
    const ids = idList(order);
    const c = await need();
    if (!sameSongs(await c.playlistSongIds(id), ids)) throw new Error(STALE);
    await c.setPlaylistSongs(id, ids);
  });

  // ── Podcasts ──
  handle('ndwin:podcasts', async () => (await need()).podcasts());
  handle('ndwin:podcast', async (id: unknown) => (isNdId(id) ? (await need()).podcast(id) : Promise.reject(new Error('bad podcast'))));
  handle('ndwin:podcast-create', async (url: unknown) => {
    const u = typeof url === 'string' ? url.trim() : '';
    let ok = false;
    try {
      const parsed = new URL(u);
      ok = (parsed.protocol === 'http:' || parsed.protocol === 'https:') && u.length <= 2000 && !parsed.username && !parsed.password;
    } catch {
      ok = false;
    }
    if (!ok) throw new Error("Enter the podcast's feed address (http or https)");
    await (await need()).createPodcast(u);
  });
  handle('ndwin:podcast-delete', async (id: unknown) => {
    if (!isNdId(id)) throw new Error('bad podcast');
    await (await need()).deletePodcast(id);
  });
  handle('ndwin:podcast-refresh', async () => (await need()).refreshPodcasts());
  handle('ndwin:podcast-download', async (id: unknown) => {
    if (!isNdId(id)) throw new Error('bad episode');
    await (await need()).downloadEpisode(id);
  });

  // ── The player (main window) ──
  const fromMain = (e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => e.sender === host.mainWindow()?.webContents;
  ipcMain.on('nd:open-window', (e) => fromMain(e) && openNavidromeWindow());
  // The library panel inside skins (src/skin-sdk/libraryPanel.ts), in YouTube Music's shapes.
  const panelCalls: Record<string, (...args: unknown[]) => Promise<unknown>> = {
    account: async () => {
      const c = enabled() ? await api() : null;
      return { signedIn: !!c, name: c?.login.user };
    },
    home: async () => {
      const c = await need();
      const [added, played] = await Promise.all([c.albumList('newest'), c.albumList('frequent').catch(() => null)]);
      const page = toPanelPage({ sections: [{ ...added.sections[0], title: 'Recently added' }, ...(played?.sections[0] ? [{ ...played.sections[0], title: 'Most played' }] : [])] });
      return page;
    },
    search: async (q) => {
      if (typeof q !== 'string' || !q.trim() || q.length > 300) throw new Error('bad query');
      return toPanelPage(await (await need()).search(q.trim()));
    },
    browse: async (id) => {
      const p = parsePanelId(id);
      const c = await need();
      if (p?.[0] === 'album') return toPanelPage(await c.album(p[1]), id as string);
      if (p?.[0] === 'artist') return toPanelPage(await c.artist(p[1]), id as string);
      if (p?.[0] === 'playlist') return toPanelPage(await c.playlist(p[1]), id as string);
      throw new Error('bad page');
    },
    library: async (which) => {
      const c = await need();
      if (which === 'starred') return toPanelPage(await c.starred());
      if (which === 'playlists') return toPanelPage(await c.playlists());
      if (which === 'albums') return toPanelPage(await c.albumList('alphabeticalByName'));
      if (which === 'artists') return toPanelPage(await c.artists());
      throw new Error('bad page');
    },
    more: async () => ({ items: [] }),
    lyrics: async (id) => {
      const p = parsePanelId(id);
      if (p?.[0] !== 'song') throw new Error('bad song');
      return toPanelLyrics(await (await need()).lyrics(p[1]), p[1]);
    },
    enqueue: async (req) => {
      const r = toNdRequest(req as YtEnqueueRequest);
      const main = host.mainWindow();
      if (!r || !main) return 0;
      const { tracks, start } = await resolve(r);
      if (tracks.length) main.webContents.send('nd:queue', tracks, r.mode, start);
      return tracks.length;
    },
  };
  ipcMain.handle('nd:lib', (e, method: unknown, ...args: unknown[]) => {
    if (!fromMain(e)) throw new Error('not allowed');
    if (!enabled()) throw new Error(ND_OFF);
    const fn = typeof method === 'string' && Object.hasOwn(panelCalls, method) ? panelCalls[method] : undefined;
    if (!fn) throw new Error('bad call');
    return fn(...args.slice(0, 3));
  });
  // "Save the playlist to the server": the window asks for a name, then creates it.
  ipcMain.on('nd:save-queue', (e, ids: unknown) => {
    if (!fromMain(e) || !Array.isArray(ids) || !ids.length || ids.length > 5000 || !ids.every(isNdId)) return;
    pendingSave = ids as string[];
    openNavidromeWindow('save-queue');
  });
  // While the lyrics page is open: the playing song's position, for synced lyrics.
  ipcMain.on('nd:position', (e, id: unknown, pos: unknown) => {
    if (!fromMain(e) || !watchingPosition || !isNdId(id) || typeof pos !== 'number') return;
    if (browser && !browser.isDestroyed()) browser.webContents.send('ndwin:position', id, pos);
  });
  // The player reports what it plays: "now playing" when a song starts (an empty id when it
  // plays something else), a scrobble once it has played long enough.
  ipcMain.on('nd:scrobble', async (e, id: unknown, submission: unknown) => {
    if (!fromMain(e) || !enabled() || (id !== '' && !isNdId(id))) return;
    const c = await api();
    if (!submission) {
      if (id !== nowPlaying.id) {
        nowPlaying = { id: id as string };
        if (browser && !browser.isDestroyed()) browser.webContents.send('ndwin:now-playing', id);
        if (id && c) {
          void c.song(id as string).then(
            (s) => {
              if (nowPlaying.id !== id) return;
              nowPlaying.starred = s.starred;
              nowPlaying.rating = s.rating ?? 0;
            },
            () => undefined,
          );
        }
      }
      if (!id) return;
    }
    if (!c || !id) return;
    c.scrobble(id as string, submission === true).catch((err) => console.warn('[navidrome] scrobble', message(err)));
  });
  ipcMain.handle('nd:toggle-star', async (e, id: unknown) => {
    if (!fromMain(e) || !isNdId(id)) throw new Error('bad song');
    try {
      return await setNdStar(id);
    } catch (err) {
      throw new Error(message(err));
    }
  });
}
