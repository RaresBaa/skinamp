// Browser harness: runs the real renderer with a mocked window.api so skins can be
// rendered and screenshotted in plain Chrome (no Electron needed).
// Usage: harness.html?skin=wmp  (or ?skin=default)
import type { PlayerApi } from '../../src/shared/api';
// @ts-expect-error esbuild loads this as base64 text
import skinB64 from '../../samples/OrbitTest.wmz';

const bytes = Uint8Array.from(atob(skinB64 as string), (c) => c.charCodeAt(0));
const params = new URLSearchParams(location.search);
const frame = document.getElementById('frame')!;
// ?effect=MilkDrop: the effect WMP EFFECTS elements start on (they remember the last one).
if (params.get('effect')) localStorage.setItem('wmp.effect', params.get('effect')!);

const api: PlayerApi = {
  platform: 'win32',
  openFiles: async () => [],
  openFolder: async () => [],
  loadPlaylist: async () => null,
  savePlaylist: async () => null,
  pickSkin: async () => null,
  lastSkin: async () => {
    const file = params.get('file');
    if (file) {
      const name = decodeURIComponent(file.split('/').pop() ?? 'skin').replace(/\.wmz$/i, '');
      const raw = await loadFile(file);
      if (!params.has('convert')) return { name, path: file, bytes: raw };
      // Import into the native format first, then run the package (tests the importer).
      const { importWmz } = await import('../../src/renderer/skins/import/wmz');
      const t0 = performance.now();
      const res = await importWmz(`${name}.wmz`, raw);
      console.log(`[convert] ${name}: ${raw.length} → ${res.bytes.length} bytes in ${Math.round(performance.now() - t0)} ms, preview=${!!res.manifest.preview}, warnings=${res.warnings.length}`);
      (window as unknown as { __converted: unknown }).__converted = { size: res.bytes.length, preview: !!res.manifest.preview, warnings: res.warnings };
      return { name, path: `${name}.skinamp`, bytes: res.bytes };
    }
    return params.get('skin') === 'wmp' ? { name: 'OrbitTest', path: 'OrbitTest.wmz', bytes } : null;
  },
  forgetSkin: async () => {},
  pickSkinsToImport: async () => [],
  saveToLibrary: async (name) => `${name}.skinamp`,
  listLibrary: async () => [],
  loadLibrarySkin: async () => null,
  onLibrarySkinChosen: () => {},
  mountHtmlSkin: async () => {
    throw new Error('html skins need Electron (skin:// protocol)');
  },
  unmountHtmlSkin: () => {},
  initialTracks: async () =>
    params.has('track')
      ? [{ url: toneWav(), title: 'Test Tone — a fairly long title that should scroll', artist: 'Harness', album: 'Synth', duration: 0, fileName: 'tone.wav' }]
      : [],
  onTracksAdded: () => {},
  onPlaylistRequest: () => {},
  onQuickPick: () => {},
  onSkinDropped: () => {},
  onPointer: () => {},
  onDragPointer: () => () => {},
  onImportSkins: () => {},
  onMenuAction: () => {},
  showContextMenu: () => {},
  media: {
    details: async () => ({ info: null, ffmpeg: false, sidecars: [] }),
    streamUrl: (url) => url,
    streamStart: async (_url, t) => t,
    sidecarSubtitle: async () => null,
    embeddedSubtitle: async () => null,
    pickSubtitle: async () => null,
    onSubtitlesDropped: () => {},
    setMenuInfo: () => {},
    onTrackChosen: () => {},
  },
  window: {
    setSize: (w, h) => {
      frame.style.width = `${w}px`;
      frame.style.height = `${h}px`;
      document.title = `size ${w}x${h}`;
    },
    getPosition: async () => [0, 0],
    setPosition: () => {},
    setBounds: () => {},
    closeSkinWindows: () => {},
    setClickThrough: (ignore) => document.body.classList.toggle('click-through', ignore),
    trackDrag: () => {},
    setSkipTaskbar: () => {},
    armDrops: () => {},
    minimize: () => {},
    close: () => {},
    show: () => {},
    setFullscreen: (on) => document.body.classList.toggle('fullscreen', on),
  },
  ytm: {
    load: () => {},
    preload: () => {},
    lib: async () => null,
    command: () => {},
    cover: async () => null,
    radio: async () => 0,
    toggleLike: async () => false,
    more: async () => ({ tracks: [] }),
    onStatus: () => {},
    onFrame: () => {},
    videoSignal: () => {},
    onVideoSignal: () => {},
    onQueue: () => {},
    openWindow: () => {},
  },
  nd: {
    scrobble: () => {},
    toggleStar: async () => false,
    onWatchPosition: () => {},
    position: () => {},
    onQueue: () => {},
    openWindow: () => {},
    saveQueue: () => {},
    lib: async () => null,
  },
  devOptions: () => ({ screenshot: false, autoplay: params.has('file') && params.has('track') }),
  services: { get: async () => ({ ytMusic: true, navidrome: true }), onChanged: () => {} },
  captureScreenshot: async () => {},
};
(window as unknown as { api: PlayerApi }).api = api;

