// Shim of the Windows Media Player scripting object model that skins script against.
import type { Track } from '../../../shared/api';
import { formatTime, type PlayerCore } from '../../core/player';
import { com } from './script';

/** WMPPlayState values. */
export const PlayState = {
  undefined: 0, stopped: 1, paused: 2, playing: 3, scanForward: 4, scanReverse: 5, buffering: 6,
  waiting: 7, mediaEnded: 8, transitioning: 9, ready: 10, reconnecting: 11,
} as const;

/**
 * Globals that WMP's shared skin library (scriptFile="res://wmploc.dll/RT_TEXT/#132")
 * provides. Almost every skin includes it; in practice skins only use its enum constants.
 */
export const WMP_LIBRARY_GLOBALS: Record<string, number> = {
  psUndefined: 0, psStopped: 1, psPaused: 2, psPlaying: 3, psScanForward: 4, psScanReverse: 5, psBuffering: 6,
  psWaiting: 7, psMediaEnded: 8, psTransitioning: 9, psReady: 10, psReconnecting: 11, psLast: 12,
  osUndefined: 0, osPlaylistChanging: 1, osPlaylistLocating: 2, osPlaylistConnecting: 3, osPlaylistLoading: 4,
  osPlaylistOpening: 5, osPlaylistOpenNoMedia: 6, osPlaylistChanged: 7, osMediaChanging: 8, osMediaLocating: 9,
  osMediaConnecting: 10, osMediaLoading: 11, osMediaOpening: 12, osMediaOpen: 13, osBeginCodecAcquisition: 14,
  osEndCodecAcquisition: 15, osBeginLicenseAcquisition: 16, osEndLicenseAcquisition: 17,
  osBeginIndividualization: 18, osEndIndividualization: 19, osMediaWaiting: 20, osOpeningUnknownURL: 21,
};

export function wmpPlayState(p: PlayerCore): number {
  switch (p.state) {
    case 'playing': return PlayState.playing;
    case 'paused': return PlayState.paused;
    case 'buffering': return PlayState.buffering;
    case 'ended': return PlayState.mediaEnded;
    default: return p.current ? PlayState.stopped : PlayState.undefined;
  }
}

class Media {
  constructor(private track: Track, private core: PlayerCore) {}
  get name() { return this.track.title; }
  set name(v: string) { this.track.title = String(v); }
  get duration() { return this.core.current === this.track ? this.core.duration : this.track.duration; }
  get durationString() { return formatTime(this.duration); }
  get sourceURL() { return this.track.url; }
  get imageSourceWidth() { return this.core.current === this.track ? this.core.media.videoWidth : 0; }
  get imageSourceHeight() { return this.core.current === this.track ? this.core.media.videoHeight : 0; }
  get attributeCount() { return 6; }
  getItemInfo(attr: string): string {
    const a = String(attr).toLowerCase();
    if (a === 'title' || a === 'name') return this.track.title;
    if (a === 'author' || a === 'artist' || a === 'wm/albumartist' || a === 'displayartist') return this.track.artist;
    if (a === 'album' || a === 'wm/albumtitle' || a === 'albumid') return this.track.album;
    if (a === 'sourceurl') return this.track.url;
    if (a === 'filetype') return this.track.fileName.split('.').pop() ?? '';
    if (a === 'duration') return String(Math.round(this.duration));
    // WMP always fills these in. Disney_Mix_Central's metadata ticker calls itself forever when
    // MediaType, FileType, Bitrate and Author all come back empty.
    if (a === 'mediatype') return this.isVideo() ? 'video' : 'audio';
    if (a === 'bitrate') return this.track.bitrate ? String(this.track.bitrate * 1000) : '';
    return '';
  }
  private isVideo(): boolean {
    if (this.core.current === this.track && this.core.media.videoWidth > 0) return true;
    return /\.(mp4|m4v|mkv|webm|avi|mov|wmv|asf|mpe?g|ogv|flv|ts|m2ts|3gp)$/i.test(this.track.fileName);
  }
  getAttributeName(i: number): string {
    return ['Title', 'Author', 'WM/AlbumTitle', 'SourceURL', 'Duration', 'FileType'][i] ?? '';
  }
  setItemInfo(): void {}
  isReadOnlyItem(): boolean { return true; }
  isMemberOf(): boolean { return false; }
  isIdentical(other: unknown): boolean { return other instanceof Media && other.track === this.track; }
}

