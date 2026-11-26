// Skin-independent playback core. Skins (native or WMP) only talk to this.
import type { SubtitleFile, Track, TrackDetails } from '../../shared/api';
import { parseSubtitles, plainCueText, type Cue } from './subtitles';
import { isNdRadioUrl } from '../../shared/navidrome';

export type PlayState = 'stopped' | 'paused' | 'playing' | 'buffering' | 'ended';

/**
 * 'opened' fires once the current track's metadata (duration, video size) is known.
 * 'video' fires when the picture size changes, including to and from 0×0 (no video).
 * 'fullscreen' fires when fullscreen video starts or ends.
 * 'tracks' fires when the audio / subtitle track lists or the selected ones change.
 */
export type PlayerEvent = 'state' | 'track' | 'opened' | 'time' | 'volume' | 'playlist' | 'mode' | 'error' | 'video' | 'fullscreen' | 'tracks';

const ALL_EVENTS: PlayerEvent[] = ['state', 'track', 'opened', 'time', 'volume', 'playlist', 'mode', 'error', 'video', 'fullscreen', 'tracks'];

/** What the core needs from the main process (window.api.media in the app). */
export interface MediaBackend {
  details(url: string): Promise<TrackDetails>;
  streamUrl(url: string, start: number, audio: number, exact?: boolean): string;
  streamStart(url: string, t: number): Promise<number>;
  sidecarSubtitle(url: string, id: number): Promise<SubtitleFile | null>;
  embeddedSubtitle(url: string, index: number): Promise<string | null>;
}

/** What a remote engine (YouTube Music's hidden page) reports about the track it plays. */
export interface RemoteStatus {
  /** The playlist URL of the track this is about. */
  url: string;
  state: 'idle' | 'loading' | 'playing' | 'paused' | 'buffering' | 'ended' | 'error';
  position: number;
  duration: number;
  /** An ad plays before the track. */
  ad: boolean;
  error?: string;
  /** The remote page shows a moving picture (a music video, or an ad). */
  video?: boolean;
}

/**
 * Plays tracks the <video> element can't: YouTube Music's, through its own page. The core
 * keeps the playlist, state and volume; the engine plays and reports back.
 */
export interface RemoteEngine {
  handles(url: string): boolean;
  load(url: string, autoplay: boolean): void;
  play(): void;
  pause(): void;
  /** Release: a local track plays now. */
  stop(): void;
  seek(seconds: number): void;
  setVolume(volume: number, muted: boolean): void;
  /** Playback speed (the remote page applies it to the track, never to ads). */
  setRate(rate: number): void;
  setEq(enabled: boolean, gains: number[], preampDb: number, balance: number): void;
  /** A remote cover image as a data: URL. */
  cover(url: string): Promise<string | null>;
  frequencies(out: Uint8Array): void;
  waveform(out: Uint8Array): void;
  readonly sampleRate: number;
  onStatus(cb: (s: RemoteStatus) => void): void;
  /** The remote picture as a live stream; shown in the <video> element while `video` says so. */
  onVideo?(cb: (stream: MediaStream | null) => void): void;
  /** The track that will play next (gapless: the engine gets it ready). */
  preload?(url: string): void;
}

export interface MediaTrackInfo {
  label: string;
  /** ISO 639 code, or '' */
  lang: string;
}

interface SubtitleEntry extends MediaTrackInfo {
  load(): Promise<Cue[] | null>;
  cues?: Cue[];
  isDefault?: boolean;
}

const NATIVE_AUDIO = /^(aac|mp3|opus|vorbis|flac|pcm_\w+)$/;

/** How video fills its area: letterboxed, cropped to fill, or stretched. */
export type VideoFit = 'contain' | 'cover' | 'fill';

export class PlayerCore {
  /** A <video> element plays audio too, and video skins can re-parent it. */
  readonly media: HTMLVideoElement;
  playlist: Track[] = [];
  index = -1;
  private _shuffle = false;
  private _repeat = false;
  get shuffle(): boolean {
    return this._shuffle;
  }
  set shuffle(v: boolean) {
    if (v === this._shuffle) return;
    this._shuffle = v;
    this.emit('mode');
  }
  get repeat(): boolean {
    return this._repeat;
  }
  set repeat(v: boolean) {
    if (v === this._repeat) return;
    this._repeat = v;
    this.emit('mode');
  }
  private _repeatOne = false;
  /** Replay the current track when it ends (wins over `repeat`). */
  get repeatOne(): boolean {
    return this._repeatOne;
  }
  set repeatOne(v: boolean) {
    if (v === this._repeatOne) return;
    this._repeatOne = v;
    this.emit('mode');
  }
  private _rate = 1;
  /** Playback speed, 0.25…4 (pitch kept). Stays set across tracks. */
  get rate(): number {
    return this._rate;
  }
  setRate(rate: number): void {
    const r = Math.max(0.25, Math.min(4, Math.round(rate * 100) / 100));
    if (!Number.isFinite(r) || r === this._rate) return;
    // The remote engine's position estimate runs at the old speed until now.
    if (this.remoteOn) {
      this.remotePos = this.position;
      this.remoteAt = performance.now();
    }
    this._rate = r;
    this.media.defaultPlaybackRate = r;
    this.media.playbackRate = r;
    if (this.remoteOn) this.remote?.setRate(r);
    this.emit('mode');
  }
  state: PlayState = 'stopped';
  /** Sound is (about to be) coming out: playing, or buffering on the way to it. */
  get isPlaying(): boolean {
    return this.state === 'playing' || this.state === 'buffering';
  }
  lastError = '';
  /** Picture size of the current track; 0×0 for audio (or before its metadata loads). */
  videoWidth = 0;
  videoHeight = 0;
  private _fit: VideoFit = 'contain';
  get videoFit(): VideoFit {
    return this._fit;
  }
  set videoFit(v: VideoFit) {
    if (v === this._fit || !['contain', 'cover', 'fill'].includes(v)) return;
    this._fit = v;
    this.media.style.objectFit = v;
    this.emit('video');
  }
  private _fullscreen = false;
  /** Set by the fullscreen controller (see videoFullscreen.ts), not by skins directly. */
  get fullscreen(): boolean {
    return this._fullscreen;
  }
  setFullscreenFlag(on: boolean): void {
    if (on === this._fullscreen) return;
    this._fullscreen = on;
    this.emit('fullscreen');
  }
  /** Installed by the fullscreen controller; skins call requestFullscreen(). */
  fullscreenHandler?: (on: boolean) => void;
  requestFullscreen(on: boolean): void {
    if (this.videoWidth || !on) this.fullscreenHandler?.(on);
  }

