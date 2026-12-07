// Host for native ("html" engine) skins.
//
// The skin is served by the main process at skin://<random-id>/… and embedded in a
// sandboxed iframe on that origin, so it can't reach this page or window.api. It talks
// to the player only through the SDK's postMessage protocol, validated here.
import type { SkinManifest } from '../../../shared/skinFormat';
import { SKIN_COMMANDS, VIDEO_FITS, skinArgOk, type SkinArgType, type PlayerSnapshot, type SkinCommand, type VideoFit } from '../../../shared/skinProtocolTypes';
import type { PlayerCore } from '../../core/player';
import { getMainShell } from '../../shell/windowShell';
import type { SkinInstance } from '../skin';
import { addFolder, loadPlaylistFile, savePlaylistFile } from '../../core/playlistIo';
import { youTubeVideoId } from '../../../shared/playlistFile';
import { ytmUrl } from '../../../shared/ytmusic';
import { drawSubtitle } from '../wmp/elements';
import { onServices } from '../../core/services';
import { loadMilkdrop } from './milkdropLoader';

/** What skinamp.library may ask of the player (main/ytmusic/index.ts checks the arguments). */
const LIB_METHODS = new Set(['account', 'home', 'search', 'browse', 'library', 'more', 'lyrics', 'enqueue']);
/** "nd.home"…: the same calls for Navidrome. */
const libMethod = (m: string): ['ytm' | 'nd', string] | null => {
  const nd = m.startsWith('nd.');
  const name = nd ? m.slice(3) : m;
  return LIB_METHODS.has(name) ? [nd ? 'nd' : 'ytm', name] : null;
};

const SPECTRUM_BANDS = 64;
const WAVE_SAMPLES = 256;

