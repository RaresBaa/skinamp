// The skinamp SDK: injected into every native ("html" engine) skin as window.skinamp.
// Skins run in a sandboxed iframe on their own origin; this is their only link to the
// player, via postMessage. See SKIN_FORMAT.md for the documented API.
import type { PlayerSnapshot, VideoFit } from '../shared/skinProtocolTypes';

type Listener = (state: PlayerSnapshot) => void;
type SpectrumListener = (bands: number[]) => void;

const listeners = new Map<string, Set<Listener>>();
const spectrumListeners = new Set<{ bands: number; cb: SpectrumListener }>();
const waveListeners = new Set<{ samples: number; cb: SpectrumListener }>();
let state: PlayerSnapshot | null = null;
let solid = true;
/** skinamp.storage: the player sends it before the first state; set/remove update it here at once. */
let stored: Record<string, string> = Object.create(null);

const post = (msg: Record<string, unknown>) => parent.postMessage({ __skinamp: 1, ...msg }, '*');
const cmd = (name: string, ...args: unknown[]) => post({ type: 'cmd', name, args });

function emit(event: string, s: PlayerSnapshot): void {
  listeners.get(event)?.forEach((cb) => {
    try {
      cb(s);
    } catch (err) {
      console.error(`[skinamp] '${event}' listener failed`, err);
    }
  });
}

window.addEventListener('message', (e) => {
  if (e.source !== parent) return;
  const m = e.data as { __skinamp?: number; type?: string; state?: PlayerSnapshot; data?: number[] };
  if (!m || m.__skinamp !== 1) return;
  if (m.type === 'state' && m.state) {
    const prev = state;
    state = m.state;
    // The player sends cover art only once per track (possibly after the track started).
    const newCover = !!state.track?.cover && state.track.cover !== prev?.track?.cover;
    if (state.track && !state.track.cover && prev?.track?.url === state.track.url) state.track.cover = prev.track.cover;
    emit('state', state);
    if (!prev || prev.track?.url !== state.track?.url || newCover) emit('track', state);
    if (!prev || prev.playState !== state.playState) emit('playstate', state);
    if (!prev || prev.position !== state.position || prev.duration !== state.duration) emit('time', state);
    if (!prev || prev.volume !== state.volume || prev.muted !== state.muted || prev.balance !== state.balance) emit('volume', state);
    if (!prev || prev.index !== state.index || JSON.stringify(prev.playlist) !== JSON.stringify(state.playlist)) emit('playlist', state);
    if (!prev || prev.shuffle !== state.shuffle || prev.repeat !== state.repeat || prev.repeatOne !== state.repeatOne || prev.rate !== state.rate) emit('mode', state);
    if (!prev || prev.eq.enabled !== state.eq.enabled || prev.eq.gains.join() !== state.eq.gains.join() || prev.eq.preamp !== state.eq.preamp) emit('eq', state);
    const v = state.video;
    const pv = prev?.video;
    if (v && (!pv || prev?.track?.url !== state.track?.url)) emit('videostart', state);
    if (!prev || v?.width !== pv?.width || v?.height !== pv?.height || prev.videoFit !== state.videoFit) emit('videosize', state);
    if (pv && !v) emit('videoend', state);
    if (!prev || prev.fullscreen !== state.fullscreen) emit('fullscreen', state);
    const tracksKey = (s: PlayerSnapshot) =>
      JSON.stringify([s.audioTracks, s.audioTrack, s.subtitleTracks, s.subtitleTrack]);
    if (!prev || tracksKey(prev) !== tracksKey(state)) emit('tracks', state);
  } else if (m.type === 'storage') {
    const data = (m as { data?: unknown }).data;
    stored = Object.create(null);
    if (data && typeof data === 'object') {
      for (const [k, v] of Object.entries(data)) if (typeof v === 'string') stored[k] = v;
    }
  } else if (m.type === 'probe') {
    // The window is click-through and polling the pointer: is it over something painted?
    const p = m as unknown as { x: number; y: number };
    const s = isSolidAt(p.x, p.y);
    if (s !== solid) {
      solid = s;
      post({ type: 'solid', value: s });
    }
  } else if (m.type === 'spectrum' && m.data) {
    const data = m.data;
    spectrumListeners.forEach(({ bands, cb }) => cb(resample(data, bands)));
  } else if (m.type === 'waveform' && m.data) {
    const data = m.data;
    waveListeners.forEach(({ samples, cb }) => cb(resample(data, samples)));
  }
});

