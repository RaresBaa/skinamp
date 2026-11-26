import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ContextAction, PlayerApi, ServiceSettings, SkinFile, SubtitleFile, Track } from '../shared/api';
import type { YtPlayerStatus, YtQueueMode, YtVideoSignal } from '../shared/ytmusic';
import type { NdQueueMode } from '../shared/navidrome';

const trackListeners: ((t: Track[]) => void)[] = [];
const skinListeners: ((s: SkinFile) => void)[] = [];
const subtitleListeners: ((s: SubtitleFile[]) => void)[] = [];
const isSubtitle = (p: string) => /\.(srt|vtt|ass|ssa)$/i.test(p);

// Drops are handled here, in the isolated preload world, so page scripts
// (including untrusted skin scripts) never get a "register this path" API.
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const files = Array.from(e.dataTransfer?.files ?? []);
  void handleDrop(files.map((f) => webUtils.getPathForFile(f)).filter(Boolean));
});
// Drops on extra view windows, forwarded by the main process (see viewPreload.ts).
ipcRenderer.on('drop:paths', (_e, paths: string[]) => void handleDrop(paths));

async function handleDrop(paths: string[]): Promise<void> {
  const isSkin = (p: string) => /\.(wmz|wsz|wal|kjofol|vlt|skinamp)$/i.test(p);
  const skinPath = paths.find(isSkin);
  if (skinPath) {
    const skin = (await ipcRenderer.invoke('skin:dropped', skinPath)) as SkinFile | null;
    if (skin) skinListeners.forEach((cb) => cb(skin));
  }
  const subs = paths.filter(isSubtitle);
  if (subs.length) {
    const files = (await ipcRenderer.invoke('subs:dropped', subs)) as SubtitleFile[];
    if (files.length) subtitleListeners.forEach((cb) => cb(files));
  }
  const media = paths.filter((p) => !isSkin(p) && !isSubtitle(p));
  if (media.length) {
    const tracks = (await ipcRenderer.invoke('media:dropped', media)) as Track[];
    if (tracks.length) trackListeners.forEach((cb) => cb(tracks));
  }
}

