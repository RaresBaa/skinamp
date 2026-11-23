// The player's side of YouTube Music playback: a RemoteEngine over window.api.ytm, which the
// main process relays to the hidden music.youtube.com page.
import type { YtPlayerApi } from '../../shared/api';
import { ytmUrl, ytmVideoId } from '../../shared/ytmusic';
import type { RemoteEngine, RemoteStatus } from './player';

export class YtRemote implements RemoteEngine {
  private freq = new Uint8Array(1024);
  private wave = new Uint8Array(2048).fill(128);
  private frameAt = 0;
  sampleRate = 48000;

  constructor(private readonly api: YtPlayerApi) {
    api.onFrame((f, w) => {
      this.freq.set(f.subarray(0, this.freq.length));
      this.wave.set(w.subarray(0, this.wave.length));
      this.frameAt = performance.now();
    });
  }

  handles(url: string): boolean {
    return ytmVideoId(url) !== null;
  }
  load(url: string, autoplay: boolean): void {
    const id = ytmVideoId(url);
    if (id) this.api.load(id, autoplay);
  }
  play(): void {
    this.api.command({ type: 'play' });
  }
  pause(): void {
    this.api.command({ type: 'pause' });
  }
  stop(): void {
    this.api.command({ type: 'stop' });
  }
  seek(seconds: number): void {
    this.api.command({ type: 'seek', seconds });
  }
  setVolume(volume: number, muted: boolean): void {
    this.api.command({ type: 'volume', volume, muted });
  }
  setRate(rate: number): void {
    this.api.command({ type: 'rate', rate });
  }
  setEq(enabled: boolean, gains: number[], preamp: number, balance: number): void {
    this.api.command({ type: 'eq', enabled, gains: [...gains], preamp, balance });
  }
  cover(url: string): Promise<string | null> {
    return this.api.cover(url).catch(() => null);
  }

  /** Frames stop coming when nothing plays: show silence rather than the last frame. */
  private fresh(): boolean {
    return performance.now() - this.frameAt < 250;
  }
  frequencies(out: Uint8Array): void {
    if (!this.fresh()) return void out.fill(0);
    out.set(this.freq.subarray(0, Math.min(out.length, this.freq.length)));
  }
  waveform(out: Uint8Array): void {
    if (!this.fresh()) return void out.fill(128);
    out.set(this.wave.subarray(0, Math.min(out.length, this.wave.length)));
  }

  onStatus(cb: (s: RemoteStatus) => void): void {
    this.api.onStatus((s) => {
      if (s.sampleRate) this.sampleRate = s.sampleRate;
      if (!s.videoId) return;
      cb({ url: ytmUrl(s.videoId), state: s.state, position: s.position, duration: s.duration, ad: s.ad, error: s.error });
    });
  }
}
