// Preload of the hidden music.youtube.com page that plays YouTube Music tracks for the player.
// It runs in an isolated world, so YouTube's scripts can't reach it or the IPC channel. It:
//  - follows the page's <video> element and reports its state, position and duration;
//  - routes its audio through the player's 10-band EQ, preamp and balance, and an analyser
//    whose frames feed the skins' visualizers (Web Audio; YouTube plays through MediaSource,
//    so the audio is same-origin and readable);
//  - streams the picture of music videos (and ads) to the player over a local WebRTC
//    connection, so skins show it where they show local videos;
//  - loads videos with the page's own player API and stops YouTube Music from moving on to
//    tracks of its own queue: the player's playlist decides what plays next;
//  - as the standby page (gapless, see main/ytmusic/player.ts): holds the player's next track
//    loaded and paused at its start, muted, until it's told to play it. An ad that comes up
//    there is paused too, and plays as usual once this page is the one playing.
// Ads play like they do on the site and are never blocked; YouTube's own "Skip ad" button is
// pressed as soon as YouTube shows it (ads it doesn't offer to skip play to the end).
import { ipcRenderer, webFrame } from 'electron';
import type { YtPlayerCommand, YtPlayerStatus, YtVideoSignal } from '../shared/ytmusic';

type PageCommand =
  | { type: 'load'; videoId: string; autoplay: boolean }
  /** Standby: load this track and hold it paused at its start. */
  | { type: 'cue'; videoId: string }
  /** This page plays now (it held `videoId` as the standby page, or loads it). */
  | { type: 'activate'; videoId: string; autoplay: boolean };
interface Init {
  videoId: string;
  autoplay: boolean;
  standby?: boolean;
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
/** The standby page: nothing here plays (not even ads) until it's activated. */
let standby = init.standby === true;
/** Standby: the track is loading; once it starts, pause it at its start and say it's ready. */
let priming = standby && !!expected;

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
    video: hasPicture(),
  };
}

// ── The picture: the page's <video>, captured and sent to the player over WebRTC ──
// Both ends are on this machine, so there are no ICE servers: host candidates connect them.
let pc: RTCPeerConnection | null = null;
let sender: RTCRtpSender | null = null;
/** Numbers the connection attempts, so a late answer to an old offer is ignored. */
let sid = 0;
let captured: MediaStream | null = null;

let capturedAt = 0;

/**
 * The <video>'s picture as a track. A capture stops getting frames when YouTube swaps the
 * element's media (an ad, then the song) while its track still says 'live', so new media
 * (see attach) drops it, and so does a track that ended.
 */
function pictureTrack(): MediaStreamTrack | null {
  const v = video;
  if (!v) return null;
  const live = () => captured?.getVideoTracks().find((t) => t.readyState === 'live') ?? null;
  if (live() || Date.now() - capturedAt < 1000) return live();
  capturedAt = Date.now();
  try {
    captured = (v as HTMLVideoElement & { captureStream(): MediaStream }).captureStream();
    captured.addEventListener('addtrack', syncPicture);
    captured.addEventListener('removetrack', syncPicture);
  } catch (err) {
    console.warn('[skinamp] cannot capture the video', err);
    captured = null;
  }
  return live();
}

/** New media in the <video>: capture it afresh and send that. */
function recapture(): void {
  captured = null;
  capturedAt = 0;
  syncPicture();
}

/** A moving picture to show: songs without a video play audio only (0×0). */
const hasPicture = () => !!video && video.videoWidth > 0 && !!pictureTrack();

function syncPicture(): void {
  if (!sender) return;
  const t = pictureTrack();
  if (sender.track !== t) void sender.replaceTrack(t).catch(() => {});
}

/** Waits for the host candidates (no trickle ICE: they're in the SDP that goes across). */
function gathered(c: RTCPeerConnection): Promise<void> {
  if (c.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => c.iceGatheringState === 'complete' && resolve();
    c.addEventListener('icegatheringstatechange', done);
    setTimeout(resolve, 2000);
  });
}

async function offerPicture(): Promise<void> {
  pc?.close();
  const my = ++sid;
  const c = new RTCPeerConnection({ iceServers: [] });
  pc = c;
  sender = c.addTransceiver('video', { direction: 'sendonly' }).sender;
  syncPicture();
  try {
    await c.setLocalDescription(await c.createOffer());
    await gathered(c);
    if (my !== sid) return;
    ipcRenderer.send('ytp:video-signal', { type: 'offer', sid: my, sdp: c.localDescription!.sdp } satisfies YtVideoSignal);
  } catch (err) {
    console.warn('[skinamp] video connection failed', err);
  }
}

async function acceptAnswer(m: { sid: number; sdp: string }): Promise<void> {
  const c = pc;
  if (!c || m.sid !== sid || c.signalingState !== 'have-local-offer') return;
  try {
    await c.setRemoteDescription({ type: 'answer', sdp: m.sdp });
    // It never leaves the machine: let it keep the video's own quality.
    const p = sender!.getParameters();
    if (p.encodings?.length) {
      p.encodings[0].maxBitrate = 12_000_000;
      p.degradationPreference = 'maintain-resolution';
      await sender!.setParameters(p).catch(() => {});
    }
  } catch (err) {
    console.warn('[skinamp] video connection failed', err);
  }
}

