// Preload for the Navidrome window: browsing calls, stars and "play this", nothing else.
import { contextBridge, ipcRenderer } from 'electron';
import type { NavidromeWindowApi } from '../shared/api';

const api: NavidromeWindowApi = {
  account: () => ipcRenderer.invoke('ndwin:account'),
  connect: (server, user, password) => ipcRenderer.invoke('ndwin:connect', server, user, password),
  disconnect: () => ipcRenderer.invoke('ndwin:disconnect'),
  albums: (list, offset) => ipcRenderer.invoke('ndwin:albums', list, offset),
  album: (id) => ipcRenderer.invoke('ndwin:album', id),
  artist: (id) => ipcRenderer.invoke('ndwin:artist', id),
  playlist: (id) => ipcRenderer.invoke('ndwin:playlist', id),
  artists: () => ipcRenderer.invoke('ndwin:artists'),
  playlists: () => ipcRenderer.invoke('ndwin:playlists'),
  starred: () => ipcRenderer.invoke('ndwin:starred'),
  search: (query) => ipcRenderer.invoke('ndwin:search', query),
  radios: () => ipcRenderer.invoke('ndwin:radios'),
  lyrics: (songId) => ipcRenderer.invoke('ndwin:lyrics', songId),
  rate: (id, rating) => ipcRenderer.invoke('ndwin:rate', id, rating),
  watchPosition: (on) => ipcRenderer.send('ndwin:watch-position', on),
  onPosition: (cb) => {
    ipcRenderer.on('ndwin:position', (_e, id: string, seconds: number) => cb(id, seconds));
  },
  onRated: (cb) => {
    ipcRenderer.on('ndwin:rated', (_e, id: string, rating: number) => cb(id, rating));
  },
  onShowLyrics: (cb) => {
    ipcRenderer.on('ndwin:show-lyrics', () => cb());
  },
  enqueue: (req) => ipcRenderer.invoke('ndwin:enqueue', req),
  setStar: (kind, id, on) => ipcRenderer.invoke('ndwin:star', kind, id, on),
  onAccountChanged: (cb) => {
    ipcRenderer.on('ndwin:account', () => cb());
  },
  onNowPlaying: (cb) => {
    ipcRenderer.on('ndwin:now-playing', (_e, id: string) => cb(id));
    ipcRenderer.send('ndwin:now-playing');
  },
  onStarred: (cb) => {
    ipcRenderer.on('ndwin:starred', (_e, id: string, starred: boolean) => cb(id, starred));
  },
  onFocusSearch: (cb) => {
    ipcRenderer.on('ndwin:focus-search', () => cb());
  },
};

contextBridge.exposeInMainWorld('nd', api);