  /** Main-process services: stream details, ffmpeg playback, subtitles. Optional (tests). */
  backend?: MediaBackend;

  // ── Audio and subtitle tracks of the current file ──
  audioTracks: MediaTrackInfo[] = [];
  audioTrack = 0;
  private subs: SubtitleEntry[] = [];
  get subtitleTracks(): MediaTrackInfo[] {
    return this.subs.map(({ label, lang }) => ({ label, lang }));
  }
  /** -1 = off */
  subtitleTrack = -1;
  /** One TextTrack, reused for every subtitle (TextTracks can't be removed from an element). */
  private subsTrack: TextTrack;

  // ── Source: the file itself, or an ffmpeg stream of it starting at `offset` seconds ──
  private details: TrackDetails | null = null;
  private detailsP: Promise<TrackDetails | null> = Promise.resolve(null);
  /** Playing through ffmpeg (a live fragmented-MP4 stream of the file). */
  streaming = false;
  private offset = 0;
  /** The source is being swapped: hide the transient emptied/paused states from skins. */
  private switching = false;
  private pendingSeek: number | null = null;
  private seekTimer = 0;
  private loadToken = 0;
  /** play() was asked for and not since paused/stopped. */
  private wantPlay = false;
  /** Working around files that don't store their duration (see fixDuration). */
  private fixingDuration = false;

  // ── Remote playback (RemoteEngine): the current track plays outside the <video> element ──
  private remote?: RemoteEngine;
  /** The current track plays through the remote engine. */
  private remoteOn = false;
  /** Loaded without autoplay (or failed): play() has to start it with a fresh load. */
  private remoteCued = false;
  private remotePos = 0;
  private remoteAt = 0;
  private remoteDur = 0;
  private remoteOpened = false;
  /** The remote engine's picture, and whether its current track has one. */
  private remoteStream: MediaStream | null = null;
  private remoteVideo = false;

  /** Shuffle: the entry picked to come after `shuffleFor`, chosen ahead so it can be preloaded. */
  private shuffleNext = -1;
  private shuffleFor = -1;
  /** The upcoming entry last handed to the remote engine to preload. */
  private preloaded = '';

  private listeners = new Map<PlayerEvent, Set<() => void>>();
  private audioCtx?: AudioContext;
  private analyser?: AnalyserNode;

  constructor() {
    this.media = document.createElement('video');
    this.media.crossOrigin = 'anonymous'; // keeps the analyser readable for media:// URLs
    this.media.preload = 'auto';
    this.media.playsInline = true;
    this.media.className = 'core-media';
    document.body.appendChild(this.media);

    this.subsTrack = this.media.addTextTrack('subtitles', 'Subtitles');
    this.subsTrack.mode = 'disabled';

    const m = this.media;
    m.addEventListener('playing', () => !this.remoteOn && this.setState('playing'));
    m.addEventListener('pause', () => {
      if (this.switching || this.fixingDuration || this.remoteOn) return;
      if (this.state !== 'stopped' && this.state !== 'ended') this.setState('paused');
    });
    m.addEventListener('waiting', () => !this.remoteOn && this.setState('buffering'));
    m.addEventListener('ended', () => {
      if (this.fixingDuration || this.remoteOn) return;
      // The standby already started (just before the end): now the main element follows it.
      if (this.overlapping) return this.followStandby();
      if (this.handingOff) return;
      if (!this.gaplessNext(false)) this.onEnded();
    });
    m.addEventListener('timeupdate', () => {
      if (this.fixingDuration || this.remoteOn) return;
      this.armGapless();
      this.emit('time');
    });
    m.addEventListener('durationchange', () => {
      if (this.remoteOn) return;
      if (this.fixingDuration && Number.isFinite(m.duration)) this.endDurationFix();
      const t = this.current;
      // A stream's own duration is only what's left after its start offset.
      if (t && !this.streaming && Number.isFinite(m.duration)) t.duration = m.duration;
      this.emit('time');
    });
    m.addEventListener('volumechange', () => {
      if (this.remoteOn) this.remote?.setVolume(m.volume, m.muted);
      if (this.standby) {
        this.standby.volume = m.volume;
        this.standby.muted = m.muted;
      }
      this.emit('volume');
    });
    m.addEventListener('loadedmetadata', () => {
      if (this.remoteOn) return;
      this.updateVideoSize();
      // (Not for live radio: it has no end to find.)
      if (m.duration === Infinity && !this.streaming && !isNdRadioUrl(this.current?.url ?? '')) this.fixDuration();
      this.emit('opened');
    });
    m.addEventListener('loadeddata', () => (this.switching = false));
    m.addEventListener('resize', () => this.updateVideoSize());
    m.addEventListener('emptied', () => this.updateVideoSize());
    m.addEventListener('error', () => {
      if (this.remoteOn) return;
      this.endHandoff();
      this.switching = false;
      this.fixingDuration = false;
      // A Navidrome song Chromium can't decode although its suffix looked fine (ALAC in .m4a):
      // ask the server for MP3 instead, and keep asking for this entry (saved playlists too).
      // (Only when the server does serve the file: an error answer is not a format problem.)
      const t = this.current;
      if (t && !this.streaming && /^media:\/\/nd(-ep)?\/[^?]+$/.test(t.url) && m.getAttribute('src') === t.url) {
        const token = this.loadToken;
        void fetch(t.url, { headers: { Range: 'bytes=0-1' } })
          .then((r) => (void r.body?.cancel(), r.ok), () => false)
          .then((served) => {
            if (token !== this.loadToken || t !== this.current) return;
            if (!served) return this.fail('The Navidrome server did not send this song');
            t.url += '?mp3';
            m.src = t.url;
            if (this.wantPlay) void m.play().catch(() => {});
            this.emit('playlist');
          });
        return;
      }
      // Not something Chromium can play: try again through ffmpeg.
      if (!this.streaming && this.index >= 0 && m.getAttribute('src')) {
        void this.fallbackToStream(this.loadToken);
        return;
      }
      this.fail(m.error?.message || 'Cannot play this file');
    });
    m.volume = Number(localStorageGet('volume') ?? 0.8);
    m.style.objectFit = this._fit;
  }

