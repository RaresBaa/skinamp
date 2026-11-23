// Preload of the hidden music.youtube.com page that plays YouTube Music tracks for the player.
// It runs in an isolated world, so YouTube's scripts can't reach it or the IPC channel. It:
//  - follows the page's <video> element and reports its state, position and duration;
//  - routes its audio through the player's 10-band EQ, preamp and balance, and an analyser
//    whose frames feed the skins' visualizers (Web Audio; YouTube plays through MediaSource,
//    so the audio is same-origin and readable);
//  - loads videos with the page's own player API and stops YouTube Music from moving on to
//    tracks of its own queue: the player's playlist decides what plays next.
// Ads play like they do on the site (reported as such, never skipped or blocked).
import { ipcRenderer, webFrame } from 'electron';
import type { YtPlayerCommand, YtPlayerStatus } from '../shared/ytmusic';

type LoadCommand = { type: 'load'; videoId: string; autoplay: boolean };
interface Init {
  videoId: string;
  autoplay: boolean;
  volume: number;
  muted: boolean;
  eq: { enabled: boolean; gains: number[]; preamp: number; balance: number };
}

const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const init = ipcRenderer.sendSync('ytp:init') as Init;

/** The video the player wants; '' = none (stopped, or its track ended). */
let expected = init.videoId;
let wantPlay = init.autoplay;
let volume = { volume: init.volume, muted: init.muted };
let eq = init.eq;
/** Playback speed for tracks. Ads always play at normal speed. */
let rate = 1;
let lastState: YtPlayerStatus['state'] = expected ? 'loading' : 'idle';
let error = '';

let video: HTMLVideoElement | null = null;
interface Graph {
  ctx: AudioContext;
  pre: GainNode;
  filters: BiquadFilterNode[];
  pan: StereoPannerNode;
  analyser: AnalyserNode;
}
let graph: Graph | null = null;

const mainWorld = <T>(code: string): Promise<T | null> => webFrame.executeJavaScript(code).catch(() => null) as Promise<T | null>;
const PLAYER = `document.getElementById('movie_player')`;

const isAd = () => !!document.querySelector('#movie_player.ad-showing');
/** YouTube's own skip button, when it shows one for the current ad. */
const skipButton = () =>
  [...document.querySelectorAll<HTMLElement>('.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button')].find(
    (b) => b.offsetParent !== null && getComputedStyle(b).display !== 'none',
  );

function status(): YtPlayerStatus {
  const v = video;
  const ad = isAd();
  return {
    videoId: expected,
    state: error ? 'error' : lastState,
    position: v && !ad ? v.currentTime || 0 : 0,
    duration: v && !ad && Number.isFinite(v.duration) ? v.duration : 0,
    ad,
    adSkippable: ad && !!skipButton(),
    error: error || undefined,
    sampleRate: graph?.ctx.sampleRate,
  };
}

/** Where the track itself (not an ad) last was. */
let contentPos = 0;
let contentDur = 0;

/**
 * At the end of a track YouTube Music often goes straight into the ads of its own next
 * video, and the <video> element never fires 'ended'. An ad right at the end = track over.
 */
function checkEndedByAd(): void {
  if (!isAd()) {
    const v = video;
    if (v && Number.isFinite(v.duration) && v.duration > 0) {
      // While YouTube swaps an ad in, the element can already carry the ad's time and length
      // before the page marks it as an ad: only trust samples of the same media (or of
      // something that has clearly been playing for a while, i.e. a different track).
      if (!contentDur || Math.abs(v.duration - contentDur) < 1 || v.currentTime > 3) {
        contentPos = v.currentTime;
        contentDur = v.duration;
      }
      // The track's last moments: end it here, before YouTube Music swaps in ads or its own
      // next video (which it often does without the element ever firing 'ended').
      if (wantPlay && lastState === 'playing' && v.duration > 5 && v.currentTime >= v.duration - 0.4) {
        wantPlay = false;
        contentPos = contentDur = 0;
        v.pause();
        setState('ended');
      }
    }
    return;
  }
  // (The content pauses as the ad takes over, so the state may already say paused.)
  if (wantPlay && contentDur > 0 && contentPos >= contentDur - 2 && lastState !== 'ended' && lastState !== 'idle') {
    contentPos = contentDur = 0;
    wantPlay = false;
    setState('ended');
  }
}

