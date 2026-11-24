// MilkDrop visualizations through Butterchurn (MIT, github.com/jberg/butterchurn), with its
// default preset pack (butterchurn-presets, MIT). Built as its own file (dist/renderer/milkdrop.js)
// and loaded only when a skin shows a [data-milkdrop] region (see htmlSkin.ts).
//
// It runs in the player's page, not the skin's: presets are compiled with `new Function`, which the
// skins' content security policy doesn't allow. Frames are sent to the skin as ImageBitmaps, the
// way video goes to a skin's own windows.
// @ts-expect-error: no type declarations
import butterchurn from 'butterchurn';
// @ts-expect-error: no type declarations
import presetPack from 'butterchurn-presets';

interface Visualizer {
  loadPreset(preset: unknown, blendTime: number): void;
  setRendererSize(width: number, height: number, opts?: { pixelRatio?: number }): void;
  render(opts: { audioLevels: { timeByteArray: Uint8Array; timeByteArrayL: Uint8Array; timeByteArrayR: Uint8Array } }): void;
  launchSongTitleAnim(text: string): void;
}

/** Samples Butterchurn reads per frame (its fftSize). */
const SAMPLES = 1024;
/** Seconds between automatic preset changes, and the blend times. */
const AUTO_SECONDS = 20;
const AUTO_BLEND = 2.7;
const USER_BLEND = 1.5;
const STORE_KEY = 'milkdrop.preset';

const presets: Record<string, unknown> = (presetPack.getPresets ?? presetPack.default?.getPresets)();
const names = Object.keys(presets).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

export interface Milkdrop {
  /** Draws one frame from the waveform (bytes, 128 = silence) and returns it. */
  frame(wave: Uint8Array | null): ImageBitmap;
  resize(width: number, height: number): void;
  /** A random other preset, or the previous one in the history. */
  next(): void;
  previous(): void;
  /** Switches to a preset by name (one of `presets`). */
  select(name: string): void;
  /** MilkDrop's song title animation. */
  title(text: string): void;
  /** Changes to a random preset every AUTO_SECONDS by itself. */
  random: boolean;
  readonly preset: string;
  /** Frees the WebGL context (the page has a limited number of them). */
  dispose(): void;
  /** Every preset's name, sorted. */
  readonly presets: readonly string[];
}

export function createMilkdrop(width: number, height: number): Milkdrop {
  const canvas = new OffscreenCanvas(width, height);
  // Butterchurn builds its analysers on the context it's given; the samples come from the player
  // (local files, YouTube Music and Navidrome alike), so a silent offline context is enough.
  const ctx = new OfflineAudioContext(2, 128, 44100);
  const vis = (butterchurn.default ?? butterchurn).createVisualizer(ctx, canvas, { width, height, pixelRatio: 1 }) as Visualizer;
  const levels = new Uint8Array(SAMPLES).fill(128);
  const audioLevels = { timeByteArray: levels, timeByteArrayL: levels, timeByteArrayR: levels };

  const history: string[] = [];
  let random = true;
  let current = '';
  let changedAt = performance.now();
  const load = (name: string, blend: number) => {
    current = name;
    changedAt = performance.now();
    vis.loadPreset(presets[name], blend);
    try {
      localStorage.setItem(STORE_KEY, name);
    } catch {
      /* ignore */
    }
  };
  const pick = () => {
    if (names.length < 2) return names[0];
    let n = current;
    while (n === current) n = names[Math.floor(Math.random() * names.length)];
    return n;
  };
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(STORE_KEY);
  } catch {
    /* ignore */
  }
  load(saved && saved in presets ? saved : pick(), 0);

  const next = (blend: number) => {
    history.push(current);
    if (history.length > 50) history.shift();
    load(pick(), blend);
  };

  return {
    frame(wave) {
      if (random && performance.now() - changedAt > AUTO_SECONDS * 1000) next(AUTO_BLEND);
      if (wave && wave.length >= SAMPLES) levels.set(wave.subarray(wave.length - SAMPLES));
      else levels.fill(128);
      vis.render({ audioLevels });
      return canvas.transferToImageBitmap();
    },
    resize(w, h) {
      canvas.width = w;
      canvas.height = h;
      vis.setRendererSize(w, h, { pixelRatio: 1 });
    },
    next: () => next(USER_BLEND),
    previous() {
      const p = history.pop();
      if (p) load(p, USER_BLEND);
    },
    select(name) {
      if (!(name in presets) || name === current) return;
      history.push(current);
      if (history.length > 50) history.shift();
      load(name, USER_BLEND);
    },
    presets: names,
    dispose() {
      const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null;
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    },
    title(text) {
      if (text) vis.launchSongTitleAnim(text);
    },
    get random() {
      return random;
    },
    set random(on) {
      random = on;
      changedAt = performance.now();
    },
    get preset() {
      return current;
    },
  };
}
