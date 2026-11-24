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
  /** The hidden page's picture arrives over this (it offers, we answer). */
  private pc: RTCPeerConnection | null = null;
  private videoCb?: (stream: MediaStream | null) => void;
  private stream: MediaStream | null = null;

  constructor(private readonly api: YtPlayerApi) {
    api.onFrame((f, w) => {
      this.freq.set(f.subarray(0, this.freq.length));
      this.wave.set(w.subarray(0, this.wave.length));
      this.frameAt = performance.now();
    });
    api.onVideoSignal((m) => {
      if (m.type === 'offer') void this.answer(m);
    });
    // A page that's already there offered before we listened: ask again.
    api.videoSignal({ type: 'hello' });
  }

  private async answer(m: { sid: number; sdp: string }): Promise<void> {
    this.pc?.close();
    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;
    pc.addEventListener('track', (e) => {
      // Show frames as they come rather than smoothing them out: the audio doesn't wait either.
      const r = e.receiver as RTCRtpReceiver & { jitterBufferTarget?: number | null; playoutDelayHint?: number };
      try {
        r.jitterBufferTarget = 0;
      } catch {
        r.playoutDelayHint = 0;
      }
      this.stream = new MediaStream([e.track]);
      this.videoCb?.(this.stream);
    });
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc);
      if (this.pc !== pc) return;
      this.api.videoSignal({ type: 'answer', sid: m.sid, sdp: pc.localDescription!.sdp });
    } catch (err) {
      console.warn('[ytm] video connection failed', err);
    }
  }

  onVideo(cb: (stream: MediaStream | null) => void): void {
    this.videoCb = cb;
    if (this.stream) cb(this.stream);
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
  preload(url: string): void {
    const id = ytmVideoId(url);
    if (id) this.api.preload(id);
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
      cb({ url: ytmUrl(s.videoId), state: s.state, position: s.position, duration: s.duration, ad: s.ad, error: s.error, video: s.video });
    });
  }
}

/** Waits for the host candidates: they go across in the SDP (no trickle ICE). */
function gathered(c: RTCPeerConnection): Promise<void> {
  if (c.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    c.addEventListener('icegatheringstatechange', () => c.iceGatheringState === 'complete' && resolve());
    setTimeout(resolve, 2000);
  });
}