function resample(data: number[], bands: number): number[] {
  if (data.length === bands) return data;
  const out = new Array<number>(bands);
  for (let i = 0; i < bands; i++) {
    const a = Math.floor((i * data.length) / bands);
    const b = Math.max(a + 1, Math.floor(((i + 1) * data.length) / bands));
    let s = 0;
    for (let j = a; j < b; j++) s += data[j];
    out[i] = s / (b - a);
  }
  return out;
}

// ── shape-aware click-through ──
// Painted pixels catch the mouse; everything else lets clicks fall through to the desktop.
// Elements count by their box (clip-path / border-radius are respected); add
// data-shape="alpha" to an <img> or <canvas> to use its per-pixel alpha instead.
const alphaCache = new WeakMap<HTMLImageElement, ImageData>();
function alphaHit(el: Element, x: number, y: number): boolean {
  const r = el.getBoundingClientRect();
  if (el instanceof HTMLCanvasElement) {
    try {
      const px = el.getContext('2d')?.getImageData(Math.floor(((x - r.left) * el.width) / r.width), Math.floor(((y - r.top) * el.height) / r.height), 1, 1).data;
      return !px || px[3] > 0;
    } catch {
      return true;
    }
  }
  if (el instanceof HTMLImageElement && el.complete && el.naturalWidth) {
    let data = alphaCache.get(el);
    if (!data) {
      const c = document.createElement('canvas');
      c.width = el.naturalWidth;
      c.height = el.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(el, 0, 0);
      try {
        data = g.getImageData(0, 0, c.width, c.height);
      } catch {
        return true;
      }
      alphaCache.set(el, data);
    }
    const ix = Math.floor(((x - r.left) * data.width) / r.width);
    const iy = Math.floor(((y - r.top) * data.height) / r.height);
    if (ix < 0 || iy < 0 || ix >= data.width || iy >= data.height) return false;
    return data.data[(iy * data.width + ix) * 4 + 3] > 0;
  }
  return true;
}
function isSolidAt(x: number, y: number): boolean {
  for (const el of document.elementsFromPoint(x, y)) {
    if (el === document.documentElement || el === document.body) continue;
    if (el.closest('[data-passthrough]')) continue;
    if (el.getAttribute('data-shape') === 'alpha' && !alphaHit(el, x, y)) continue;
    return true;
  }
  return false;
}
let dragging = false;
document.addEventListener('mousemove', (e) => {
  if (dragging) return;
  const s = isSolidAt(e.clientX, e.clientY);
  if (s !== solid) {
    solid = s;
    post({ type: 'solid', value: s });
  }
});

// ── window dragging: mousedown on anything with data-drag moves the window ──
function startDrag(e: MouseEvent): void {
  if (e.button !== 0) return;
  e.preventDefault();
  dragging = true;
  post({ type: 'drag-start', clientX: e.clientX, clientY: e.clientY });
  const move = (ev: MouseEvent) => post({ type: 'drag-move', screenX: ev.screenX, screenY: ev.screenY });
  const up = () => {
    dragging = false;
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    post({ type: 'drag-end' });
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
}
// Skins call preventDefault() on mousedown (to stop text selection while dragging), which also
// stops the click from focusing this frame: focus it here, so the skin's own keys work.
document.addEventListener('mousedown', () => window.focus(), true);
document.addEventListener('mousedown', (e) => {
  const t = e.target as Element | null;
  if (t?.closest?.('[data-drag]') && !t.closest('[data-no-drag], button, input, select, textarea, a')) startDrag(e);
});
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  post({ type: 'menu' });
});

