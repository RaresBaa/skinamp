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
};

contextBridge.exposeInMainWorld('ytm', api);
