// Skin-independent playback core. Skins (native or WMP) only talk to this.
import type { Track } from '../../shared/api';

export type PlayState = 'stopped' | 'paused' | 'playing' | 'buffering' | 'ended';

/** 'opened' fires once the current track's metadata (duration, video size) is known. */
export type PlayerEvent = 'state' | 'track' | 'opened' | 'time' | 'volume' | 'playlist' | 'mode' | 'error';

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

    const m = this.media;
    m.addEventListener('playing', () => this.setState('playing'));
    m.addEventListener('pause', () => {
      if (this.state !== 'stopped' && this.state !== 'ended') this.setState('paused');
    });
    m.addEventListener('waiting', () => this.setState('buffering'));
    m.addEventListener('ended', () => this.onEnded());
    m.addEventListener('timeupdate', () => this.emit('time'));
    m.addEventListener('durationchange', () => {
      const t = this.current;
      if (t && Number.isFinite(m.duration)) t.duration = m.duration;
      this.emit('time');
    });
    m.addEventListener('volumechange', () => this.emit('volume'));
    m.addEventListener('loadedmetadata', () => this.emit('opened'));
    m.addEventListener('error', () => {
      this.lastError = m.error?.message || 'Cannot play this file';
      this.emit('error');
      this.setState('stopped');
    });
    m.volume = Number(localStorageGet('volume') ?? 0.8);
  }

  on(event: PlayerEvent, cb: () => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  }

  /** Subscribe to every event; handy for re-evaluating skin bindings. */
  onAny(cb: () => void): () => void {
    const offs = (['state', 'track', 'opened', 'time', 'volume', 'playlist', 'mode', 'error'] as PlayerEvent[]).map((e) => this.on(e, cb));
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
    return this.media.currentTime || 0;
  }
  get duration(): number {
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
    return this.media.videoWidth > 0;
  }

  add(tracks: Track[], playNow = true): void {
    if (!tracks.length) return;
    const first = this.playlist.length;
    this.playlist.push(...tracks);
    this.emit('playlist');
    if (playNow || this.index < 0) this.load(first, playNow);
  }

  clear(): void {
    this.stop();
    this.playlist = [];
    this.index = -1;
    this.media.removeAttribute('src');
    this.media.load();
    this.emit('playlist');
    this.emit('track');
  }

  load(index: number, autoplay = true): void {
    if (index < 0 || index >= this.playlist.length) return;
    this.index = index;
    this.lastError = '';
    this.media.src = this.playlist[index].url;
    this.emit('track');
    if (autoplay) void this.play();
    else this.setState('stopped');
  }

  async play(): Promise<void> {
    if (this.index < 0) {
      if (!this.playlist.length) return;
      this.load(0, false);
    }
    this.ensureAnalyser();
    if (this.state === 'ended') this.media.currentTime = 0;
    try {
      await this.media.play();
    } catch (err) {
      if ((err as DOMException).name !== 'AbortError') console.warn('play failed', err);
    }
  }

  pause(): void {
    this.media.pause();
  }

  toggle(): void {
    if (this.state === 'playing' || this.state === 'buffering') this.pause();
    else void this.play();
  }

  stop(): void {
    this.setState('stopped');
    this.media.pause();
    if (this.media.src) this.media.currentTime = 0;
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
    this.media.currentTime = Math.max(0, d ? Math.min(seconds, d - 0.05) : seconds);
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
  private filters: BiquadFilterNode[] = [];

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
  private applyEq(): void {
    this.filters.forEach((f, i) => f.gain.setTargetAtTime(this.eqOn ? this.eqGains[i] : 0, f.context.currentTime, 0.02));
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
      // source → EQ bands → analyser → speakers
      let node: AudioNode = src;
      for (const f of this.filters) {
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
      this.setState('ended');
    }
  }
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