  private fail(message: string): void {
    this.lastError = message;
    this.wantPlay = false;
    this.emit('error');
    this.setState('stopped');
  }

  /**
   * Files written by MediaRecorder (and some streaming tools) carry no duration, so the
   * element reports Infinity. Seeking far past the end makes Chromium scan the file and
   * learn the real duration; then we go back to the start.
   */
  private fixDuration(): void {
    this.fixingDuration = true;
    this.media.currentTime = 1e101;
    // If the browser can't work it out, don't stay stuck at the end.
    setTimeout(() => this.endDurationFix(), 3000);
  }
  private endDurationFix(): void {
    if (!this.fixingDuration) return;
    this.fixingDuration = false;
    this.media.currentTime = 0;
    if (this.wantPlay) void this.media.play().catch(() => {});
    this.emit('time');
  }

  private updateVideoSize(): void {
    const picture = !this.remoteOn || this.remoteVideo;
    const w = picture ? this.media.videoWidth : 0;
    const h = picture ? this.media.videoHeight : 0;
    if (this.switching && !w) return; // the old source is gone, the new one isn't in yet
    if (w === this.videoWidth && h === this.videoHeight) return;
    this.videoWidth = w;
    this.videoHeight = h;
    if (!w) this.requestFullscreen(false);
    this.emit('video');
  }

  on(event: PlayerEvent, cb: () => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  }

  /** Subscribe to every event; handy for re-evaluating skin bindings. */
  onAny(cb: () => void): () => void {
    const offs = ALL_EVENTS.map((e) => this.on(e, cb));
    return () => offs.forEach((off) => off());
  }

  private emit(event: PlayerEvent): void {
    if (event === 'time') this.maybePreload();
    this.listeners.get(event)?.forEach((cb) => {
      try {
        cb();
      } catch (err) {
        console.error(`player '${event}' listener failed`, err);
      }
    });
  }

  private setState(s: PlayState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit('state');
  }

  get current(): Track | undefined {
    return this.playlist[this.index];
  }
  get position(): number {
    if (this.remoteOn) {
      const moving = this.state === 'playing' ? ((performance.now() - this.remoteAt) / 1000) * this._rate : 0;
      const d = this.duration;
      return Math.max(0, d ? Math.min(d, this.remotePos + moving) : this.remotePos + moving);
    }
    if (this.pendingSeek !== null) return this.pendingSeek;
    if (this.fixingDuration) return 0;
    return (this.streaming ? this.offset : 0) + (this.media.currentTime || 0);
  }
  get duration(): number {
    if (this.remoteOn) return this.remoteDur || this.current?.duration || 0;
    if (this.streaming) return this.details?.info?.duration || this.current?.duration || 0;
    const d = this.media.duration;
    return Number.isFinite(d) ? d : this.current?.duration ?? 0;
  }
  get volume(): number {
    return this.media.volume;
  }
  get muted(): boolean {
    return this.media.muted;
  }
  get hasVideo(): boolean {
    return this.videoWidth > 0;
  }

  add(tracks: Track[], playNow = true): void {
    if (!tracks.length) return;
    const first = this.playlist.length;
    this.playlist.push(...tracks);
    this.emit('playlist');
    if (playNow || this.index < 0) this.load(first, playNow);
  }

  /** Inserts entries at `at` (e.g. right after the current one, for "play next"). */
  insert(at: number, tracks: Track[]): void {
    if (!tracks.length) return;
    if (!this.playlist.length) return this.add(tracks, false);
    const i = Math.max(0, Math.min(this.playlist.length, Math.floor(at)));
    this.playlist.splice(i, 0, ...tracks);
    if (this.index >= i) this.index += tracks.length;
    this.emit('playlist');
  }

  /** Removes playlist entries. If the playing one goes, the entry that takes its place is loaded. */
  removeTracks(indices: number[]): void {
    const drop = new Set(indices.filter((i) => Number.isInteger(i) && i >= 0 && i < this.playlist.length));
    if (!drop.size) return;
    if (drop.size === this.playlist.length) return this.clear();
    const cur = this.index;
    const keep = this.playlist.map((_, i) => i).filter((i) => !drop.has(i));
    this.playlist = keep.map((i) => this.playlist[i]);
    if (cur >= 0 && drop.has(cur)) {
      const after = keep.findIndex((i) => i > cur);
      const playing = this.state === 'playing' || this.state === 'buffering';
      this.emit('playlist');
      this.load(after >= 0 ? after : this.playlist.length - 1, playing);
      if (!playing) this.setState('stopped');
      return;
    }
    this.index = keep.indexOf(cur);
    this.emit('playlist');
  }

  /** Reorders the playlist: `order[k]` is the old index of the entry that goes to position k. */
  reorder(order: number[]): void {
    const n = this.playlist.length;
    if (order.length !== n || new Set(order).size !== n || order.some((i) => !Number.isInteger(i) || i < 0 || i >= n)) return;
    const old = this.playlist;
    this.playlist = order.map((i) => old[i]);
    this.index = this.index >= 0 ? order.indexOf(this.index) : -1;
    this.emit('playlist');
  }

  clear(): void {
    this.stop();
    this.leaveRemote();
    this.playlist = [];
    this.index = -1;
    this.loadToken++;
    this.resetSource();
    this.media.removeAttribute('src');
    this.media.load();
    this.updateVideoSize();
    this.emit('tracks');
    this.emit('playlist');
    this.emit('track');
  }