/** A playlist that is not the player's (playlistCollection.newPlaylist): holds items, plays nothing. */
function detachedPlaylist(name: string) {
  const items: unknown[] = [];
  return com({
    name,
    get count() { return items.length; },
    item: (i: number) => items[Number(i)] ?? null,
    appendItem: (m: unknown) => void items.push(m),
    insertItem: (i: number, m: unknown) => void items.splice(Number(i), 0, m),
    removeItem: (m: unknown) => {
      const i = items.indexOf(m);
      if (i >= 0) items.splice(i, 1);
    },
    moveItem: (from: number, to: number) => void items.splice(Number(to), 0, ...items.splice(Number(from), 1)),
    clear: () => void (items.length = 0),
    getItemInfo: () => '',
    setItemInfo: () => {},
    get attributeCount() { return 0; },
  });
}

export function createPlayerObject(core: PlayerCore) {
  // WMP goes osMediaChanging → … → osMediaOpen on every track change; skins key off
  // OpenState_onchange == osMediaOpen to refresh metadata, so model the transition.
  let openState = core.current ? WMP_LIBRARY_GLOBALS.osMediaOpen : WMP_LIBRARY_GLOBALS.osUndefined;
  core.on('track', () => {
    openState = core.current ? WMP_LIBRARY_GLOBALS.osMediaChanging : WMP_LIBRARY_GLOBALS.osUndefined;
  });
  core.on('opened', () => {
    openState = WMP_LIBRARY_GLOBALS.osMediaOpen;
  });
  const mediaCache = new WeakMap<Track, object>();
  // WMP never hands skins a null currentMedia (dozens of skins read
  // player.currentMedia.name / ImageSourceWidth unguarded at load): use an empty item.
  const emptyMedia = com(new Media({ url: '', title: '', artist: '', album: '', duration: 0, fileName: '' }, core));
  const media = (t: Track | undefined) => {
    if (!t) return emptyMedia;
    let m = mediaCache.get(t);
    if (!m) mediaCache.set(t, (m = com(new Media(t, core))));
    return m;
  };

  const controls = com({
    play: () => void core.play(),
    pause: () => core.pause(),
    stop: () => core.stop(),
    next: () => core.next(),
    previous: () => core.previous(),
    fastForward: () => core.skipBy(10),
    fastReverse: () => core.skipBy(-10),
    step: () => core.skipBy(1 / 30),
    get currentPosition() { return core.position; },
    set currentPosition(v: number) {
      const t = Number(v) || 0;
      // Skins often write the position straight back from currentPosition_onchange /
      // value_onchange; ignoring no-op seeks keeps that from stuttering playback.
      if (Math.abs(t - core.position) < 0.3) return;
      core.seek(t);
    },
    get currentPositionString() { return core.current ? formatTime(core.position) : ''; },
    get currentPositionTimecode() { return formatTime(core.position); },
    get currentItem() { return media(core.current); },
    set currentItem(m: unknown) {
      const idx = core.playlist.findIndex((t) => media(t) === m);
      if (idx >= 0) core.load(idx, true);
    },
    get currentMarker() { return 0; },
    // Audio tracks ("audio languages"); WMP numbers them from 1.
    get audioLanguageCount() { return core.audioTracks.length; },
    getAudioLanguageDescription: (i: number) => core.audioTracks[Number(i) - 1]?.label ?? '',
    getAudioLanguageID: (i: number) => Number(i) || 0,
    getLanguageName: (id: number) => core.audioTracks[Number(id) - 1]?.label ?? '',
    get currentAudioLanguageIndex() { return core.audioTracks.length ? core.audioTrack + 1 : 0; },
    set currentAudioLanguageIndex(v: number) { core.setAudioTrack(Number(v) - 1); },
    get currentAudioLanguage() { return core.audioTracks.length ? core.audioTrack + 1 : 0; },
    set currentAudioLanguage(v: number) { core.setAudioTrack(Number(v) - 1); },
    playItem: (m: unknown) => {
      const idx = core.playlist.findIndex((t) => media(t) === m);
      if (idx >= 0) core.load(idx, true);
    },
    isAvailable: (name: string) => {
      const n = String(name).toLowerCase();
      const has = core.playlist.length > 0;
      const playing = core.state === 'playing' || core.state === 'buffering';
      switch (n) {
        case 'play': return has && !playing;
        case 'pause': return playing;
        case 'stop': return has && core.state !== 'stopped';
        case 'next': case 'previous': return core.playlist.length > 0;
        case 'fastforward': case 'fastreverse': return playing;
        case 'currentposition': case 'seek': return !!core.current && core.duration > 0;
        case 'currentitem': return has;
        default: return false;
      }
    },
  });

  const settings = com({
    get volume() { return Math.round(core.volume * 100); },
    set volume(v: number) { core.setVolume((Number(v) || 0) / 100); },
    get mute() { return core.muted; },
    set mute(v: unknown) { core.setMuted(v === true || v === 'true' || v === 1); },
    get balance() { return Math.round(core.balance * 100); },
    set balance(v: number) { core.setBalance((Number(v) || 0) / 100); },
    get rate() { return core.media.playbackRate; },
    set rate(v: number) { core.media.playbackRate = Number(v) || 1; },
    autoStart: true,
    playCount: 1,
    enableErrorDialogs: false,
    invokeURLs: false,
    baseURL: '',
    defaultFrame: '',
    getMode: (mode: string) => {
      const m = String(mode).toLowerCase();
      return m === 'shuffle' ? core.shuffle : m === 'loop' ? core.repeat : false;
    },
    setMode: (mode: string, on: unknown) => {
      const m = String(mode).toLowerCase();
      const v = on === true || on === 'true' || on === 1;
      if (m === 'shuffle') core.shuffle = v;
      if (m === 'loop') core.repeat = v;
    },
    isAvailable: (name: string) => ['volume', 'mute', 'rate', 'balance'].includes(String(name).toLowerCase()),
  });

  const currentPlaylist = com({
    get count() { return core.playlist.length; },
    get name() { return 'Now Playing'; },
    set name(_v: string) {},
    item: (i: number) => media(core.playlist[Number(i)]),
    clear: () => core.clear(),
    appendItem: () => {},
    removeItem: (m: unknown) => {
      const idx = core.playlist.findIndex((t) => media(t) === m);
      if (idx >= 0) core.removeTracks([idx]);
    },
    getItemInfo: () => '',
    get attributeCount() { return 0; },
  });

  const statusText = () => {
    if (core.lastError) return core.lastError;
    switch (core.state) {
      case 'playing': return 'Playing';
      case 'paused': return 'Paused';
      case 'buffering': return 'Buffering';
      case 'ended': return 'Media ended';
      default: return core.current ? 'Stopped' : 'Ready';
    }
  };

  const emptyCollection = com({
    getAll: () => currentPlaylist,
    getByName: () => currentPlaylist,
    getByAuthor: () => currentPlaylist,
    getByAlbum: () => currentPlaylist,
    getByGenre: () => currentPlaylist,
    getAttributeStringCollection: () => com({ count: 0, item: () => '' }),
    getPlaylistNames: () => com({ count: 0, item: () => '' }),
    getByQuery: () => currentPlaylist,
    newQuery: () => com({ addCondition: () => {}, beginNextGroup: () => {} }),
    // A detached, empty playlist: we keep no media library, so nothing is ever saved.
    newPlaylist: (name: unknown) => detachedPlaylist(String(name ?? '')),
    importPlaylist: (pl: unknown) => pl,
    remove: () => {},
    setDeleted: () => {},
    isDeleted: () => false,
  });

  return com({
    controls,
    settings,
    get currentMedia() { return media(core.current); },
    set currentMedia(m: unknown) { controls.playItem(m); },
    get currentPlaylist() { return currentPlaylist; },
    set currentPlaylist(_v: unknown) {},
    get playState() { return wmpPlayState(core); },
    get openState() { return openState; },
    get status() { return statusText(); },
    get URL() { return core.current?.url ?? ''; },
    set URL(_v: string) { /* only files the user opened may be played */ },
    get fullScreen() { return core.fullscreen; },
    set fullScreen(v: unknown) { core.requestFullscreen(v === true || v === 'true' || v === 1); },
    uiMode: 'full',
    enabled: true,
    enableContextMenu: true,
    stretchToFit: true,
    windowlessVideo: false,
    isOnline: false,
    versionInfo: '12.0.19041.1',
    mediaCollection: emptyCollection,
    playlistCollection: emptyCollection,
    get error() { return com({ errorCount: core.lastError ? 1 : 0, clearErrorQueue: () => (core.lastError = ''), item: () => com({ errorDescription: core.lastError }) }); },
    get network() {
      // WMP reports the clip's encoded bitrate (bits/s) as both, for local files too.
      const bps = Math.round((core.current?.bitrate ?? 0) * 1000);
      const protocol = /^https?:/i.test(core.current?.url ?? '') ? 'http' : 'file';
      return com({ bufferingProgress: 100, downloadProgress: 100, bitRate: bps, receptionQuality: 100, bufferingCount: 0, bufferingTime: 0, lostPackets: 0, receivedPackets: 0, recoveredPackets: 0, sourceProtocol: protocol, bandWidth: bps, maxBitRate: bps, maxBandwidth: bps, frameRate: 0, framesSkipped: 0 });
    },
    // Captions: WMP's SAMI API mapped onto the player's subtitle tracks.
    get closedCaption() {
      return com({
        SAMIFileName: '',
        get SAMILangCount() { return core.subtitleTracks.length; },
        getSAMILangName: (i: number) => core.subtitleTracks[Number(i)]?.label ?? '',
        getSAMILangID: (i: number) => Number(i) || 0,
        get SAMILang() { return core.subtitleTracks[core.subtitleTrack]?.label ?? ''; },
        set SAMILang(name: string) {
          const i = core.subtitleTracks.findIndex((t) => t.label === name || t.lang === name);
          if (i >= 0) void core.setSubtitleTrack(i);
        },
        SAMIStyle: '',
        captioningId: '',
      });
    },
    get dvd() { return com({ isAvailable: () => false, topMenu: () => {}, titleMenu: () => {} }); },
    get cdromCollection() { return com({ count: 0, item: () => null }); },
    close: () => core.stop(),
    launchURL: () => {},
    openPlayer: () => {},
  });
}