ipcRenderer.on('ytp:video-signal', (_e, m: YtVideoSignal) => {
  if (m?.type === 'hello') void offerPicture();
  else if (m?.type === 'answer') void acceptAnswer(m);
});
void offerPicture();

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

/**
 * Presses a button of YouTube's player. YouTube ignores script clicks (`isTrusted` is false),
 * so the main process clicks at its centre with real input events.
 */
function press(b: HTMLElement): void {
  const r = b.getBoundingClientRect();
  ipcRenderer.send('ytp:press', Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
}

let consentSince = 0;
let consentPressedAt = 0;
/**
 * YouTube's cookie notice in this page: presses its "Reject all" (the form that sends
 * set_eom=true, or a button saying so). False once that has been tried for 10 seconds.
 */
function refuseConsent(): boolean {
  const now = Date.now();
  consentSince ||= now;
  if (now - consentSince > 10_000) return false;
  if (now - consentPressedAt < 2000) return true;
  const forms = [...document.querySelectorAll('form')];
  const reject =
    forms.find((f) => f.querySelector('input[name="set_eom"][value="true"]'))?.querySelector<HTMLElement>('button, input[type="submit"]') ??
    [...document.querySelectorAll<HTMLElement>('button, [role="button"], input[type="submit"]')].find((b) => /reject all|refuse all|alle ablehnen|tout refuser|rifiuta tutto|rechazar todo|respinge tot/i.test(b.textContent || (b as HTMLInputElement).value || ''));
  if (reject && reject.offsetParent !== null) {
    consentPressedAt = now;
    press(reject);
  }
  return true;
}

let skippedAt = 0;
/** Presses YouTube's "Skip ad" the moment it's offered (at most once a second). */
function skipAdWhenOffered(): void {
  if (!isAd() || Date.now() - skippedAt < 1000) return;
  const b = skipButton();
  if (!b) return;
  skippedAt = Date.now();
  press(b);
}

let sentAt = 0;
function report(force = false): void {
  skipAdWhenOffered();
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
  recapture();
  v.addEventListener('resize', () => {
    recapture();
    report(true);
  });
  v.addEventListener('playing', () => {
    // The standby page plays nothing: its ads wait for it to become the playing page.
    if (standby && isAd()) {
      v.pause();
      return;
    }
    // YouTube Music autoplaying something nobody asked for (its next track, a page load
    // with autoplay off): stop it before it's reported.
    if (!wantPlay && !isAd()) {
      v.pause();
      if (priming) {
        // The standby page's track is buffered: back to its start, ready to go.
        priming = false;
        v.currentTime = 0;
        ipcRenderer.send('ytp:cued', expected);
      }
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
    recapture();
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

// The skip button appears without the <video> doing anything: watch the player for it.
new MutationObserver(skipAdWhenOffered).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] });

// YouTube Music creates its <video> after start-up; it then keeps the same element.
setInterval(() => {
  const v = document.querySelector('video');
  if (v && v !== video) attach(v);
  if (standby && video && isAd() && !video.paused) video.pause();
  const reason = document.querySelector('.ytp-error-content-wrap-reason, .ytp-error .ytp-error-content')?.textContent?.trim();
  if (reason && expected && lastState !== 'playing' && error !== reason) {
    error = reason;
    report(true);
  }
  if (location.hostname.startsWith('consent.')) {
    // Answer it "Reject all" ourselves; only if that doesn't work does the user see it.
    if (refuseConsent()) return;
    if (error !== 'consent') {
      error = 'consent';
      report(true);
    }
  }
  skipAdWhenOffered();
  checkEndedByAd();
  syncPicture();
  if (lastState === 'playing' || lastState === 'buffering') report();
}, 500);

/** Plays the track this page held as the standby page (or loads it, if it's on another one). */
async function activate(videoId: string): Promise<void> {
  applyVolume();
  if ((await currentVideoId()) !== videoId || !video) return loadInPage(videoId, wantPlay);
  ensureGraph();
  void graph?.ctx.resume();
  if (!isAd()) video.currentTime = 0;
  if (wantPlay) void video.play().catch(() => {});
}

/** Loads a video with the page's player; asks the main process to navigate if it can't. */
async function loadInPage(videoId: string, autoplay: boolean): Promise<void> {
  const fn = autoplay ? 'loadVideoById' : 'cueVideoById';
  const ok = await mainWorld<boolean>(`(() => { const p = ${PLAYER}; if (!p?.${fn}) return false; p.${fn}(${JSON.stringify(videoId)}); return true; })()`);
  if (!ok) ipcRenderer.send('ytp:navigate', videoId);
  else applyVolume();
}

ipcRenderer.on('ytp:cmd', (_e, cmd: YtPlayerCommand | PageCommand) => {
  switch (cmd.type) {
    case 'cue':
      standby = true;
      priming = true;
      expected = cmd.videoId;
      wantPlay = false;
      contentPos = contentDur = 0;
      error = '';
      lastState = 'loading';
      void loadInPage(cmd.videoId, true);
      break;
    case 'activate':
      standby = false;
      priming = false;
      expected = cmd.videoId;
      wantPlay = cmd.autoplay;
      contentPos = contentDur = 0;
      error = '';
      lastState = 'loading';
      report(true);
      void activate(cmd.videoId);
      break;
    case 'load':
      standby = false;
      priming = false;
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
      {
        const b = skipButton();
        if (b) press(b);
      }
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