  load(index: number, autoplay = true): void {
    if (index < 0 || index >= this.playlist.length) return;
    if (!this.handingOff) this.endHandoff();
    this.index = index;
    this.lastError = '';
    const token = ++this.loadToken;
    const url = this.playlist[index].url;
    this.resetSource();
    this.wantPlay = autoplay;
    if (this.remote?.handles(url)) return this.loadRemote(autoplay);
    this.leaveRemote();
    this.media.src = url;
    this.media.playbackRate = this._rate;
    this.updateVideoSize();
    this.emit('track');
    this.emit('tracks');
    this.detailsP = this.backend ? this.backend.details(url).catch(() => null) : Promise.resolve(null);
    void this.detailsP.then((d) => {
      if (token === this.loadToken) this.applyDetails(d);
    });
    if (autoplay) void this.play();
    else this.setState('stopped');
    // Cover art the server serves (Navidrome: media://nd-art/…), read once into a data: URL.
    const t = this.playlist[index];
    if (t.art?.startsWith('media://') && !t.cover) {
      void artDataUrl(t.art).then((data) => {
        if (!data || this.current !== t) return;
        t.cover = data;
        this.emit('track');
        if (this.media.readyState >= 1) this.emit('opened');
      });
    }
  }

  /** Plugs in the engine for tracks the <video> element can't play (YouTube Music). */
  attachRemote(engine: RemoteEngine): void {
    this.remote = engine;
    engine.onStatus((s) => this.onRemoteStatus(s));
    engine.onVideo?.((stream) => {
      this.remoteStream = stream;
      this.showRemoteVideo();
    });
  }

  /** Puts the remote picture in the <video> element while the remote track has one. */
  private showRemoteVideo(): void {
    const want = this.remoteOn && this.remoteVideo ? this.remoteStream : null;
    if (this.media.srcObject !== want && (want || this.remoteOn)) {
      this.media.srcObject = want;
      if (want) void this.media.play().catch(() => {});
    }
    this.updateVideoSize();
  }

  /** Whether the current track plays through the remote engine. */
  get isRemote(): boolean {
    return this.remoteOn;
  }

  private loadRemote(autoplay: boolean): void {
    const r = this.remote!;
    const t = this.current!;
    if (!this.remoteOn && this.media.getAttribute('src')) {
      this.media.pause();
      this.media.removeAttribute('src');
      this.media.load();
    }
    this.remoteOn = true;
    this.remoteVideo = false;
    this.showRemoteVideo();
    this.remoteCued = !autoplay;
    this.remotePos = 0;
    this.remoteAt = performance.now();
    this.remoteDur = t.duration || 0;
    this.remoteOpened = false;
    this.detailsP = Promise.resolve(null);
    r.setVolume(this.media.volume, this.media.muted);
    r.setRate(this._rate);
    this.applyEq();
    // Cued tracks are loaded by play(): YouTube can't start a merely cued video by itself.
    if (autoplay) r.load(t.url, true);
    this.updateVideoSize();
    this.emit('track');
    this.emit('tracks');
    this.emit('time');
    this.setState(autoplay ? 'buffering' : 'stopped');
    if (t.art && !t.cover) {
      void r.cover(t.art).then((data) => {
        if (!data || this.current !== t) return;
        t.cover = data;
        // Skins pick up cover art on a track change; keep WMP's open state where it was.
        this.emit('track');
        if (this.remoteOpened) this.emit('opened');
      });
    }
  }

  /** A local track takes over: the remote engine stops and lets go. */
  private leaveRemote(): void {
    if (!this.remoteOn) return;
    this.remoteOn = false;
    this.remoteCued = false;
    this.remoteVideo = false;
    // A set srcObject would win over the local file's src.
    this.media.srcObject = null;
    this.remote?.stop();
  }

  private onRemoteStatus(s: RemoteStatus): void {
    const t = this.current;
    if (!this.remoteOn || this.remoteCued || !t || s.url !== t.url) return;
    if (s.video !== undefined && s.video !== this.remoteVideo) {
      this.remoteVideo = s.video;
      this.showRemoteVideo();
    }
    if (s.ad) {
      // Ads play as they would on the site; the track waits.
      if (this.wantPlay) this.setState('buffering');
      return;
    }
    if (s.state === 'error') {
      const msg =
        s.error === 'consent' ? "Accept YouTube's cookie notice in the window that opened, then press play" : s.error || 'YouTube Music could not play this track';
      this.remoteCued = true;
      return this.fail(msg);
    }
    this.remotePos = s.position;
    this.remoteAt = performance.now();
    if (s.duration > 0 && Math.abs(s.duration - this.remoteDur) > 0.5) {
      this.remoteDur = s.duration;
      t.duration = s.duration;
    }
    if (!this.remoteOpened && s.duration > 0) {
      this.remoteOpened = true;
      this.emit('opened');
    }
    switch (s.state) {
      case 'playing':
        this.setState('playing');
        break;
      case 'paused':
        if (this.state !== 'stopped' && this.state !== 'ended') this.setState('paused');
        break;
      case 'buffering':
      case 'loading':
        if (this.wantPlay) this.setState('buffering');
        break;
      case 'ended':
        if (this.state !== 'ended' && this.state !== 'stopped') this.onEnded();
        break;
    }
    this.emit('time');
  }

  private resetSource(): void {
    this.streaming = false;
    this.offset = 0;
    this.switching = false;
    this.fixingDuration = false;
    this.pendingSeek = null;
    clearTimeout(this.seekTimer);
    this.details = null;
    this.audioTracks = [];
    this.audioTrack = 0;
    this.subs = [];
    this.subtitleTrack = -1;
    this.showCues();
  }

  /** Stream list, sidecar subtitles, and whether ffmpeg has to play the file. */
  private applyDetails(d: TrackDetails | null): void {
    this.details = d;
    const info = d?.info;
    const t = this.current;
    if (info && t && !t.duration && info.duration) t.duration = info.duration;
    const audio = info?.streams.filter((s) => s.kind === 'audio') ?? [];
    this.audioTracks = audio.map((s, i) => ({
      label: `${s.title || `Track ${i + 1}`} · ${s.codec.toUpperCase().replace(/^PCM_.*/, 'PCM')}${s.channels ? ` ${channelName(s.channels)}` : ''}`,
      lang: s.lang,
    }));
    this.audioTrack = Math.max(0, audio.findIndex((s) => s.isDefault));
    const url = t?.url ?? '';
    const be = this.backend;
    this.subs = [
      ...(d?.sidecars ?? []).map((s) => ({
        label: s.label,
        lang: s.lang,
        load: async () => {
          const f = await be?.sidecarSubtitle(url, s.id);
          return f ? parseSubtitles(f.text, f.format) : null;
        },
      })),
      ...(info?.streams.filter((s) => s.kind === 'subtitle' && s.supported) ?? []).map((s) => ({
        label: `${s.title || `Subtitle ${s.index + 1}`} · embedded`,
        lang: s.lang,
        isDefault: s.isDefault,
        load: async () => {
          const vtt = await be?.embeddedSubtitle(url, s.index);
          return vtt ? parseSubtitles(vtt, 'vtt') : null;
        },
      })),
    ];
    this.emit('tracks');
    this.emit('time');

    if (info && d.ffmpeg && !this.streaming && (info.needsTranscode || !this.canPlayAudioNatively(this.audioTrack))) {
      void this.switchSource(true, this.position);
    }
    // Like most players: show subtitles that sit next to the file, or the file's default ones.
    const auto = d?.sidecars.length ? 0 : this.subs.findIndex((s) => s.isDefault);
    if (auto >= 0 && this.subs[auto]) void this.setSubtitleTrack(auto);
  }