/** Persistent per-skin key/value store behind theme.savePreference / mediacenter. */
export class PrefStore {
  constructor(private prefix: string) {}
  get(name: string): string | undefined {
    try {
      return localStorage.getItem(`${this.prefix}:${String(name).toLowerCase()}`) ?? undefined;
    } catch {
      return undefined;
    }
  }
  set(name: string, value: unknown): void {
    try {
      localStorage.setItem(`${this.prefix}:${String(name).toLowerCase()}`, String(value));
    } catch {
      /* ignore */
    }
  }
}

/** `mediacenter`: arbitrary persisted properties shared by all skins. */
export function createMediaCenter(): object {
  const store = new PrefStore('wmp-mediacenter');
  const defaults: Record<string, unknown> = {
    effecttype: '', effectpreset: 0, equalizerview: false, videozoom: 100, shuffle: false, loop: false,
    showeffects: true, showtitles: true, showplaylist: true, showequalizer: false,
  };
  return new Proxy(Object.create(null), {
    has: () => true,
    get(_t, key) {
      if (typeof key !== 'string') return undefined;
      const k = key.toLowerCase();
      const v = store.get(k);
      if (v === undefined) return defaults[k] ?? '';
      if (v === 'true') return true;
      if (v === 'false') return false;
      return v !== '' && !Number.isNaN(Number(v)) ? Number(v) : v;
    },
    set(_t, key, value) {
      if (typeof key === 'string') store.set(key, value);
      return true;
    },
  });
}