let sentAt = 0;
function report(force = false): void {
  checkEndedByAd();
  applyRate();
  const now = Date.now();
  if (!force && now - sentAt < 200) return;
  sentAt = now;
  ipcRenderer.send('ytp:status', status());
}

function setState(s: YtPlayerStatus['state']): void {
  if (s === lastState) return;
  lastState = s;
  report(true);
}

/** The video id the page's player is on. */
const currentVideoId = () => mainWorld<string>(`(() => { try { return ${PLAYER}?.getVideoData?.().video_id || ''; } catch { return ''; } })()`);

/** Volume through the page's own player API, so YouTube doesn't put its saved volume back. */
function applyVolume(): void {
  const v = Math.round(Math.max(0, Math.min(1, volume.volume)) * 100);
  void mainWorld(`(() => { const p = ${PLAYER}; if (!p?.setVolume) return; p.setVolume(${v}); ${volume.muted ? 'p.mute()' : 'p.unMute()'}; })()`);
}

function applyRate(): void {
  if (!video) return;
  const want = isAd() ? 1 : rate;
  if (video.playbackRate !== want) video.playbackRate = want;
}

function applyEq(): void {
  if (!graph) return;
  const t = graph.ctx.currentTime;
  graph.filters.forEach((f, i) => f.gain.setTargetAtTime(eq.enabled ? eq.gains[i] ?? 0 : 0, t, 0.02));
  graph.pre.gain.setTargetAtTime(eq.enabled ? Math.pow(10, eq.preamp / 20) : 1, t, 0.02);
  graph.pan.pan.setTargetAtTime(eq.balance, t, 0.02);
}

/**
 * Builds source → preamp → EQ → balance → analyser → speakers, once per <video> element.
 * Only for MediaSource (blob:) playback: a cross-origin source would make the graph silent.
 */
function ensureGraph(): void {
  if (graph || !video || !video.src.startsWith('blob:')) return;
  try {
    const ctx = new AudioContext();
    const src = ctx.createMediaElementSource(video);
    const pre = ctx.createGain();
    const filters = EQ_BANDS.map((freq, i) => {
      const f = ctx.createBiquadFilter();
      f.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
      f.frequency.value = freq;
      f.Q.value = 1.4;
      return f;
    });
    const pan = ctx.createStereoPanner();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.75;
    let node: AudioNode = src;
    for (const n of [pre, ...filters, pan, analyser]) {
      node.connect(n);
      node = n;
    }
    analyser.connect(ctx.destination);
    graph = { ctx, pre, filters, pan, analyser };
    applyEq();
  } catch (err) {
    console.warn('[skinamp] audio graph unavailable', err);
  }
}

// Visualizer frames, while something plays.
const freq = new Uint8Array(1024);
const wave = new Uint8Array(2048);
setInterval(() => {
  if (!graph || lastState !== 'playing') return;
  if (graph.ctx.state === 'suspended') void graph.ctx.resume();
  graph.analyser.getByteFrequencyData(freq);
  graph.analyser.getByteTimeDomainData(wave);
  ipcRenderer.send('ytp:frame', freq, wave);
}, 33);

let guardAt = 0;
/** Something started playing: make sure it's the track the player asked for. */
async function guard(): Promise<void> {
  if (isAd()) return;
  if (!expected || !wantPlay) return;
  const id = await currentVideoId();
  if (id && id !== expected && Date.now() - guardAt > 3000) {
    // YouTube Music moved on to its own next track: go back to ours.
    guardAt = Date.now();
    void loadInPage(expected, true);
  }
}