  private canPlayAudioNatively(i: number): boolean {
    const s = this.details?.info?.streams.filter((x) => x.kind === 'audio')[i];
    return !s || NATIVE_AUDIO.test(s.codec);
  }

  /** Switches between playing the file directly and through ffmpeg, keeping position and play state. */
  private switchToken = 0;
  private async switchSource(stream: boolean, at: number): Promise<void> {
    const t = this.current;
    if (!t || (stream && !this.backend)) return;
    const token = ++this.switchToken;
    this.switching = true;
    clearTimeout(this.seekTimer);
    // Set now, so a seek made while we wait below goes to the stream too.
    this.streaming = stream;
    let exact = false;
    if (stream) {
      // Copied video starts on a keyframe. Keep showing the target position while ffmpeg finds
      // it; if it's far back (sparse keyframes), re-encode instead so the seek lands where asked.
      const target = at;
      this.pendingSeek = target;
      const k = await this.backend!.streamStart(t.url, at).catch(() => at);
      if (token !== this.switchToken || t !== this.current) return;
      // Seeked again meanwhile: that seek's own (debounced) switch takes over.
      if (this.pendingSeek !== target) return;
      if (at - k > 4) exact = true;
      else at = k;
    }
    this.offset = stream ? at : 0;
    this.pendingSeek = null;
    this.media.src = stream ? this.backend!.streamUrl(t.url, at, this.audioTrack, exact) : t.url;
    if (!stream && at > 0) this.media.addEventListener('loadedmetadata', () => (this.media.currentTime = at), { once: true });
    if (this.wantPlay) void this.media.play().catch(() => {});
    this.showCues();
    this.emit('time');
  }

  private async fallbackToStream(token: number): Promise<void> {
    const d = await this.detailsP;
    if (token !== this.loadToken) return;
    if (d?.ffmpeg && d.info) return void this.switchSource(true, 0);
    this.fail(d && !d.ffmpeg ? 'This format needs ffmpeg, which was not found' : 'Cannot play this file');
  }

  // ───── Track selection ─────

  setAudioTrack(i: number): void {
    if (i === this.audioTrack || i < 0 || i >= this.audioTracks.length) return;
    this.audioTrack = i;
    // HTMLMediaElement.audioTracks (enabled in main.ts; not in TypeScript's DOM types).
    const native = (this.media as unknown as { audioTracks?: ArrayLike<{ enabled: boolean }> }).audioTracks;
    if (!this.streaming && native && native.length === this.audioTracks.length && this.canPlayAudioNatively(i)) {
      for (let k = 0; k < native.length; k++) native[k].enabled = k === i;
    } else if (this.details?.ffmpeg) {
      void this.switchSource(true, this.position);
    }
    this.emit('tracks');
  }

  /** -1 turns subtitles off. */
  async setSubtitleTrack(i: number): Promise<void> {
    if (i >= this.subs.length || i < -1) return;
    this.subtitleTrack = i;
    const e = this.subs[i];
    this.emit('tracks');
    if (e && !e.cues) {
      const token = this.loadToken;
      const cues = await e.load().catch(() => null);
      if (token !== this.loadToken) return;
      e.cues = cues ?? [];
      if (!cues) {
        this.lastError = `Could not read subtitles "${e.label}"`;
        this.emit('error');
      }
    }
    if (this.subtitleTrack === i) this.showCues();
  }

  /** Adds a subtitle file (picked or dropped) to the current track and shows it. */
  addSubtitleFile(file: SubtitleFile): void {
    if (!this.current) return;
    const cues = parseSubtitles(file.text, file.format);
    this.subs.push({ label: file.label, lang: file.lang, cues, load: async () => cues });
    void this.setSubtitleTrack(this.subs.length - 1);
  }

  /** Text of the subtitle on screen now ('' if none), for skins that draw video themselves. */
  get subtitleText(): string {
    const active = this.subsTrack.activeCues;
    if (!active || !active.length) return '';
    return Array.from(active, (c) => plainCueText((c as VTTCue).text)).join('\n');
  }

  /** Loads the selected subtitle's cues into the element's text track, shifted for streams. */
  private showCues(): void {
    const track = this.subsTrack;
    if (!track) return;
    track.mode = 'hidden'; // a disabled track hides its cue list, so it couldn't be cleared
    const old = track.cues;
    if (old) for (let i = old.length - 1; i >= 0; i--) track.removeCue(old[i]);
    const cues = this.subs[this.subtitleTrack]?.cues;
    if (!cues?.length) {
      track.mode = 'disabled';
      return;
    }
    track.mode = 'showing';
    const off = this.streaming ? this.offset : 0;
    for (const c of cues) {
      if (c.end <= off) continue;
      const cue = new VTTCue(Math.max(0, c.start - off), c.end - off, c.text);
      // Top, or well above the bottom edge, clear of the fullscreen controls.
      cue.snapToLines = false;
      cue.line = c.top ? 5 : 86;
      cue.lineAlign = c.top ? 'start' : 'end';
      track.addCue(cue);
    }
  }