window.addEventListener('error', (e) => {
  const pre = document.getElementById('log')!;
  pre.textContent += `ERROR: ${e.message}\n`;
});
const origWarn = console.warn;
console.warn = (...a: unknown[]) => {
  document.getElementById('log')!.textContent += `warn: ${a.map(String).join(' ')}\n`;
  origWarn(...a);
};

/** Loads a local skin (?file=file:///…); needs Chrome's --allow-file-access-from-files. */
function loadFile(url: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', url);
    xhr.responseType = 'arraybuffer';
    xhr.onload = () => resolve(new Uint8Array(xhr.response as ArrayBuffer));
    xhr.onerror = () => reject(new Error(`cannot read ${url}`));
    xhr.send();
  });
}

/** 20 s of chords as a WAV data: URL, so playback, bindings and visualizers can be exercised. */
function toneWav(): string {
  const rate = 22050;
  const n = rate * 20;
  const buf = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o: number, s: string) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true);
  buf.setUint32(24, rate, true); buf.setUint32(28, rate * 2, true); buf.setUint16(32, 2, true); buf.setUint16(34, 16, true);
  w(36, 'data'); buf.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const v = [110, 220, 330, 440, 660, 990, 1760].reduce((s, f, k) => s + Math.sin(2 * Math.PI * f * t) * (0.5 + 0.5 * Math.sin(t * (k + 1) * 3)), 0) / 7;
    buf.setInt16(44 + i * 2, v * 0.6 * 32767, true);
  }
  let bin = '';
  const u8 = new Uint8Array(buf.buffer);
  for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return `data:audio/wav;base64,${btoa(bin)}`;
}

// For probes (drag scans): every window's hit test (win.__hit), its drag count (win.__drags)
// and the windows skins open.
{
  const { WindowShell } = await import('../../src/renderer/shell/windowShell');
  const set = WindowShell.prototype.setHitTest;
  WindowShell.prototype.setHitTest = function (fn) {
    (this.win as unknown as { __hit: unknown }).__hit = fn;
    return set.call(this, fn);
  };
  const drag = WindowShell.prototype.startDrag;
  WindowShell.prototype.startDrag = function (e) {
    (this.win as unknown as { __drags: number }).__drags = ((this.win as unknown as { __drags?: number }).__drags ?? 0) + 1;
    return drag.call(this, e);
  };
  const opened: Window[] = ((window as unknown as { __opened: Window[] }).__opened = []);
  const open = window.open.bind(window);
  window.open = (...a: Parameters<typeof window.open>) => {
    const w = open(...a);
    if (w) opened.push(w);
    return w;
  };
}
await import('../../src/renderer/main');
if (params.has('track')) {
  // Start playback the way a user click would.
  setTimeout(() => {
    const def = document.querySelector<HTMLElement>('[data-a="toggle"]');
    if (def) return def.click();
    // WMP test skin: press the PLAY element of the button group through its mapping image.
    const r = document.getElementById('frame')!.getBoundingClientRect();
    const x = r.left + 187;
    const y = r.top + 100;
    const target = document.elementFromPoint(x, y)!;
    const opts = { bubbles: true, clientX: x, clientY: y, button: 0 };
    target.dispatchEvent(new MouseEvent('mousemove', opts));
    target.dispatchEvent(new MouseEvent('mousedown', opts));
    target.dispatchEvent(new MouseEvent('mouseup', opts));
  }, 300);
}