// ── video region: the player draws its <video> under the first visible [data-video] element ──
// The region must stay transparent (the picture shows through it). Anything the skin
// paints on top, such as controls, stays visible and clickable.
let lastRect = '';
function trackVideoRegion(): void {
  requestAnimationFrame(trackVideoRegion);
  const el = document.querySelector<HTMLElement>('[data-video]');
  let rect: { x: number; y: number; width: number; height: number; radius: number } | null = null;
  if (el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden') {
    const r = el.getBoundingClientRect();
    if (r.width >= 2 && r.height >= 2) {
      rect = { x: r.left, y: r.top, width: r.width, height: r.height, radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
    }
  }
  const key = rect ? [rect.x, rect.y, rect.width, rect.height].map((n) => n.toFixed(1)).join() + rect.radius : '';
  if (key === lastRect) return;
  lastRect = key;
  post({ type: 'video-rect', rect });
}
requestAnimationFrame(trackVideoRegion);

const formatTime = (sec: number): string => {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec % 60);
  const m = Math.floor(sec / 60) % 60;
  const h = Math.floor(sec / 3600);
  return `${h ? h + ':' + String(m).padStart(2, '0') : m}:${String(s).padStart(2, '0')}`;
};

const api = {
  version: 1,
  /** Latest player snapshot (null until the first update arrives). */
  get state(): PlayerSnapshot | null {
    return state;
  },
  /**
   * Subscribe to player changes: 'state' (anything), 'track', 'playstate', 'time',
   * 'volume', 'playlist', 'mode', 'eq', 'videostart', 'videosize', 'videoend',
   * 'fullscreen', 'tracks'. Returns an unsubscribe function.
   * If a snapshot already exists, the callback runs once immediately.
   */
  on(event: string, cb: Listener): () => void {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    set.add(cb);
    if (state) queueMicrotask(() => set.has(cb) && cb(state!));
    return () => set.delete(cb);
  },
  player: {
    play: () => cmd('play'),
    pause: () => cmd('pause'),
    toggle: () => cmd('toggle'),
    stop: () => cmd('stop'),
    next: () => cmd('next'),
    previous: () => cmd('previous'),
    /** Seconds. */
    seek: (seconds: number) => cmd('seek', seconds),
    /** 0…1 */
    setVolume: (v: number) => cmd('setVolume', v),
    setMuted: (m: boolean) => cmd('setMuted', m),
    setShuffle: (on: boolean) => cmd('setShuffle', on),
    setRepeat: (on: boolean) => cmd('setRepeat', on),
    /** Replay the current track when it ends. */
    setRepeatOne: (on: boolean) => cmd('setRepeatOne', on),
    /** Playback speed, 0.25…4 (1 = normal; the pitch is kept). */
    setRate: (rate: number) => cmd('setRate', rate),
    playIndex: (i: number) => cmd('playIndex', i),
    openFiles: () => cmd('openFiles'),
    /** Equalizer band 0–9 (31 Hz … 16 kHz), −14…+14 dB. */
    setEqGain: (band: number, db: number) => cmd('setEqGain', band, db),
    setEqEnabled: (on: boolean) => cmd('setEqEnabled', on),
    /** Gain before the equalizer bands, −14…+14 dB. */
    setEqPreamp: (db: number) => cmd('setEqPreamp', db),
    /** −1 (left) … 1 (right). */
    setBalance: (b: number) => cmd('setBalance', b),
  },
  playlist: {
    /** Removes the entries at these indices. */
    remove: (indices: number[]) => cmd('removeTracks', indices),
    /** New order: `order[k]` is the current index of the entry that moves to position k. */
    reorder: (order: number[]) => cmd('reorderPlaylist', order),
    clear: () => cmd('clearPlaylist'),
    /** Folder picker: adds the media files in it (and its sub-folders). */
    addFolder: () => cmd('addFolder'),
    /** Adds a YouTube / YouTube Music link (played through YouTube Music). Other links are ignored. */
    addUrl: (url: string) => cmd('addUrl', url),
    /** Open dialog for an .m3u / .m3u8 / .pls / .xspf file, which replaces the playlist. */
    load: () => cmd('loadPlaylist'),
    /** Save dialog: writes the playlist as .m3u8 or .pls. */
    save: () => cmd('savePlaylist'),
  },
  video: {
    /** Fullscreen video in the player's own overlay. Esc or a double-click exits. */
    setFullscreen: (on: boolean) => cmd('setFullscreen', on),
    toggleFullscreen: () => cmd('setFullscreen', !state?.fullscreen),
    /** 'contain' (letterbox), 'cover' (crop to fill) or 'fill' (stretch). */
    setFit: (fit: VideoFit) => cmd('setVideoFit', fit),
    /** Index into state.audioTracks. */
    setAudioTrack: (i: number) => cmd('setAudioTrack', i),
    /** Index into state.subtitleTracks; -1 turns subtitles off. */
    setSubtitleTrack: (i: number) => cmd('setSubtitleTrack', i),
  },
  window: {
    setSize: (width: number, height: number) => cmd('setSize', width, height),
    /** Moves the window's top-left corner to screen coordinates (window.screenX / screenY tell where it is). */
    moveTo: (x: number, y: number) => cmd('moveWindow', x, y),
    /** Moves the window by (dx, dy) pixels, e.g. to keep content in place while growing up or left. */
    moveBy: (dx: number, dy: number) => cmd('moveWindowBy', dx, dy),
    close: () => cmd('close'),
    minimize: () => cmd('minimize'),
    menu: () => post({ type: 'menu' }),
    /** Start moving the window from a mousedown event (same as data-drag). */
    startDrag,
  },
  /**
   * Strings the skin keeps between runs (settings, presets, window layout), saved by the player
   * for this skin. Readable from the first 'state' event on; at most 256 KB per skin.
   */
  storage: {
    get: (key: string): string | null => (key in stored ? stored[key] : null),
    set(key: string, value: string): void {
      key = String(key);
      value = String(value);
      stored[key] = value;
      cmd('storageSet', key, value);
    },
    remove(key: string): void {
      key = String(key);
      delete stored[key];
      cmd('storageRemove', key);
    },
    keys: (): string[] => Object.keys(stored),
  },
  /** Frequency bands 0…1 (log-spaced, bass first) every animation frame. Returns unsubscribe. */
  spectrum(bands: number, cb: SpectrumListener): () => void {
    const entry = { bands: Math.max(1, Math.min(256, Math.round(bands))), cb };
    spectrumListeners.add(entry);
    post({ type: 'spectrum', on: true });
    return () => {
      spectrumListeners.delete(entry);
      if (!spectrumListeners.size) post({ type: 'spectrum', on: false });
    };
  },
  /** The audio waveform, `samples` points of −1…1 every animation frame (an oscilloscope). Returns unsubscribe. */
  waveform(samples: number, cb: SpectrumListener): () => void {
    const entry = { samples: Math.max(1, Math.min(256, Math.round(samples))), cb };
    waveListeners.add(entry);
    post({ type: 'waveform', on: true });
    return () => {
      waveListeners.delete(entry);
      if (!waveListeners.size) post({ type: 'waveform', on: false });
    };
  },
  formatTime,
};

declare global {
  interface Window {
    skinamp: typeof api;
  }
}
Object.defineProperty(window, 'skinamp', { value: Object.freeze(api), enumerable: true });

// The window is shown once the skin's first frame is ready, so startup animations play in full.
const ready = () => post({ type: 'ready' });
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => requestAnimationFrame(ready));
else requestAnimationFrame(ready);