  async play(): Promise<void> {
    if (this.index < 0) {
      if (!this.playlist.length) return;
      this.load(0, false);
    }
    if (this.remoteOn) {
      this.wantPlay = true;
      if (this.remoteCued) {
        this.remoteCued = false;
        this.lastError = '';
        this.remote!.load(this.current!.url, true);
      } else {
        if (this.state === 'ended') this.seek(0);
        this.remote!.play();
      }
      if (this.state !== 'playing') this.setState('buffering');
      return;
    }
    this.ensureAnalyser();
    this.wantPlay = true;
    if (this.state === 'ended') this.seek(0);
    try {
      await this.media.play();
    } catch (err) {
      if ((err as DOMException).name !== 'AbortError') console.warn('play failed', err);
    }
  }

  pause(): void {
    this.wantPlay = false;
    this.endHandoff();
    if (this.remoteOn) {
      this.remotePos = this.position;
      this.remoteAt = performance.now();
      this.remote!.pause();
      if (this.state === 'buffering') this.setState('paused');
      return;
    }
    this.media.pause();
  }

  toggle(): void {
    if (this.state === 'playing' || this.state === 'buffering') this.pause();
    else void this.play();
  }

  stop(): void {
    this.setState('stopped');
    this.wantPlay = false;
    this.endHandoff();
    if (this.remoteOn) {
      if (!this.remoteCued) {
        this.remote!.pause();
        this.remote!.seek(0);
      }
      this.remotePos = 0;
      this.emit('time');
      return;
    }
    this.media.pause();
    if (this.streaming && (this.offset > 0 || this.pendingSeek !== null)) void this.switchSource(true, 0);
    else if (this.media.src) this.media.currentTime = 0;
    this.emit('time');
  }

  next(): void {
    if (!this.playlist.length) return;
    const wasPlaying = this.state === 'playing' || this.state === 'buffering';
    if (this.shuffle && this.playlist.length > 1) {
      const i = this.shufflePick();
      this.shuffleFor = -1;
      this.load(i, wasPlaying);
    } else {
      this.load((this.index + 1) % this.playlist.length, wasPlaying);
    }
  }

  /** The random entry that comes after the current one (picked once, so it can be preloaded). */
  private shufflePick(): number {
    const n = this.playlist.length;
    if (this.shuffleFor !== this.index || this.shuffleNext < 0 || this.shuffleNext >= n || this.shuffleNext === this.index) {
      let i = this.index;
      while (i === this.index) i = Math.floor(Math.random() * n);
      this.shuffleNext = i;
      this.shuffleFor = this.index;
    }
    return this.shuffleNext;
  }

  /** The entry that plays when the current one ends; -1 when nothing does (or it's the same track again). */
  get upcomingIndex(): number {
    const n = this.playlist.length;
    if (this.index < 0 || this.repeatOne || n < 2) return -1;
    if (this.shuffle) return this.shufflePick();
    if (this.index + 1 < n) return this.index + 1;
    return this.repeat ? 0 : -1;
  }

  /**
   * Gapless: once the current track has played a while, the next one is made ready: by the
   * remote engine (YouTube Music), or for local files and Navidrome songs in the standby element.
   */
  private maybePreload(): void {
    if (this.state !== 'playing') return;
    const pos = this.position;
    const d = this.duration;
    if (pos < Math.min(10, d ? d / 2 : 10)) return;
    const idx = this.upcomingIndex;
    const next = this.playlist[idx];
    if (!next) return;
    if (!this.remoteOn && !this.streaming && GAPLESS_URL.test(next.url) && !(this.remote?.handles(next.url) ?? false)) {
      this.preloadStandby(idx);
      return;
    }
    if (!this.remote?.preload || !this.remote.handles(next.url)) return;
    const key = `${this.index}|${next.url}`;
    if (key === this.preloaded) return;
    this.preloaded = key;
    this.remote.preload(next.url);
  }

  // ───── gapless local playback ─────
  // The next track (an audio file) loads in a hidden standby element wired into the same audio
  // graph. When the current one ends the standby starts at once; meanwhile the main element loads
  // the track silently and catches up with it, then a short crossfade hands the sound back. The
  // main element stays the one everything else watches (position, video, events).

  private standby?: HTMLAudioElement;
  private standbySrc?: MediaElementAudioSourceNode;
  private standbyGain?: GainNode;
  private mainGain?: GainNode;
  private standbyUrl = '';
  private standbyFor = -1;
  /** The standby is playing the current track while the main element catches up. */
  private handingOff = false;
  private handoffTimer = 0;
  /** How far ahead of the standby the main element was when the last handoff swapped (s; tests). */
  handoffSkew = 0;
  /** Starts the standby just before the current track runs out (see armGapless). */
  private armTimer = 0;

  /**
   * The 'ended' event comes only after the element's sound has run out, too late for a seamless
   * join: in the track's last half second, a timer starts the standby a few ms before the end.
   */
  private armGapless(): void {
    const m = this.media;
    if (this.armTimer || this.handingOff || !this.standby || m.paused || this.repeatOne) return;
    const left = (m.duration - m.currentTime) / (m.playbackRate || 1);
    if (!(left > 0 && left < 0.6) || this.upcomingIndex !== this.standbyFor) return;
    const token = this.loadToken;
    this.armTimer = window.setTimeout(() => {
      this.armTimer = 0;
      if (token === this.loadToken && !m.paused && !this.handingOff) this.gaplessNext(true);
    }, Math.max(0, left * 1000 - 15));
  }

  private preloadStandby(idx: number): void {
    const t = this.playlist[idx];
    if (!this.audioCtx || !this.mainGain || !t || this.handingOff) return;
    if (this.standbyUrl === t.url && this.standbyFor === idx) return;
    if (!this.standby) {
      const a = (this.standby = new Audio());
      a.crossOrigin = 'anonymous';
      a.preload = 'auto';
      try {
        this.standbySrc = this.audioCtx.createMediaElementSource(a);
        this.standbyGain = this.audioCtx.createGain();
        this.standbyGain.gain.value = 0;
        this.standbySrc.connect(this.standbyGain);
        this.standbyGain.connect(this.preampNode!);
      } catch {
        this.standby = undefined;
        return;
      }
      // Something it can't play: no gapless for that track (the normal switch takes over).
      a.addEventListener('error', () => (this.standbyUrl = ''));
    }
    this.standbyUrl = t.url;
    this.standbyFor = idx;
    this.standby.src = t.url;
    this.standby.load();
  }