export async function loadHtmlSkin(bytes: Uint8Array, manifest: SkinManifest, core: PlayerCore, stage: HTMLElement): Promise<SkinInstance> {
  const url = await window.api.mountHtmlSkin(bytes);
  const shell = getMainShell();
  const frame = document.createElement('iframe');
  frame.className = 'html-skin-frame';
  // Own origin (skin://id) + scripts. allow-same-origin keeps that origin (so the skin can
  // read its own images for shaped hit-testing); it is never the app's origin. allow-popups is
  // for skinamp.window.open: the main process only lets it open blank "skinwin:<mount>:…"
  // windows, which keep this sandbox and origin.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups');
  frame.setAttribute('allow', '');
  frame.src = url;
  stage.appendChild(frame);

  const size = manifest.window ?? { width: 300, height: 200 };
  window.api.window.setSize(size.width, size.height);

  let solid = true;
  shell.setHitTest(() => solid);
  shell.onMoved = undefined;
  // While click-through, the iframe gets no mouse events: ask it about polled positions.
  shell.externalProbe = (x, y) => send({ type: 'probe', x, y });

  const mount = new URL(url).host;
  const send = (msg: Record<string, unknown>, transfer: Transferable[] = []) =>
    frame.contentWindow?.postMessage({ __skinamp: 1, ...msg }, new URL(url).origin, transfer);
  const storage = skinStorage(manifest);

  // Cover art can be megabytes: send it once per track (the SDK keeps it).
  let coverSentFor = '';
  const snapshot = (): PlayerSnapshot => {
    const t = core.current;
    // Keyed on the cover too: YouTube Music artwork arrives after the track starts.
    const coverKey = t ? `${t.url}|${t.cover?.length ?? 0}` : '';
    const cover = t && coverKey !== coverSentFor ? t.cover : undefined;
    if (t) coverSentFor = coverKey;
    return {
      playState: core.state,
      position: core.position,
      duration: core.duration,
      volume: core.volume,
      muted: core.muted,
      balance: core.balance,
      shuffle: core.shuffle,
      repeat: core.repeat,
      repeatOne: core.repeatOne,
      rate: core.rate,
      track: t
        ? { url: t.url, title: t.title, artist: t.artist, album: t.album, fileName: t.fileName, duration: core.duration, cover, bitrate: t.bitrate, sampleRate: t.sampleRate, channels: t.channels }
        : null,
      playlist: core.playlist.map((p) => ({ url: p.url, title: p.title, artist: p.artist, album: p.album, duration: p.duration, fileName: p.fileName })),
      index: core.index,
      eq: { enabled: core.eqEnabled, gains: Array.from({ length: 10 }, (_, i) => core.getEqGain(i)), preamp: core.eqPreampDb },
      video: core.hasVideo ? { width: core.videoWidth, height: core.videoHeight } : null,
      videoFit: core.videoFit,
      audioTracks: core.audioTracks,
      audioTrack: core.audioTrack,
      subtitleTracks: core.subtitleTracks,
      subtitleTrack: core.subtitleTrack,
      fullscreen: core.fullscreen,
    };
  };

  // ── Video: the real <video> sits under the iframe at the skin's [data-video] rectangle,
  // so frames are never copied and the skin can draw controls on top of the picture. ──
  const media = core.media;
  let videoRect: { x: number; y: number; width: number; height: number; radius: number } | null = null;
  let placed = false;
  const unplaceVideo = () => {
    placed = false;
    media.classList.remove('under-skin');
    for (const k of ['left', 'top', 'width', 'height', 'borderRadius'] as const) media.style[k] = '';
  };
  const placeVideo = () => {
    if (core.fullscreen) return; // the fullscreen overlay owns the element meanwhile
    if (videoRect && core.hasVideo) {
      const f = frame.getBoundingClientRect();
      media.classList.add('under-skin');
      Object.assign(media.style, {
        left: `${f.left + videoRect.x}px`,
        top: `${f.top + videoRect.y}px`,
        width: `${videoRect.width}px`,
        height: `${videoRect.height}px`,
        borderRadius: `${videoRect.radius}px`,
      });
      placed = true;
    } else if (placed) {
      unplaceVideo();
    }
  };
  let queued = 0;
  // Nothing before the skin's 'ready': that sends its storage, then the first full state.
  let skinReady = false;
  const pushState = () => {
    if (queued || !skinReady) return;
    queued = requestAnimationFrame(() => {
      queued = 0;
      send({ type: 'state', state: snapshot() });
    });
  };
  let ytOn = false;
  let ndOn = false;
  const offs = [
    core.onAny(pushState),
    core.on('video', placeVideo),
    core.on('fullscreen', placeVideo),
    onServices((s) => {
      ytOn = s.ytMusic;
      ndOn = s.navidrome;
      if (skinReady) send({ type: 'services', ytMusic: ytOn, navidrome: ndOn });
    }),
  ];

  // A [data-video] region in one of the skin's own windows: the <video> can't go there, so
  // each frame is drawn (fitted, with subtitles) at the region's size and sent over.
  let frames: { width: number; height: number; canvas: OffscreenCanvas; raf: number; blank: boolean } | null = null;
  const stopFrames = () => {
    if (frames) cancelAnimationFrame(frames.raf);
    frames = null;
  };
  const frameLoop = () => {
    const f = frames;
    if (!f) return;
    f.raf = requestAnimationFrame(frameLoop);
    const m = media;
    if (!core.hasVideo || !m.videoWidth || core.fullscreen) {
      if (!f.blank) send({ type: 'video-frame', bitmap: null });
      f.blank = true;
      return;
    }
    f.blank = false;
    const { width: w, height: h, canvas: c } = f;
    const g = c.getContext('2d')!;
    const vw = m.videoWidth;
    const vh = m.videoHeight;
    const fit = core.videoFit;
    const s = fit === 'cover' ? Math.max(w / vw, h / vh) : Math.min(w / vw, h / vh);
    const dw = fit === 'fill' ? w : vw * s;
    const dh = fit === 'fill' ? h : vh * s;
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    g.drawImage(m, (w - dw) / 2, (h - dh) / 2, dw, dh);
    const sub = core.subtitleText;
    if (sub) drawSubtitle(g as unknown as CanvasRenderingContext2D, sub, w, h);
    const bitmap = c.transferToImageBitmap();
    send({ type: 'video-frame', bitmap }, [bitmap]);
  };

  // ── MilkDrop: a [data-milkdrop] region gets Butterchurn's frames (milkdrop.ts, loaded on first use). ──
  type MilkdropRun = { vis: import('./milkdrop').Milkdrop | null; width: number; height: number; raf: number; wave: Uint8Array<ArrayBuffer>; drawn: boolean; until: number };
  let md: MilkdropRun | null = null;
  let mdRandom = true;
  const stopMilkdrop = () => {
    if (md) cancelAnimationFrame(md.raf);
    md?.vis?.dispose();
    md = null;
  };
  const milkdropLoop = () => {
    const m = md;
    if (!m) return;
    m.raf = requestAnimationFrame(milkdropLoop);
    if (!m.vis) return;
    // Nothing plays: the region keeps its last frame instead of animating to silence (a new
    // or resized region still gets one, and a preset picked meanwhile gets its blend in).
    if (!core.isPlaying && m.drawn && performance.now() > m.until) return;
    const bitmap = m.vis.frame(core.waveform(m.wave) ? m.wave : null);
    m.drawn = true;
    send({ type: 'milkdrop-frame', bitmap }, [bitmap]);
  };
  const startMilkdrop = (width: number, height: number) => {
    if (md) {
      md.width = width;
      md.height = height;
      md.vis?.resize(width, height);
      md.drawn = false;
      return;
    }
    const m: MilkdropRun = { vis: null, width, height, raf: 0, wave: new Uint8Array(core.analyserBins * 2), drawn: false, until: 0 };
    md = m;
    loadMilkdrop().then(
      (mod) => {
        if (md !== m) return;
        try {
          m.vis = mod.createMilkdrop(m.width, m.height);
          m.vis.random = mdRandom;
          if (core.current) m.vis.title(core.current.title || core.current.fileName || '');
        } catch (err) {
          console.warn('[milkdrop] no WebGL 2', err);
          stopMilkdrop();
        }
      },
      (err) => console.warn('[milkdrop] failed to load', err),
    );
    milkdropLoop();
  };
  offs.push(
    core.on('track', () => {
      const t = core.current;
      if (md?.vis && t) md.vis.title(t.title || t.fileName || '');
    }),
  );

  // Spectrum / waveform streams while the skin is subscribed.
  let spectrumRaf = 0;
  let wantSpectrum = false;
  let wantWave = false;
  const bins = new Uint8Array(core.analyserBins);
  const wave = new Uint8Array(core.analyserBins * 2);
  const spectrumLoop = () => {
    spectrumRaf = requestAnimationFrame(spectrumLoop);
    if (wantSpectrum) {
      const data = new Array<number>(SPECTRUM_BANDS).fill(0);
      if (core.frequencies(bins)) for (let i = 0; i < SPECTRUM_BANDS; i++) data[i] = bins[core.bandBin(i, SPECTRUM_BANDS)] / 255;
      send({ type: 'spectrum', data });
    }
    if (wantWave) {
      // WAVE_SAMPLES points, −1…1, spread over the analyser's window.
      const data = new Array<number>(WAVE_SAMPLES).fill(0);
      if (core.waveform(wave)) for (let i = 0; i < WAVE_SAMPLES; i++) data[i] = (wave[Math.floor((i * wave.length) / WAVE_SAMPLES)] - 128) / 128;
      send({ type: 'waveform', data });
    }
  };
  const syncStreams = () => {
    if ((wantSpectrum || wantWave) && !spectrumRaf) spectrumLoop();
    if (!wantSpectrum && !wantWave && spectrumRaf) {
      cancelAnimationFrame(spectrumRaf);
      spectrumRaf = 0;
    }
  };

  /**
   * A drag the skin started. A fast drag can leave the window before the skin's frame sees a
   * mousemove, and then the frame gets no more mouse events (the mouseup comes here). So while
   * it runs the main process polls the cursor: we move the window from that, or (`self`: the
   * skin places its windows) hand it to the skin, and pass the mouseup on.
   */
  let drag: { offX: number; offY: number; self: boolean; release: () => void } | null = null;
  const endDrag = () => {
    if (!drag) return;
    drag.release();
    drag = null;
    window.api.window.trackDrag(false);
    window.removeEventListener('mouseup', dragUp, true);
  };
  const dragUp = () => {
    send({ type: 'drag-up' });
    endDrag();
  };
  offs.push(
    window.api.onDragPointer((x, y) => {
      if (!drag) return;
      if (drag.self) send({ type: 'drag-pointer', screenX: x, screenY: y });
      else window.api.window.setPosition(x - drag.offX, y - drag.offY);
    }),
  );
  let shown = false;
  const show = () => {
    if (shown) return;
    shown = true;
    window.api.window.show();
  };
  const fallbackShow = setTimeout(show, 1500);

  const run = (name: SkinCommand, args: unknown[]) => {
    switch (name) {
      case 'play': return void core.play();
      case 'pause': return core.pause();
      case 'toggle': return core.toggle();
      case 'stop': return core.stop();
      case 'next': return core.next();
      case 'previous': return core.previous();
      case 'seek': return core.seek(args[0] as number);
      case 'setVolume': return core.setVolume(args[0] as number);
      case 'setMuted': return core.setMuted(args[0] as boolean);
      case 'setShuffle': return void (core.shuffle = args[0] as boolean);
      case 'setRepeat': return void (core.repeat = args[0] as boolean);
      case 'setRepeatOne': return void (core.repeatOne = args[0] as boolean);
      case 'setRate': return core.setRate(args[0] as number);
      case 'playIndex': return core.load(Math.round(args[0] as number), true);
      case 'openFiles': return void window.api.openFiles().then((t) => core.add(t));
      case 'setEqGain': return core.setEqGain(Math.round(args[0] as number), args[1] as number);
      case 'setEqEnabled': return void (core.eqEnabled = args[0] as boolean);
      case 'setEqPreamp': return core.setEqPreamp(args[0] as number);
      case 'setBalance': return core.setBalance(args[0] as number);
      case 'removeTracks': return core.removeTracks(args[0] as number[]);
      case 'reorderPlaylist': return core.reorder(args[0] as number[]);
      case 'clearPlaylist': return core.clear();
      case 'addFolder': return void addFolder(core);
      case 'loadPlaylist': return void loadPlaylistFile(core);
      case 'savePlaylist': return void (core.playlist.length && savePlaylistFile(core));
      case 'addUrl': {
        const id = youTubeVideoId((args[0] as string).trim().slice(0, 2000));
        if (id) core.add([{ url: ytmUrl(id), title: `YouTube ${id}`, artist: '', album: '', duration: 0, fileName: id, art: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` }], false);
        return;
      }
      case 'setSize': {
        const w = Math.max(16, Math.min(4096, Math.round(args[0] as number)));
        const h = Math.max(16, Math.min(4096, Math.round(args[1] as number)));
        return window.api.window.setSize(w, h);
      }
      case 'moveWindow': {
        const [x, y] = [args[0] as number, args[1] as number].map((v) => Math.round(Math.max(-100_000, Math.min(100_000, v))));
        return window.api.window.setPosition(x, y);
      }
      case 'storageSet': return storage.set(args[0] as string, args[1] as string);
      case 'storageRemove': return storage.remove(args[0] as string);
      case 'moveWindowBy': {
        const [dx, dy] = [args[0] as number, args[1] as number].map((v) => Math.round(Math.max(-100_000, Math.min(100_000, v))));
        if (!dx && !dy) return;
        return void window.api.window.getPosition().then(([x, y]) => window.api.window.setPosition(x + dx, y + dy));
      }
      case 'windowBounds':
      case 'windowMove': {
        const name = args[0] as string;
        if (!/^[\w-]{1,32}$/.test(name)) return;
        const [x, y, w, h] = (args.slice(1) as number[]).map((v) => Math.round(Math.max(-100_000, Math.min(100_000, v))));
        const target = `skinwin:${mount}:${name}`;
        if (w === undefined || h === undefined) return window.api.window.setPosition(x, y, target);
        return window.api.window.setBounds(x, y, Math.max(1, Math.min(8192, w)), Math.max(1, Math.min(8192, h)), target);
      }
      case 'close': return window.api.window.close();
      case 'minimize': return window.api.window.minimize();
      case 'setFullscreen': return core.requestFullscreen(args[0] as boolean);
      case 'setAudioTrack': return core.setAudioTrack(Math.floor(args[0] as number));
      case 'setSubtitleTrack': return void core.setSubtitleTrack(Math.floor(args[0] as number));
      case 'setVideoFit':
        if ((VIDEO_FITS as readonly string[]).includes(args[0] as string)) core.videoFit = args[0] as VideoFit;
        return;
    }
  };

  const onMessage = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow) return;
    const m = e.data as Record<string, unknown> | null;
    if (!m || m.__skinamp !== 1) return;
    switch (m.type) {
      case 'ready':
        skinReady = true;
        coverSentFor = '';
        // Before the first state, so skins can read their storage from the first 'state' event.
        send({ type: 'storage', data: storage.all() });
        send({ type: 'services', ytMusic: ytOn, navidrome: ndOn });
        send({ type: 'state', state: snapshot() });
        clearTimeout(fallbackShow);
        show();
        break;
      case 'solid':
        solid = m.value === true;
        shell.reportSolid(solid);
        break;
      case 'menu':
        window.api.showContextMenu();
        break;
      case 'drag-start':
        endDrag();
        drag = { offX: Number(m.clientX) || 0, offY: Number(m.clientY) || 0, self: m.self === true, release: shell.capture() };
        window.api.window.trackDrag(true);
        window.addEventListener('mouseup', dragUp, true);
        break;
      case 'drag-move':
        if (drag && Number.isFinite(m.screenX) && Number.isFinite(m.screenY)) {
          window.api.window.setPosition((m.screenX as number) - drag.offX, (m.screenY as number) - drag.offY);
        }
        break;
      case 'drag-end':
        endDrag();
        break;
      case 'video-rect': {
        const r = m.rect as Record<string, unknown> | null;
        const ok = !!r && ['x', 'y', 'width', 'height', 'radius'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]));
        videoRect = ok ? (r as unknown as typeof videoRect) : null;
        placeVideo();
        break;
      }
      case 'video-frames': {
        const w = Number(m.width);
        const h = Number(m.height);
        if (m.on !== true || !(w >= 1 && h >= 1 && w <= 4096 && h <= 4096)) {
          stopFrames();
          break;
        }
        const width = Math.round(w);
        const height = Math.round(h);
        if (frames) {
          frames.width = frames.canvas.width = width;
          frames.height = frames.canvas.height = height;
        } else {
          frames = { width, height, canvas: new OffscreenCanvas(width, height), raf: 0, blank: false };
          frameLoop();
        }
        break;
      }
      case 'milkdrop-frames': {
        const w = Number(m.width);
        const h = Number(m.height);
        if (m.on !== true || !(w >= 1 && h >= 1 && w <= 4096 && h <= 4096)) stopMilkdrop();
        else startMilkdrop(Math.round(w), Math.round(h));
        break;
      }
      case 'milkdrop':
        if (m.action === 'next' || m.action === 'previous') {
          if (m.action === 'next') md?.vis?.next();
          else md?.vis?.previous();
          if (md) md.until = performance.now() + 2000;
        }
        else if (m.action === 'random' && typeof m.on === 'boolean') {
          mdRandom = m.on;
          if (md?.vis) md.vis.random = mdRandom;
        }
        break;
      case 'spectrum':
        if (typeof m.on === 'boolean') wantSpectrum = m.on;
        syncStreams();
        break;
      case 'waveform':
        if (typeof m.on === 'boolean') wantWave = m.on;
        syncStreams();
        break;
      case 'lib': {
        // skinamp.library: answered with the result, or the reason it failed.
        const id = Number(m.id);
        const method = m.method;
        const args = Array.isArray(m.args) ? m.args.slice(0, 3) : [];
        const route = typeof method === 'string' ? libMethod(method) : null;
        if (!Number.isInteger(id) || !route) break;
        void (route[0] === 'nd' ? window.api.nd.lib(route[1], ...args) : window.api.ytm.lib(route[1], ...args)).then(
          (value) => send({ type: 'lib-result', id, ok: true, value }),
          (err) => send({ type: 'lib-result', id, ok: false, error: String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }),
        );
        break;
      }
      case 'cmd': {
        const name = m.name as SkinCommand;
        const spec = (SKIN_COMMANDS as Record<string, readonly SkinArgType[]>)[name as string];
        const args = Array.isArray(m.args) ? m.args : [];
        // Only known commands, with exactly the documented argument types.
        if (!spec || args.length < spec.length || !spec.every((t, i) => skinArgOk(t, args[i]))) {
          console.warn('[html skin] rejected command', m.name, args);
          break;
        }
        run(name, args);
        break;
      }
    }
  };
  window.addEventListener('message', onMessage);

  // Keys go to the skin: focus its frame once it loads and whenever the window is activated
  // (the window's own document has nothing that takes keys while a native skin is shown).
  const focusFrame = () => {
    // Not while the fullscreen overlay is up: its keys (Esc, Space, arrows) need the focus.
    if (!core.fullscreen && document.activeElement !== frame) frame.focus();
  };
  frame.addEventListener('load', focusFrame);
  window.addEventListener('focus', focusFrame);

  return {
    toggleLibrary: () => send({ type: 'library-toggle' }),
    toggleVideo: () => send({ type: 'video-toggle' }),
    toggleMilkdrop: () => send({ type: 'milkdrop-toggle' }),
    destroy() {
      shell.externalProbe = undefined;
      clearTimeout(fallbackShow);
      cancelAnimationFrame(spectrumRaf);
      cancelAnimationFrame(queued);
      stopFrames();
      stopMilkdrop();
      window.api.window.closeSkinWindows(mount);
      endDrag();
      offs.forEach((off) => off());
      if (core.fullscreen) core.requestFullscreen(false);
      unplaceVideo();
      window.removeEventListener('message', onMessage);
      window.removeEventListener('focus', focusFrame);
      frame.remove();
      window.api.unmountHtmlSkin(url);
    },
  };
}

/** The most one skin may keep in skinamp.storage (keys + values, in UTF-16 code units). */
const STORAGE_LIMIT = 256 * 1024;

/**
 * skinamp.storage: strings a skin keeps between runs, in the player's localStorage. The skin's
 * origin changes every time it is mounted, so its own localStorage would not last. Keyed by the
 * original file name for imported skins (as WMP preferences), else by the skin's name.
 */
function skinStorage(manifest: SkinManifest) {
  const key = `skinStorage:${manifest.source?.file || manifest.name}`;
  let data: Record<string, string> = {};
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '{}') as unknown;
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') data[k] = v;
    }
  } catch {
    data = {};
  }
  const size = (d: Record<string, string>) => Object.entries(d).reduce((n, [k, v]) => n + k.length + v.length, 0);
  const save = () => {
    try {
      if (Object.keys(data).length) localStorage.setItem(key, JSON.stringify(data));
      else localStorage.removeItem(key);
    } catch (err) {
      console.warn('[html skin] storage not saved', err);
    }
  };
  return {
    all: () => ({ ...data }),
    set(k: string, v: string) {
      if (!k || k.length > 256) return console.warn('[html skin] storage key must be 1-256 characters');
      const next = { ...data, [k]: v };
      if (size(next) > STORAGE_LIMIT) return console.warn(`[html skin] storage is limited to ${STORAGE_LIMIT} characters per skin`);
      data = next;
      save();
    },
    remove(k: string) {
      if (!(k in data)) return;
      delete data[k];
      save();
    },
  };
}
