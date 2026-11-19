// Skin-independent playback core. Skins (native or WMP) only talk to this.
import type { SubtitleFile, Track, TrackDetails } from '../../shared/api';
import { parseSubtitles, plainCueText, type Cue } from './subtitles';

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
  state: PlayState = 'stopped';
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
    m.addEventListener('playing', () => this.setState('playing'));
    m.addEventListener('pause', () => {
      if (this.switching || this.fixingDuration) return;
      if (this.state !== 'stopped' && this.state !== 'ended') this.setState('paused');
    });
    m.addEventListener('waiting', () => this.setState('buffering'));
    m.addEventListener('ended', () => {
      if (!this.fixingDuration) this.onEnded();
    });
    m.addEventListener('timeupdate', () => {
      if (!this.fixingDuration) this.emit('time');
    });
    m.addEventListener('durationchange', () => {
      if (this.fixingDuration && Number.isFinite(m.duration)) this.endDurationFix();
      const t = this.current;
      // A stream's own duration is only what's left after its start offset.
      if (t && !this.streaming && Number.isFinite(m.duration)) t.duration = m.duration;
      this.emit('time');
    });
    m.addEventListener('volumechange', () => this.emit('volume'));
    m.addEventListener('loadedmetadata', () => {
      this.updateVideoSize();
      if (m.duration === Infinity && !this.streaming) this.fixDuration();
      this.emit('opened');
    });
    m.addEventListener('loadeddata', () => (this.switching = false));
    m.addEventListener('resize', () => this.updateVideoSize());
    m.addEventListener('emptied', () => this.updateVideoSize());
    m.addEventListener('error', () => {
      this.switching = false;
      this.fixingDuration = false;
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
    const w = this.media.videoWidth;
    const h = this.media.videoHeight;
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
    if (this.pendingSeek !== null) return this.pendingSeek;
    if (this.fixingDuration) return 0;
    return (this.streaming ? this.offset : 0) + (this.media.currentTime || 0);
  }
  get duration(): number {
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
    this.index = index;
    this.lastError = '';
    const token = ++this.loadToken;
    const url = this.playlist[index].url;
    this.resetSource();
    this.wantPlay = autoplay;
    this.media.src = url;
    this.updateVideoSize();
    this.emit('track');
    this.emit('tracks');
    this.detailsP = this.backend ? this.backend.details(url).catch(() => null) : Promise.resolve(null);
    void this.detailsP.then((d) => {
      if (token === this.loadToken) this.applyDetails(d);
    });
    if (autoplay) void this.play();
    else this.setState('stopped');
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
    this.media.pause();
  }

  toggle(): void {
    if (this.state === 'playing' || this.state === 'buffering') this.pause();
    else void this.play();
  }

  stop(): void {
    this.setState('stopped');
    this.wantPlay = false;
    this.media.pause();
    if (this.streaming && (this.offset > 0 || this.pendingSeek !== null)) void this.switchSource(true, 0);
    else if (this.media.src) this.media.currentTime = 0;
    this.emit('time');
  }

  next(): void {
    if (!this.playlist.length) return;
    const wasPlaying = this.state === 'playing' || this.state === 'buffering';
    if (this.shuffle && this.playlist.length > 1) {
      let i = this.index;
      while (i === this.index) i = Math.floor(Math.random() * this.playlist.length);
      this.load(i, wasPlaying);
    } else {
      this.load((this.index + 1) % this.playlist.length, wasPlaying);
    }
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
    if (!this.media.src) return;
    const d = this.duration;
    const to = Math.max(0, d ? Math.min(seconds, d - 0.05) : seconds);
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
    if (!this.analyser) return false;
    this.analyser.getByteFrequencyData(out);
    return true;
  }

  waveform(out: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser) return false;
    this.analyser.getByteTimeDomainData(out);
    return true;
  }

  get analyserBins(): number {
    return this.analyser?.frequencyBinCount ?? 1024;
  }

  /** Frequency-bin index for band `i` of `bands`, spaced logarithmically from 40 Hz to 12 kHz. */
  bandBin(i: number, bands: number): number {
    const nyquist = (this.audioCtx?.sampleRate ?? 48000) / 2;
    const freq = 40 * Math.pow(12000 / 40, i / Math.max(1, bands - 1));
    return Math.min(this.analyserBins - 1, Math.round((freq / nyquist) * this.analyserBins));
  }

  // ───── 10-band graphic equalizer (the WMP bands) ─────

  static readonly EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  private eqGains = PlayerCore.EQ_BANDS.map(() => 0);
  private eqOn = true;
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
    this.applyEq();
  }
  get eqEnabled(): boolean {
    return this.eqOn;
  }
  set eqEnabled(on: boolean) {
    this.eqOn = on;
    this.applyEq();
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
      // source → preamp → EQ bands → balance → analyser → speakers
      let node: AudioNode = src;
      for (const f of [this.preampNode, ...this.filters, this.panner]) {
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

function channelName(n: number): string {
  return n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 8 ? '7.1' : `${n}ch`;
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