  /** The current track ended: starts the next one from the standby. False if it isn't ready. */
  /**
   * Starts the next track in the standby. `early`: a few ms before the current one ends, which
   * plays out under it (a few ms of overlap, no gap); the main element follows at its 'ended'.
   */
  private gaplessNext(early: boolean): boolean {
    const a = this.standby;
    const idx = this.upcomingIndex;
    if (!a || this.handingOff || this.repeatOne || idx < 0 || idx !== this.standbyFor || this.playlist[idx]?.url !== this.standbyUrl) return false;
    // Ready to play through, and only sound (a video has to be seen in the main element).
    if (a.readyState < HTMLMediaElement.HAVE_FUTURE_DATA || a.error || (a as unknown as HTMLVideoElement).videoWidth) return false;
    a.volume = this.media.volume;
    a.muted = this.media.muted;
    a.playbackRate = this._rate;
    a.currentTime = 0;
    this.standbyGain!.gain.cancelScheduledValues(0);
    this.standbyGain!.gain.value = 1;
    void a.play().catch(() => this.endHandoff());
    this.handingOff = true;
    this.standbyUrl = '';
    this.pendingIdx = idx;
    if (early) {
      this.overlapping = true;
      // In case 'ended' never comes (it should within a few ms).
      this.handoffTimer = window.setTimeout(() => this.overlapping && this.followStandby(), 1000);
    } else this.followStandby();
    return true;
  }

  /** The standby started early and the current track is still playing out under it. */
  private overlapping = false;
  private pendingIdx = -1;
  /** The main element loads the new track silently and catches up with the standby. */
  private followStandby(): void {
    const a = this.standby!;
    this.overlapping = false;
    clearTimeout(this.handoffTimer);
    if (!this.handingOff) return;
    this.mainGain!.gain.cancelScheduledValues(0);
    this.mainGain!.gain.value = 0;
    this.shuffleFor = -1;
    this.load(this.pendingIdx, true);
    // The main element catches up: seek it to where the standby is, check how far apart they
    // play (a seek takes a moment), correct, and crossfade once they're within 12 ms.
    const m = this.media;
    const token = this.loadToken;
    const live = () => this.handingOff && token === this.loadToken;
    let lead = 0;
    let tries = 0;
    const swap = () => {
      if (!live()) return;
      clearTimeout(this.handoffTimer);
      const t = this.audioCtx!.currentTime;
      this.mainGain!.gain.setTargetAtTime(1, t, 0.008);
      this.standbyGain!.gain.setTargetAtTime(0, t, 0.008);
      this.handoffTimer = window.setTimeout(() => this.endHandoff(), 100);
    };
    const measure = () => {
      if (!live()) return;
      // Both clocks move in steps: let them run a little before comparing.
      window.setTimeout(() => {
        if (!live()) return;
        const skew = m.currentTime - a.currentTime;
        this.handoffSkew = skew;
        if (Math.abs(skew) < 0.012 || ++tries >= 4) return swap();
        lead -= skew;
        seekTo();
      }, 60);
    };
    const seekTo = () => {
      if (!live()) return;
      m.addEventListener('seeked', () => {
        if (!live()) return;
        if (!m.paused && m.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) measure();
        else m.addEventListener('playing', measure, { once: true });
      }, { once: true });
      m.currentTime = Math.max(0, a.currentTime + lead);
    };
    if (m.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) seekTo();
    else m.addEventListener('canplay', seekTo, { once: true });
    // Never stay on the standby: if the main element doesn't catch up in time, hand over anyway.
    this.handoffTimer = window.setTimeout(() => this.endHandoff(), 4000);
  }

  /** Back to the main element alone (the handoff finished, or something interrupted it). */
  private endHandoff(): void {
    clearTimeout(this.handoffTimer);
    clearTimeout(this.armTimer);
    this.armTimer = 0;
    if (!this.handingOff) return;
    this.handingOff = false;
    this.overlapping = false;
    const t = this.audioCtx?.currentTime ?? 0;
    this.mainGain?.gain.setTargetAtTime(1, t, 0.01);
    this.standbyGain?.gain.setTargetAtTime(0, t, 0.01);
    this.standby?.pause();
  }

  previous(): void {
    if (!this.playlist.length) return;
    // Like most players: restart the track unless we're near its start.
    if (this.position > 3) {
      this.seek(0);
      return;
    }
    const wasPlaying = this.state === 'playing' || this.state === 'buffering';
    this.load((this.index - 1 + this.playlist.length) % this.playlist.length, wasPlaying);
  }

  seek(seconds: number): void {
    if (!this.media.src && !this.remoteOn) return;
    this.endHandoff();
    const d = this.duration;
    const to = Math.max(0, d ? Math.min(seconds, d - 0.05) : seconds);
    if (this.remoteOn) {
      if (!Number.isFinite(to) || this.remoteCued) return;
      this.remote!.seek(to);
      this.remotePos = to;
      this.remoteAt = performance.now();
      this.emit('time');
      return;
    }
    if (this.streaming) {
      // Where the stream can seek already: just seek it. Otherwise restart ffmpeg there,
      // debounced, so dragging a seek bar doesn't spawn a process per pixel.
      const rel = to - this.offset;
      const b = this.media.seekable;
      for (let i = 0; i < b.length; i++) {
        if (rel >= b.start(i) && rel <= b.end(i) - 0.3) {
          this.pendingSeek = null;
          clearTimeout(this.seekTimer);
          this.media.currentTime = rel;
          this.emit('time');
          return;
        }
      }
      this.pendingSeek = to;
      clearTimeout(this.seekTimer);
      this.seekTimer = window.setTimeout(() => {
        if (this.pendingSeek !== null) void this.switchSource(true, this.pendingSeek);
      }, 200);
      this.emit('time');
      return;
    }
    this.media.currentTime = to;
    this.emit('time');
  }

  skipBy(seconds: number): void {
    this.seek(this.position + seconds);
  }

  setVolume(v: number): void {
    this.media.volume = Math.min(1, Math.max(0, v));
    if (this.media.muted && v > 0) this.media.muted = false;
    localStorageSet('volume', String(this.media.volume));
  }

  setMuted(m: boolean): void {
    this.media.muted = m;
  }