function attach(v: HTMLVideoElement): void {
  video = v;
  graph = null;
  v.addEventListener('playing', () => {
    // YouTube Music autoplaying something nobody asked for (its next track, a page load
    // with autoplay off): stop it before it's reported.
    if (!wantPlay && !isAd()) {
      v.pause();
      return;
    }
    error = '';
    ensureGraph();
    void graph?.ctx.resume();
    setState('playing');
    void guard();
  });
  v.addEventListener('pause', () => {
    if (lastState !== 'ended' && lastState !== 'idle') setState('paused');
  });
  v.addEventListener('waiting', () => setState('buffering'));
  v.addEventListener('timeupdate', () => report());
  v.addEventListener('durationchange', () => report(true));
  v.addEventListener('loadedmetadata', () => {
    ensureGraph();
    applyVolume();
    report(true);
  });
  v.addEventListener('ended', () => {
    if (isAd()) return;
    // The track is over: don't let YouTube Music's autoplay continue on its own.
    wantPlay = false;
    setState('ended');
  });
}

// YouTube Music creates its <video> after start-up; it then keeps the same element.
setInterval(() => {
  const v = document.querySelector('video');
  if (v && v !== video) attach(v);
  const reason = document.querySelector('.ytp-error-content-wrap-reason, .ytp-error .ytp-error-content')?.textContent?.trim();
  if (reason && expected && lastState !== 'playing' && error !== reason) {
    error = reason;
    report(true);
  }
  if (location.hostname.startsWith('consent.')) {
    if (error !== 'consent') {
      error = 'consent';
      report(true);
    }
  }
  checkEndedByAd();
  if (lastState === 'playing' || lastState === 'buffering') report();
}, 500);

/** Loads a video with the page's player; asks the main process to navigate if it can't. */
async function loadInPage(videoId: string, autoplay: boolean): Promise<void> {
  const fn = autoplay ? 'loadVideoById' : 'cueVideoById';
  const ok = await mainWorld<boolean>(`(() => { const p = ${PLAYER}; if (!p?.${fn}) return false; p.${fn}(${JSON.stringify(videoId)}); return true; })()`);
  if (!ok) ipcRenderer.send('ytp:navigate', videoId);
  else applyVolume();
}

ipcRenderer.on('ytp:cmd', (_e, cmd: YtPlayerCommand | LoadCommand) => {
  switch (cmd.type) {
    case 'load':
      expected = cmd.videoId;
      wantPlay = cmd.autoplay;
      contentPos = contentDur = 0;
      error = '';
      lastState = 'loading';
      report(true);
      void loadInPage(cmd.videoId, cmd.autoplay);
      break;
    case 'play':
      if (!expected) return;
      wantPlay = true;
      ensureGraph();
      void graph?.ctx.resume();
      if (lastState === 'ended' && video) video.currentTime = 0;
      void video?.play().catch(() => {});
      break;
    case 'pause':
      wantPlay = false;
      video?.pause();
      break;
    case 'stop':
      wantPlay = false;
      video?.pause();
      if (video && Number.isFinite(video.duration)) video.currentTime = 0;
      lastState = 'idle';
      report(true);
      break;
    case 'seek':
      if (video && !isAd() && Number.isFinite(cmd.seconds)) video.currentTime = Math.max(0, cmd.seconds);
      report(true);
      break;
    case 'volume':
      volume = { volume: cmd.volume, muted: cmd.muted };
      applyVolume();
      break;
    case 'rate':
      rate = cmd.rate;
      applyRate();
      break;
    case 'skipAd':
      skipButton()?.click();
      report(true);
      break;
    case 'eq':
      eq = { enabled: cmd.enabled, gains: cmd.gains, preamp: cmd.preamp, balance: cmd.balance };
      applyEq();
      break;
  }
});

// The page loaded straight onto /watch?v=…: it starts by itself; pause it if not wanted.
window.addEventListener('DOMContentLoaded', () => {
  applyVolume();
  report(true);
});