const api: PlayerApi = {
  platform: process.platform,
  openFiles: () => ipcRenderer.invoke('media:open'),
  openFolder: () => ipcRenderer.invoke('media:open-folder'),
  loadPlaylist: () => ipcRenderer.invoke('playlist:load'),
  savePlaylist: (items) => ipcRenderer.invoke('playlist:save', items),
  pickSkin: () => ipcRenderer.invoke('skin:pick'),
  pickSkinsToImport: () => ipcRenderer.invoke('skin:pick-import'),
  saveToLibrary: (fileName, bytes, remember) => ipcRenderer.invoke('library:save', fileName, bytes, remember),
  listLibrary: () => ipcRenderer.invoke('library:list'),
  loadLibrarySkin: (path) => ipcRenderer.invoke('library:load', path),
  mountHtmlSkin: (bytes) => ipcRenderer.invoke('skin:mount-html', bytes),
  unmountHtmlSkin: (url) => ipcRenderer.send('skin:unmount-html', url),
  onLibrarySkinChosen: (cb) => {
    ipcRenderer.on('menu:library-skin', (_e, path: string) => cb(path));
  },
  lastSkin: () => ipcRenderer.invoke('skin:last'),
  forgetSkin: () => ipcRenderer.invoke('skin:forget'),
  initialTracks: () => ipcRenderer.invoke('media:initial'),
  onTracksAdded: (cb) => void trackListeners.push(cb),
  onQuickPick: (entry, tracks) => {
    ipcRenderer.on('qs:play-entry', (_e, index: number, queue: boolean) => entry(index, queue));
    ipcRenderer.on('qs:play-tracks', (_e, t: Track[], queue: boolean) => tracks(t, queue));
  },
  onPlaylistRequest: (cb) => {
    ipcRenderer.on('player:playlist-request', (_e, id: number) => ipcRenderer.send('player:playlist', id, cb()));
  },
  onSkinDropped: (cb) => void skinListeners.push(cb),
  onImportSkins: (cb) => {
    ipcRenderer.on('skin:import-files', (_e, files: SkinFile[]) => cb(files));
  },
  onPointer: (cb) => {
    ipcRenderer.on('win:pointer', (_e, target: string | null, x: number, y: number) => cb(target, x, y));
  },
  onDragPointer: (cb) => {
    const fn = (_e: unknown, x: number, y: number) => cb(x, y);
    ipcRenderer.on('win:drag-pointer', fn);
    return () => void ipcRenderer.removeListener('win:drag-pointer', fn);
  },
  onMenuAction: (cb) => {
    ipcRenderer.on('menu:action', (_e, action: ContextAction) => cb(action));
  },
  showContextMenu: (target) => ipcRenderer.send('menu:show', target),
  media: {
    details: (url) => ipcRenderer.invoke('media:details', url),
    streamUrl: (url, start, audio, exact) =>
      `${url.replace(/^media:\/\/track\//, 'media://stream/')}?t=${Math.max(0, start).toFixed(3)}&a=${audio | 0}${exact ? '&x=1' : ''}&n=${Date.now()}`,
    streamStart: (url, t) => ipcRenderer.invoke('media:stream-start', url, t),
    sidecarSubtitle: (url, id) => ipcRenderer.invoke('subs:sidecar', url, id),
    embeddedSubtitle: (url, index) => ipcRenderer.invoke('subs:embedded', url, index),
    pickSubtitle: () => ipcRenderer.invoke('subs:pick'),
    onSubtitlesDropped: (cb) => void subtitleListeners.push(cb),
    setMenuInfo: (info) => ipcRenderer.send('menu:media-info', info),
    onTrackChosen: (cb) => {
      ipcRenderer.on('menu:track', (_e, kind: 'audio' | 'subtitle', index: number) => cb(kind, index));
    },
  },
  window: {
    setSize: (w, h, target) => ipcRenderer.send('win:set-size', w, h, target),
    getPosition: (target) => ipcRenderer.invoke('win:get-position', target),
    setPosition: (x, y, target) => ipcRenderer.send('win:set-position', x, y, target),
    setBounds: (x, y, w, h, target) => ipcRenderer.send('win:set-bounds', x, y, w, h, target),
    closeSkinWindows: (mount) => ipcRenderer.send('win:close-skin-windows', mount),
    setClickThrough: (ignore, target) => ipcRenderer.send('win:click-through', ignore, target),
    trackDrag: (on) => ipcRenderer.send('win:drag-track', on),
    setSkipTaskbar: (skip, target) => ipcRenderer.send('win:skip-taskbar', skip, target),
    armDrops: (target) => ipcRenderer.send('view:arm', target),
    minimize: (target) => ipcRenderer.send('win:minimize', target),
    close: (target) => ipcRenderer.send('win:close', target),
    show: (target) => ipcRenderer.send('win:show', target),
    setFullscreen: (on) => ipcRenderer.send('win:fullscreen', on),
  },
  nd: {
    scrobble: (songId, submission) => ipcRenderer.send('nd:scrobble', songId, submission),
    toggleStar: (songId) => ipcRenderer.invoke('nd:toggle-star', songId),
    onQueue: (cb) => {
      ipcRenderer.on('nd:queue', (_e, tracks: Track[], mode: NdQueueMode, start: number) => cb(tracks, mode, start));
    },
    openWindow: () => ipcRenderer.send('nd:open-window'),
    onWatchPosition: (cb) => {
      ipcRenderer.on('nd:watch-position', (_e, on: boolean) => cb(on));
    },
    position: (songId, seconds) => ipcRenderer.send('nd:position', songId, seconds),
    saveQueue: (songIds) => ipcRenderer.send('nd:save-queue', songIds),
    lib: (method, ...args) => ipcRenderer.invoke('nd:lib', method, ...args),
  },
  ytm: {
    load: (videoId, autoplay) => ipcRenderer.send('ytm:load', videoId, autoplay),
    preload: (videoId) => ipcRenderer.send('ytm:preload', videoId),
    command: (cmd) => ipcRenderer.send('ytm:command', cmd),
    cover: (url) => ipcRenderer.invoke('ytm:cover', url),
    more: (token) => ipcRenderer.invoke('ytm:more', token),
    onStatus: (cb) => {
      ipcRenderer.on('ytm:status', (_e, s: YtPlayerStatus) => cb(s));
    },
    onFrame: (cb) => {
      ipcRenderer.on('ytm:frame', (_e, freq: Uint8Array, wave: Uint8Array) => cb(freq, wave));
    },
    videoSignal: (m) => ipcRenderer.send('ytm:video-signal', m),
    onVideoSignal: (cb) => {
      ipcRenderer.on('ytm:video-signal', (_e, m: YtVideoSignal) => cb(m));
    },
    onQueue: (cb) => {
      ipcRenderer.on('ytm:queue', (_e, tracks: Track[], mode: YtQueueMode, start: number, continuation?: string) => cb(tracks, mode, start, continuation));
    },
    openWindow: () => ipcRenderer.send('ytm:open-window'),
    radio: (seed) => ipcRenderer.invoke('ytm:radio', seed),
    toggleLike: (videoId) => ipcRenderer.invoke('ytm:toggle-like', videoId),
    lib: (method, ...args) => ipcRenderer.invoke('ytm:lib', method, ...args),
  },
  services: {
    get: () => ipcRenderer.invoke('services:get'),
    onChanged: (cb) => {
      ipcRenderer.on('services:changed', (_e, s: ServiceSettings) => cb(s));
    },
  },
  devOptions: () => ipcRenderer.sendSync('dev:options') as { screenshot: boolean; autoplay: boolean; importSkin?: boolean; logInput?: boolean },
  captureScreenshot: (info) => ipcRenderer.invoke('dev:screenshot', info),
};

contextBridge.exposeInMainWorld('api', api);