  /** Stereo balance, −1 (left) … 1 (right). */
  get balance(): number {
    return this._balance;
  }
  setBalance(b: number): void {
    if (!Number.isFinite(b)) return;
    this._balance = Math.abs(b) < 0.02 ? 0 : Math.max(-1, Math.min(1, b));
    localStorageSet('balance', String(this._balance));
    this.applyEq();
    this.emit('volume');
  }

  /** Fills `out` with frequency bins (0-255). Returns false when no analyser exists yet. */
  frequencies(out: Uint8Array<ArrayBuffer>): boolean {
    if (this.remoteOn) {
      this.remote!.frequencies(out);
      return true;
    }
    if (!this.analyser) return false;
    this.analyser.getByteFrequencyData(out);
    return true;
  }

  waveform(out: Uint8Array<ArrayBuffer>): boolean {
    if (this.remoteOn) {
      this.remote!.waveform(out);
      return true;
    }
    if (!this.analyser) return false;
    this.analyser.getByteTimeDomainData(out);
    return true;
  }

  get analyserBins(): number {
    return this.analyser?.frequencyBinCount ?? 1024;
  }

  /** Frequency-bin index for band `i` of `bands`, spaced logarithmically from 40 Hz to 12 kHz. */
  bandBin(i: number, bands: number): number {
    const nyquist = ((this.remoteOn ? this.remote!.sampleRate : this.audioCtx?.sampleRate) ?? 48000) / 2;
    const freq = 40 * Math.pow(12000 / 40, i / Math.max(1, bands - 1));
    return Math.min(this.analyserBins - 1, Math.round((freq / nyquist) * this.analyserBins));
  }

  // ───── 10-band graphic equalizer (the WMP bands) ─────

  static readonly EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  private eqGains = loadEqGains();
  private eqOn = localStorageGet('eqOn') !== '0';
  private eqPreamp = Number(localStorageGet('preamp')) || 0;
  private _balance = Number(localStorageGet('balance')) || 0;
  private filters: BiquadFilterNode[] = [];
  private preampNode: GainNode | null = null;
  private panner: StereoPannerNode | null = null;

  /** Gain of band 0–9 in dB (WMP range −14…+14). */
  getEqGain(band: number): number {
    return this.eqGains[band] ?? 0;
  }
  setEqGain(band: number, db: number): void {
    if (band < 0 || band >= this.eqGains.length || !Number.isFinite(db)) return;
    this.eqGains[band] = Math.max(-14, Math.min(14, db));
    localStorageSet('eqGains', JSON.stringify(this.eqGains));
    this.applyEq();
    // Like the preamp: skins see the change (and save the right values in their presets).
    this.emit('volume');
  }
  get eqEnabled(): boolean {
    return this.eqOn;
  }
  set eqEnabled(on: boolean) {
    this.eqOn = on;
    localStorageSet('eqOn', on ? '1' : '0');
    this.applyEq();
    this.emit('volume');
  }
  /** Gain applied before the bands, in dB (−14…+14); bypassed with the equalizer. */
  get eqPreampDb(): number {
    return this.eqPreamp;
  }
  setEqPreamp(db: number): void {
    if (!Number.isFinite(db)) return;
    this.eqPreamp = Math.max(-14, Math.min(14, db));
    localStorageSet('preamp', String(this.eqPreamp));
    this.applyEq();
    this.emit('volume');
  }
  private applyEq(): void {
    if (this.remoteOn) this.remote!.setEq(this.eqOn, this.eqGains, this.eqPreamp, this._balance);
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(this.eqOn ? this.eqGains[i] : 0, f.context.currentTime, 0.02));
    const t = this.audioCtx?.currentTime ?? 0;
    this.preampNode?.gain.setTargetAtTime(this.eqOn ? Math.pow(10, this.eqPreamp / 20) : 1, t, 0.02);
    this.panner?.pan.setTargetAtTime(this._balance, t, 0.02);
  }

  private ensureAnalyser(): void {
    if (this.audioCtx) {
      if (this.audioCtx.state === 'suspended') void this.audioCtx.resume();
      return;
    }
    try {
      const ctx = (this.audioCtx = new AudioContext());
      const src = ctx.createMediaElementSource(this.media);
      this.filters = PlayerCore.EQ_BANDS.map((freq, i, all) => {
        const f = ctx.createBiquadFilter();
        f.type = i === 0 ? 'lowshelf' : i === all.length - 1 ? 'highshelf' : 'peaking';
        f.frequency.value = freq;
        f.Q.value = 1.4;
        return f;
      });
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.75;
      this.preampNode = ctx.createGain();
      this.panner = ctx.createStereoPanner();
      // The main element's own gain: gapless handoffs fade it against the standby element's.
      this.mainGain = ctx.createGain();
      // source → (gain) → preamp → EQ bands → balance → analyser → speakers
      let node: AudioNode = src;
      for (const f of [this.mainGain, this.preampNode, ...this.filters, this.panner]) {
        node.connect(f);
        node = f;
      }
      node.connect(this.analyser);
      this.analyser.connect(ctx.destination);
      this.applyEq();
    } catch (err) {
      console.warn('audio graph unavailable', err);
    }
  }

  private onEnded(): void {
    if (this.repeatOne) return this.load(this.index, true);
    const last = this.index >= this.playlist.length - 1;
    if (this.repeat || this.shuffle || !last) {
      this.next();
      void this.play();
    } else {
      this.wantPlay = false;
      this.setState('ended');
    }
  }
}

/** Tracks the standby element can preload for gapless playback: local files, Navidrome songs. */
const GAPLESS_URL = /^media:\/\/(track|nd|nd-ep)\//;

function channelName(n: number): string {
  return n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : `${n}ch`;
}

/** The 10 band gains saved by the last run (all 0 if none, or if the saved value is unusable). */
function loadEqGains(): number[] {
  try {
    const v = JSON.parse(localStorageGet('eqGains') ?? 'null') as unknown;
    if (Array.isArray(v) && v.length === PlayerCore.EQ_BANDS.length && v.every((g) => typeof g === 'number' && Number.isFinite(g)))
      return v.map((g: number) => Math.max(-14, Math.min(14, g)));
  } catch {
    // fall through
  }
  return PlayerCore.EQ_BANDS.map(() => 0);
}

function localStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function localStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

async function artDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.type.startsWith('image/') || blob.size > 4_000_000) return null;
    return await new Promise((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
      r.onerror = () => resolve(null);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}
