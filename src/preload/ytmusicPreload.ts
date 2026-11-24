// Preload for the YouTube Music window: browsing calls and "play this", nothing else.
import { contextBridge, ipcRenderer } from 'electron';
import type { YtMusicWindowApi } from '../shared/api';

const api: YtMusicWindowApi = {
  account: () => ipcRenderer.invoke('ytmwin:account'),
  signIn: () => ipcRenderer.send('ytmwin:sign-in'),
  signOut: () => ipcRenderer.invoke('ytmwin:sign-out'),
  home: () => ipcRenderer.invoke('ytmwin:home'),
  search: (query, filter) => ipcRenderer.invoke('ytmwin:search', query, filter),
  suggestions: (query) => ipcRenderer.invoke('ytmwin:suggestions', query),
  browse: (browseId, params) => ipcRenderer.invoke('ytmwin:browse', browseId, params),
  library: (which) => ipcRenderer.invoke('ytmwin:library', which),
  more: (token) => ipcRenderer.invoke('ytmwin:more', token),
  enqueue: (req) => ipcRenderer.invoke('ytmwin:enqueue', req),
  onAccountChanged: (cb) => {
    ipcRenderer.on('ytmwin:account', () => cb());
  },
  onAd: (cb) => {
    ipcRenderer.on('ytmwin:ad', (_e, ad: boolean, skippable: boolean) => cb(ad, skippable));
  },
  skipAd: () => ipcRenderer.send('ytmwin:skip-ad'),
  onNowPlaying: (cb) => {
    ipcRenderer.on('ytmwin:now-playing', (_e, id: string) => cb(id));
    ipcRenderer.send('ytmwin:now-playing');
  },
  setLike: (videoId, liked) => ipcRenderer.invoke('ytmwin:like', videoId, liked),
  onLiked: (cb) => {
    ipcRenderer.on('ytmwin:liked', (_e, videoId: string, liked: boolean) => cb(videoId, liked));
  },
  onFocusSearch: (cb) => {
    ipcRenderer.on('ytmwin:focus-search', () => cb());
  },
  lyrics: (videoId) => ipcRenderer.invoke('ytmwin:lyrics', videoId),
  watchPosition: (on) => ipcRenderer.send('ytmwin:watch-position', on),
  onPosition: (cb) => {
    ipcRenderer.on('ytmwin:position', (_e, videoId: string, seconds: number) => cb(videoId, seconds));
  },
  onShowLyrics: (cb) => {
    ipcRenderer.on('ytmwin:show-lyrics', () => cb());
  },
  playlistTargets: (videoIds) => ipcRenderer.invoke('ytmwin:playlist-targets', videoIds),
  createPlaylist: (title, videoIds, sourceId) => ipcRenderer.invoke('ytmwin:playlist-create', title, videoIds, sourceId),
  deletePlaylist: (id) => ipcRenderer.invoke('ytmwin:playlist-delete', id),
  editPlaylist: (id, edit) => ipcRenderer.invoke('ytmwin:playlist-edit', id, edit),
  playerSongs: () => ipcRenderer.invoke('ytmwin:player-songs'),
};

contextBridge.exposeInMainWorld('ytm', api);
