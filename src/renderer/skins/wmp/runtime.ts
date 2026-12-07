// Loads a .wmz and runs it: builds views from the .wms, wires scripts, bindings and player events.
//
// A skin is a set of VIEWs. The first one opens in the main window; theme.openView()
// opens others in their own windows (playlist, EQ, video panels…), and
// theme.currentViewID = "x" swaps the view shown in the calling window. Some skins use
// an invisible first "controller" view that only opens the real ones.
import type { SkinFile } from '../../../shared/api';
import { WmpLibraryWindow } from './libraryWindow';
import { readText, type SkinPackage } from '../../../shared/skinPackage';
import { fromJson, type WmsJson } from '../import/wmz';
import type { PlayerCore } from '../../core/player';
import type { SkinInstance } from '../skin';
import {
  BarsElement, ButtonElement, ButtonGroupElement, CustomSliderElement, EditBoxElement, EffectsElement, elementScope,
  EqualizerSettingsElement, GenericElement, GroupButtonElement, ListBoxElement, NonVisualElement, ownerElement,
  PlayerElement, PlaylistElement, PopupElement, PREDEFINED, SliderElement, SubviewElement, TextElement, VideoElement,
  ViewElement, WElement, type ViewContext,
} from './elements';
import { createMediaCenter, createPlayerObject, PrefStore, WMP_LIBRARY_GLOBALS, wmpPlayState } from './objectModel';
import { ALBUM_ART_IMAGES, alphaAt, canvasPixels, decodeImage, isDynamicImageName, regionMasks, SkinResources, type Bitmap } from './resources';
import { com, ScriptHost } from './script';
import { ViewHost } from './viewHost';
import { wmpString } from './wmpStrings';
import { findAll, findFirst, IMPLICIT_SCRIPT_ATTR, implicitScriptFor, parseWms, type WmsNode } from './wmsParser';

export interface WmpSkinInstance extends SkinInstance {
  /** Human-readable notes about things the skin uses that we don't support. */
  report: string[];
}

export interface WmpSkinOptions {
  onReturnToDefault(): void;
}

/** The shared library almost every skin lists in scriptFile; we provide its globals natively. */
const WMP_SHARED_LIBRARY = /^res:\/\/wmploc(\.dll)?\/rt_text\/#132;?$/i;
const MAX_OPEN_VIEWS = 16;

/** Runs a .wmz directly. */
export async function loadWmpSkin(file: SkinFile, core: PlayerCore, stage: HTMLElement, opts: WmpSkinOptions): Promise<WmpSkinInstance> {
  const res = await SkinResources.fromWmz(file.bytes);
  const wmsPath = res.list().find((p) => p.endsWith('.wms'));
  if (!wmsPath) throw new Error('This .wmz has no .wms skin definition');
  const doc = parseWms(res.text(wmsPath) ?? '');
  const theme = findFirst(doc, 'THEME') ?? doc;
  const implicit = implicitScriptFor(wmsPath, (n) => res.bytes(n) !== undefined);
  if (implicit) theme.attrs[IMPLICIT_SCRIPT_ATTR] = implicit;
  return start(file.name, res, theme, core, stage, opts);
}

/** Runs an imported skin from a .skinamp package (engine "wmp"). */
export async function loadWmpPackage(pkg: SkinPackage, core: PlayerCore, stage: HTMLElement, opts: WmpSkinOptions): Promise<WmpSkinInstance> {
  const { manifest, files } = pkg;
  const pairs: [string, Uint8Array][] = [];
  for (const [orig, path] of Object.entries({ ...manifest.assets, ...manifest.scripts })) {
    const data = files.get(path);
    if (data) pairs.push([orig, data]);
  }
  const res = await SkinResources.fromFiles(pairs);
  const theme = fromJson(JSON.parse(readText(files.get(manifest.entry)!)) as WmsJson);
  // Preferences/positions are keyed by name: keep the original file name so they survive import.
  const name = manifest.source?.file.replace(/\.wmz$/i, '') ?? manifest.name;
  return start(name, res, theme, core, stage, opts);
}

function start(name: string, res: SkinResources, theme: WmsNode, core: PlayerCore, stage: HTMLElement, opts: WmpSkinOptions): WmpSkinInstance {
  const views = theme.children.filter((n) => n.tag === 'VIEW');
  if (!views.length) views.push(...findAll(theme, 'VIEW'));
  if (!views.length) throw new Error('This skin has no VIEW');
  const skin = new WmpSkin({ name, path: name, bytes: new Uint8Array() }, res, theme, views, core, ViewHost.main(stage), opts);
  skin.start();
  return skin;
}

class WmpSkin implements WmpSkinInstance {
  private notes = new Set<string>();
  readonly prefs: PrefStore;
  readonly player: ReturnType<typeof createPlayerObject>;
  readonly mediacenter = createMediaCenter();
  readonly open = new Map<WmsNode, ViewRuntime>();
  private destroyed = false;
  private offs: (() => void)[] = [];
  private videoStarted = false;
  private cascade = 0;
  /** Views whose window is still being created (openView called twice in a row opens one). */
  private opening = new Set<WmsNode>();
  /** Ctrl+B: YouTube Music in a window dressed like the skin. */
  private library: WmpLibraryWindow;

  constructor(
    readonly file: SkinFile,
    readonly res: SkinResources,
    readonly theme: WmsNode,
    readonly views: WmsNode[],
    readonly core: PlayerCore,
    readonly mainHost: ViewHost,
    readonly opts: WmpSkinOptions,
  ) {
    this.prefs = new PrefStore(`wmp-skin:${file.name}`);
    this.player = createPlayerObject(core);
    this.library = new WmpLibraryWindow(core, file.name, () => [mainHost.doc, ...[...this.open.values()].map((rt) => rt.host.doc)]);

    // VIDEO elements' onvideostart: once per track, when it turns out to have a picture.
    this.offs.push(core.on('track', () => (this.videoStarted = false)));
    const checkVideo = () => {
      if (this.videoStarted || !core.hasVideo || core.state !== 'playing') return;
      this.videoStarted = true;
      for (const rt of this.open.values()) rt.fireAll(VideoElement, 'onvideostart');
    };
    this.offs.push(core.on('state', checkVideo), core.on('opened', checkVideo));

    // WMPImage_AlbumArtSmall / Large follow the current track's cover art.
    const updateArt = async () => {
      const track = core.current;
      let bmp: Bitmap | undefined;
      if (track?.cover) {
        try {
          const bytes = new Uint8Array(await (await fetch(track.cover)).arrayBuffer());
          bmp = await decodeImage('albumart', bytes);
        } catch {
          bmp = undefined;
        }
      }
      if (this.destroyed || core.current !== track) return;
      for (const n of ALBUM_ART_IMAGES) res.setDynamic(n, bmp);
      for (const rt of this.open.values()) rt.invalidateAll();
    };
    this.offs.push(core.on('track', () => void updateArt()));
    void updateArt();
  }

  get report(): string[] {
    return [...this.notes];
  }
  note(msg: string): void {
    this.notes.add(msg);
  }

  start(): void {
    this.show(this.views[0], this.mainHost);
  }

  /** Debug runs (tests/sweep): where the play / pause / stop controls are on screen, per window. */
  debugControls(): { action: string; target: string | null; x: number; y: number }[] {
    const out: { action: string; target: string | null; x: number; y: number }[] = [];
    for (const rt of this.open.values()) {
      for (const el of rt.elements) {
        const tag = el.tag.toLowerCase();
        // Only plain buttons: a REWBUTTON's onclick also calls controls.play() (9SeriesDefault).
        // Their press handler calls controls.play() etc. (tubeframe's in onmousedown), or a skin
        // function of that name (holiday_skin's onclick="Play();").
        const press = /^(button|buttonelement)$/.test(tag) ? `${el.handlers.onclick ?? ''};${el.handlers.onmousedown ?? ''}` : '';
        const action =
          /^(play|pause|stop)(element|button)$/.exec(tag)?.[1] ??
          (/controls\.(play|pause|stop)\s*\(/i.exec(press) ?? /(?:^|[;\s])(?:jscript:\s*)?(play|pause|stop)\s*\(\s*\)/i.exec(press))?.[1]?.toLowerCase();
        if (!action) continue;
        const p = el.controlPoint();
        // Not where nothing is drawn: no one can press it there (wmp/Radio's pause, in a drawer
        // the view's region cuts off until it slides out).
        if (p && rt.hitTest(p[0], p[1])) out.push({ action, target: rt.host.target ?? null, x: p[0], y: p[1] });
      }
    }
    return out;
  }

  private show(node: WmsNode, host: ViewHost): ViewRuntime | undefined {
    if (this.destroyed) return undefined;
    try {
      const rt = new ViewRuntime(this, node, host);
      this.open.set(node, rt);
      rt.load();
      return rt;
    } catch (err) {
      console.error(`[wmp] view "${node.attrs.id ?? '?'}" failed`, err);
      this.note(`view "${node.attrs.id ?? '?'}" failed to load: ${(err as Error).message}`);
      return undefined;
    }
  }

  findView(id: string): WmsNode | undefined {
    const want = String(id).toLowerCase();
    return this.views.find((v) => (v.attrs.id ?? '').toLowerCase() === want);
  }

  /** View changes requested by scripts run after the current script finishes, like in WMP. */
  schedule(fn: () => void): void {
    setTimeout(() => {
      if (!this.destroyed) fn();
    }, 0);
  }

  async openView(id: string): Promise<void> {
    const node = this.findView(id);
    if (!node) {
      console.warn('[wmp] openView: no view', id);
      return;
    }
    if (this.open.has(node) || this.opening.has(node) || this.open.size >= MAX_OPEN_VIEWS) return;
    this.opening.add(node);
    try {
      const host = await ViewHost.open(node.attrs.title ?? this.file.name);
      if (!host) {
        this.note(`could not open a window for view "${id}"`);
        return;
      }
      // Restore where the user last put this view, else cascade next to the main window.
      const saved = this.viewPosition(id);
      let pos = saved;
      if (!pos) {
        // First time: just below the main window's view, cascading if several open.
        const [mx, my] = await this.mainHost.getPosition();
        const main = [...this.open.values()].find((r) => r.host.isMain);
        const below = main && main.view.height > 2 ? main.view.height + 6 : 0;
        const n = this.cascade++;
        pos = [mx + 24 * n, my + below + 24 * n];
      }
      // The skin may have gone (or the view opened another way) while we waited.
      if (this.destroyed || this.open.has(node)) {
        host.dispose();
        return;
      }
      host.setPosition(pos[0], pos[1]);
      this.show(node, host);
    } finally {
      this.opening.delete(node);
    }
  }

  closeView(id: string): void {
    const node = this.findView(id);
    const rt = node && this.open.get(node);
    rt?.close();
  }

  /** theme.currentViewID = id: replace the view shown in `rt`'s window. */
  switchView(rt: ViewRuntime, id: string): void {
    const node = this.findView(id);
    if (!node || node === rt.node || !this.open.has(rt.node)) return;
    const other = this.open.get(node);
    if (other) {
      // Already open elsewhere: just close this one.
      rt.close();
      return;
    }
    this.open.delete(rt.node);
    rt.dispose(true);
    this.show(node, rt.host);
  }

  /** A view went away (closed by script, by the user, or replaced). */
  viewClosed(rt: ViewRuntime): void {
    if (this.open.get(rt.node) === rt) this.open.delete(rt.node);
    if (rt.host.isMain && !this.destroyed) {
      // The main window carries the player: closing its view ends the app, like WMP.
      window.api.window.close();
    }
  }

  viewPosition(id: string): [number, number] | undefined {
    try {
      const v = localStorage.getItem(`wmp-viewpos:${this.file.name}:${id}`);
      return v ? (JSON.parse(v) as [number, number]) : undefined;
    } catch {
      return undefined;
    }
  }
  saveViewPosition(id: string, x: number, y: number): void {
    try {
      localStorage.setItem(`wmp-viewpos:${this.file.name}:${id}`, JSON.stringify([x, y]));
    } catch {
      /* ignore */
    }
  }

  /** The `theme` object a view's scripts see (currentViewID is per window). */
  themeFor(rt: ViewRuntime): object {
    const a = this.theme.attrs;
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const skin = this;
    return com({
      id: a.id ?? '',
      title: a.title ?? this.file.name,
      author: wmpString(a.author ?? '') ?? a.author ?? '',
      copyright: wmpString(a.copyright ?? '') ?? a.copyright ?? '',
      version: a.version ?? '',
      get currentViewID() {
        return rt.view.id;
      },
      set currentViewID(id: string) {
        skin.schedule(() => skin.switchView(rt, String(id)));
      },
      openView: (id: string) => skin.schedule(() => void skin.openView(String(id))),
      closeView: (id: string) => skin.schedule(() => skin.closeView(String(id))),
      savePreference: (name: string, value: unknown) => skin.prefs.set(name, value),
      loadPreference: (name: string) => skin.prefs.get(name) ?? '--',
      logString: (s: unknown) => console.log('[wmp skin]', s),
      loadString: (ref: unknown) => wmpString(String(ref)) ?? '',
      playSound: (name: string) => {
        const url = skin.res.url(String(name));
        if (url) void new Audio(url).play().catch(() => {});
      },
      showErrorDialog: () => {},
      // WMP's dialog is synchronous and returns the path for the skin to put in player.URL, but
      // skins can't set player.URL here (only files the user opened play). So FILE_OPEN runs
      // the app's own Open (dialog, add, play) and the skin gets '' (Grinch's "Select a File").
      openDialog: (type: unknown) => {
        if (String(type).toUpperCase() === 'FILE_OPEN') void window.api.openFiles().then((t) => skin.core.add(t));
        return '';
      },
    });
  }

  toggleLibrary(): void {
    void this.library.toggle();
  }

  destroy(): void {
    this.destroyed = true;
    this.library.close();
    this.offs.forEach((off) => off());
    for (const rt of [...this.open.values()]) rt.dispose(rt.host.isMain);
    this.open.clear();
    this.mainHost.dispose();
    this.res.dispose();
  }
}

interface Binding {
  el: WElement;
  prop: string;
  expr: string;
  kind: 'prop' | 'enabled' | 'disabled';
  last: unknown;
}

/** A `<prop>_onchange` handler. */
interface Watch {
  el: WElement;
  handler: string;
  get: () => unknown;
  last: unknown;
}

const BINDING = /^\s*(wmpprop|wmpenabled|wmpdisabled)\s*:([\s\S]*)$/i;
const JSCRIPT = /^\s*jscript\s*:/i;
const ONCHANGE = /^(.+)_onchange$/;

class ViewRuntime {
  readonly rootDom: HTMLElement;
  readonly script = new ScriptHost();
  readonly ctx: ViewContext;
  readonly view: ViewElement;
  readonly elements: WElement[] = [];
  private bindings: Binding[] = [];
  private watches: Watch[] = [];
  private userDriven = new WeakMap<WElement, Set<string>>();
  private offs: (() => void)[] = [];
  private tickTimer = 0;
  private tickQueued = 0;
  private closing = false;
  private disposed = false;

  constructor(
    readonly skin: WmpSkin,
    readonly node: WmsNode,
    readonly host: ViewHost,
  ) {
    this.rootDom = host.doc.createElement('div');
    this.rootDom.className = 'wmp-root';
    host.stage.appendChild(this.rootDom);

    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const rt = this;
    this.ctx = {
      res: skin.res,
      script: this.script,
      core: skin.core,
      player: skin.player,
      rootDom: this.rootDom,
      win: host.win,
      doc: host.doc,
      initializing: true,
      writeBack: (el, prop, value) => rt.writeBack(el, prop, value),
      isUserDriven: (el, prop) => !!rt.userDriven.get(el)?.has(prop),
      setUserDriven: (el, prop, on) => {
        let s = rt.userDriven.get(el);
        if (!s) rt.userDriven.set(el, (s = new Set()));
        if (on) s.add(prop);
        else s.delete(prop);
      },
      resizeWindow: (w, h) => host.setSize(Math.max(1, w), Math.max(1, h)),
      closeView: () => skin.schedule(() => rt.close()),
      minimize: () => host.minimize(),
      returnToMediaCenter: () => setTimeout(() => skin.opts.onReturnToDefault(), 0),
      showMenu: () => window.api.showContextMenu(host.target),
    };
    this.view = new ViewElement(this.ctx, node);
  }

  /** Builds the view, runs its scripts and onload. */
  load(): void {
    const { skin, host } = this;
    this.elements.push(this.view);
    this.buildChildren(this.view, this.node);

    // Scripts: one shared scope per view.
    const s = this.script;
    for (const [k, v] of Object.entries(WMP_LIBRARY_GLOBALS)) s.define(k, v);
    s.define('player', skin.player);
    s.define('theme', skin.themeFor(this));
    s.define('view', com(this.view));
    s.define('mediacenter', skin.mediacenter);
    // Outside an input handler `event` still exists: bindings read event.screenWidth / screenHeight.
    s.define('event', com({ screenWidth: screen.availWidth, screenHeight: screen.availHeight, x: 0, y: 0, keyCode: 0, button: 0, shiftKey: false, ctrlKey: false, altKey: false, returnValue: true, cancelBubble: false }));
    const ambient = new Set(['controls', 'settings', 'network', 'currentmedia', 'currentplaylist', 'closedcaption', 'playlistcollection', 'mediacollection', 'cdromcollection', 'dvd']);
    s.setFallback((name) => (ambient.has(name.toLowerCase()) ? (skin.player as unknown as Record<string, unknown>)[name] : undefined));
    s.define('ActiveXObject', function ActiveXObject() {
      throw new Error('ActiveX is not supported');
    });
    for (const el of this.elements) if (el.id && el !== this.view) s.define(el.id, com(el));
    if (this.view.id) s.define(this.view.id, com(this.view));
    s.load(this.scriptSources());
    s.errors.forEach((e) => skin.note(`script error: ${e}`));

    // Attributes, bindings, change handlers and built-in defaults.
    for (const el of this.elements) this.applyAttributes(el);

    // First render.
    this.ctx.initializing = false;
    for (const el of this.elements) {
      try {
        el.finishInit();
      } catch (err) {
        console.warn(`[wmp] init ${el.tag} failed`, err);
      }
    }
    this.evaluateBindings();
    for (const w of this.watches) w.last = safeGet(w.get);
    this.ctx.resizeWindow(this.view.width, this.view.height);
    // An invisible controller view shouldn't leave an empty button in the taskbar.
    if (host.isMain) host.setSkipTaskbar(this.view.width * this.view.height <= 4);

    // Window behaviour.
    host.shell.setHitTest((x, y) => this.hitTest(x, y));
    this.reaimMouse();
    host.shell.onMoved = host.isMain ? undefined : (x, y) => skin.saveViewPosition(this.view.id, x, y);
    this.listen(this.rootDom, 'mousedown', (e) => {
      if (e.button !== 0) return;
      const el = ownerElement(e.target);
      // Disabled elements take no input, so they drag like the background: skins use disabled
      // BUTTONs as pictures (Combat Flight Simulator 3's whole face, the US forces' shields).
      if (!el || !el.enabled || el.dragsWindow) host.shell.startDrag(e);
    });
    this.listen(host.win, 'keydown', (e) => {
      // WMP's onkeypress also sees non-character keys (arrows…), so both fire on keydown.
      this.view.fire('onkeydown', e);
      this.view.fire('onkeypress', e);
    });
    this.listen(host.win, 'keyup', (e) => this.view.fire('onkeyup', e));
    // focusObjectID: the element that has the keyboard first.
    const firstId = String(this.view.focusObjectID ?? '').toLowerCase();
    this.elements.find((el) => firstId && el !== this.view && el.id.toLowerCase() === firstId)?.setFocus();
    if (host.target) host.onClosedExternally = () => this.close(true);
    if (this.view.resizable && String(this.view.resizable) !== 'false') this.addResizeGrip();

    // Player events and live bindings.
    const core = skin.core;
    this.offs.push(
      core.onAny(() => {
        this.checkWatches();
        this.queueTick();
      }),
    );
    this.offs.push(
      core.on('state', () => {
        const st = wmpPlayState(core);
        this.firePlayerEvent('playstatechange', { NewState: st }, st);
      }),
    );
    this.offs.push(
      core.on('track', () => {
        const item = skin.player.currentMedia;
        this.firePlayerEvent('mediachange', { Item: item }, item);
        this.firePlayerEvent('currentitemchange', { pdispMedia: item }, item);
      }),
    );
    this.offs.push(
      core.on('opened', () => {
        this.firePlayerEvent('openstatechange', { NewState: 13 }, 13);
        const name = (skin.player.currentMedia as { name?: string } | null)?.name ?? '';
        this.firePlayerEvent('currentmediaitemavailable', { bstrItemName: name });
      }),
    );
    this.offs.push(core.on('mode', () => this.firePlayerEvent('modechange', {})));
    this.offs.push(core.on('error', () => this.firePlayerEvent('error', {})));
    this.tickTimer = window.setInterval(() => this.evaluateBindings(), 250);

    // Go: onload is where skins run their startup animations.
    this.view.fire('onload');
    this.evaluateBindings();
    // Extra windows start hidden so they never flash unstyled.
    if (!host.isMain) host.win.requestAnimationFrame(() => host.show());
  }

  private listen<K extends keyof HTMLElementEventMap & keyof WindowEventMap>(
    target: HTMLElement | Window,
    type: K,
    fn: (e: WindowEventMap[K]) => void,
    capture = false,
  ): void {
    target.addEventListener(type, fn as EventListener, capture);
    this.offs.push(() => target.removeEventListener(type, fn as EventListener, capture));
  }

  private createElement(node: WmsNode, parent: WElement): WElement {
    const t = node.tag;
    const ctx = this.ctx;
    if (parent instanceof ButtonGroupElement && /ELEMENT$/.test(t)) {
      const b = new GroupButtonElement(ctx, node, parent);
      b.group = parent;
      parent.buttons.push(b);
      return b;
    }
    switch (t) {
      case 'SUBVIEW':
        return new SubviewElement(ctx, node, parent);
      case 'BUTTONGROUP':
        return new ButtonGroupElement(ctx, node, parent);
      case 'CUSTOMSLIDER':
        return new CustomSliderElement(ctx, node, parent);
      case 'TEXT':
      case 'CURRENTPOSITIONTEXT':
      case 'DURATIONTEXT':
      case 'STATUSTEXT':
      case 'TRACKNAMETEXT':
        return new TextElement(ctx, node, parent);
      case 'VIDEO':
      case 'WMPVIDEO':
        return new VideoElement(ctx, node, parent);
      case 'EFFECTS':
      case 'WMPEFFECTS':
      case 'VISUALIZATION':
        return new EffectsElement(ctx, node, parent);
      case 'BARS':
        return new BarsElement(ctx, node, parent);
      case 'PLAYLIST':
      case 'ITEMSPLAYLIST':
      case 'DROPDOWNPLAYLIST':
        return new PlaylistElement(ctx, node, parent);
      case 'LISTBOX':
        return new ListBoxElement(ctx, node, parent);
      case 'EDITBOX':
        return new EditBoxElement(ctx, node, parent);
      case 'POPUP':
        return new PopupElement(ctx, node, parent);
      case 'EQUALIZERSETTINGS':
        return new EqualizerSettingsElement(ctx, node, parent);
      case 'PLAYER':
        return new PlayerElement(ctx, node, parent);
      case 'CONTROLS':
      case 'MEDIACENTER':
      case 'SETTINGS':
      case 'PLAYERSETTINGS':
      case 'NETWORK':
      case 'CURRENTPLAYLIST':
      case 'CURRENTMEDIA':
        return new NonVisualElement(ctx, node, parent);
      case 'AUTOMENU':
        return new ButtonElement(ctx, node, parent);
    }
    if (/BUTTON$/.test(t)) return new ButtonElement(ctx, node, parent);
    if (/SLIDER$|^PROGRESSBAR$/.test(t)) return new SliderElement(ctx, node, parent);
    if (/SETTINGS$/.test(t)) return new NonVisualElement(ctx, node, parent);
    this.skin.note(`unsupported element <${t}>`);
    return new GenericElement(ctx, node, parent);
  }

  private buildChildren(parent: WElement, node: WmsNode): void {
    for (const child of node.children) {
      if (child.tag === 'VIEW') continue;
      const el = this.createElement(child, parent);
      parent.children.push(el);
      this.elements.push(el);
      this.buildChildren(el, child);
    }
  }

  private scriptSources(): { name: string; code: string }[] {
    const { theme } = this.skin;
    const declared = theme.attrs.scriptfile || this.node.attrs.scriptfile;
    const files = [theme.attrs.scriptfile, this.node.attrs.scriptfile, declared ? undefined : theme.attrs[IMPLICIT_SCRIPT_ATTR]]
      .filter(Boolean)
      .flatMap((s) => s!.split(/[;,]/))
      .map((s) => s.trim())
      .filter(Boolean);
    const out: { name: string; code: string }[] = [];
    for (const f of [...new Set(files)]) {
      if (WMP_SHARED_LIBRARY.test(f)) continue; // provided natively (WMP_LIBRARY_GLOBALS)
      if (/^res:/i.test(f)) {
        this.skin.note(`built-in WMP script not available: ${f}`);
        continue;
      }
      const code = this.skin.res.text(f);
      if (code == null) this.skin.note(`missing script file: ${f}`);
      else out.push({ name: f, code });
    }
    return out;
  }

  /** Object whose properties a `<prop>_onchange` handler on this element watches (re-read each check). */
  private watchTarget(el: WElement): () => Record<string, unknown> | null {
    type Obj = Record<string, unknown>;
    const p = this.skin.player as unknown as Obj;
    switch (el.tag) {
      case 'PLAYER':
        return () => p;
      case 'CONTROLS':
        return () => p.controls as Obj;
      case 'SETTINGS':
      case 'PLAYERSETTINGS':
        return () => p.settings as Obj;
      case 'NETWORK':
        return () => p.network as Obj;
      case 'CURRENTPLAYLIST':
        return () => p.currentPlaylist as Obj;
      case 'CURRENTMEDIA':
        return () => p.currentMedia as Obj | null;
      case 'MEDIACENTER':
        return () => this.skin.mediacenter as Obj;
      default: {
        const own = com(el) as unknown as Obj;
        return () => own;
      }
    }
  }

  private applyAttributes(el: WElement): void {
    const attrs = el.node.attrs;
    for (const [name, raw] of Object.entries(attrs)) {
      if (name === 'id') continue;
      const change = ONCHANGE.exec(name);
      if (change) {
        el.handlers[name] = raw;
        const target = this.watchTarget(el);
        const prop = el.node.attrNames[name]?.slice(0, -'_onchange'.length) ?? change[1];
        this.watches.push({ el, handler: name, get: () => target()?.[prop], last: undefined });
        continue;
      }
      if (el instanceof PlayerElement) {
        el.handlers[name.replace(/^on/, '')] = raw;
        continue;
      }
      if (/^on/.test(name)) {
        el.handlers[name] = raw;
        continue;
      }
      if (el === this.view && name === 'scriptfile') continue;
      this.applyAttr(el, name, raw);
    }

    // Built-in behaviour of predefined elements, unless the skin overrides it.
    if (el instanceof ButtonElement || el instanceof GroupButtonElement) {
      const def = el.kind ? PREDEFINED[el.kind] : undefined;
      if (def) {
        if (def.enabled && !('enabled' in attrs)) this.applyAttr(el, 'enabled', def.enabled);
        if (def.down && !('down' in attrs)) this.applyAttr(el, 'down', def.down);
        if (def.sticky && !('sticky' in attrs)) el.sticky = true;
        if (!attrs.tooltip && !attrs.uptooltip) el.toolTip = def.tip;
      }
    }
    if (el instanceof TextElement && !('value' in attrs)) {
      if (el.tag === 'CURRENTPOSITIONTEXT') this.applyAttr(el, 'value', 'wmpprop:player.controls.currentPositionString');
      if (el.tag === 'DURATIONTEXT') this.applyAttr(el, 'value', 'wmpprop:player.currentMedia.durationString');
      if (el.tag === 'STATUSTEXT') this.applyAttr(el, 'value', 'wmpprop:player.status');
      if (el.tag === 'TRACKNAMETEXT') this.applyAttr(el, 'value', 'wmpprop:player.currentMedia.name');
    }
    if (el instanceof SliderElement) {
      if (/^(SEEK|PROGRESS)/.test(el.tag)) {
        if (!('value' in attrs)) this.applyAttr(el, 'value', 'wmpprop:player.controls.currentPosition');
        if (!('max' in attrs)) this.applyAttr(el, 'max', 'wmpprop:player.currentMedia.duration');
        if (!('enabled' in attrs)) this.applyAttr(el, 'enabled', 'wmpenabled:player.controls.currentPosition');
      } else if (el.tag === 'VOLUMESLIDER') {
        if (!('value' in attrs)) this.applyAttr(el, 'value', 'wmpprop:player.settings.volume');
        if (!('max' in attrs)) el.max = 100;
      } else if (el.tag === 'BALANCESLIDER') {
        if (!('value' in attrs)) this.applyAttr(el, 'value', 'wmpprop:player.settings.balance');
        if (!('min' in attrs)) el.min = -100;
        if (!('max' in attrs)) el.max = 100;
      }
    }
  }

  private applyAttr(el: WElement, name: string, raw: string): void {
    const target = com(el) as unknown as Record<string, unknown>;
    const prop = el.node.attrNames[name] ?? name;
    // A blank yes/no or number attribute leaves the default (Beck's shrinkToFit="" would
    // otherwise turn shrinking off and show a corner of the video).
    if (!raw.trim() && ['boolean', 'number'].includes(typeof target[prop])) return;
    const m = BINDING.exec(raw);
    if (m) {
      const kind = m[1].toLowerCase() === 'wmpprop' ? 'prop' : m[1].toLowerCase() === 'wmpenabled' ? 'enabled' : 'disabled';
      const b: Binding = { el, prop, expr: m[2].trim(), kind, last: Symbol('unset') };
      this.bindings.push(b);
      if (el instanceof SliderElement && name === 'value') el.bindingExpr = b.expr;
      this.evaluateBinding(b);
      return;
    }
    if (JSCRIPT.test(raw)) {
      try {
        target[prop] = this.script.evaluate(raw, elementScope(el));
      } catch (err) {
        console.warn(`[wmp] ${el.tag}.${name}: ${(err as Error).message}`);
      }
      return;
    }
    if (/image$/.test(name) && raw.trim() && !/^res:/i.test(raw) && !isDynamicImageName(raw) && !this.skin.res.image(raw)) {
      this.skin.note(`missing image: ${raw}`);
    }
    target[prop] = raw;
  }

  private evaluateBinding(b: Binding): void {
    if (this.ctx.isUserDriven(b.el, b.prop.toLowerCase())) return;
    let v: unknown;
    try {
      if (b.kind === 'prop') {
        v = this.script.evaluate(b.expr);
      } else {
        // A method name; skins also write it as a call (Plus! skins: "wmpenabled:player.controls.play();"),
        // which must not run: evaluated, it called play() whenever the bindings updated, undoing every pause.
        const ctl = /^player\.(controls|settings)\.(\w+)\s*(?:\(\s*\))?\s*;?$/i.exec(b.expr);
        v = ctl ? this.script.evaluate(`player.${ctl[1]}.isAvailable('${ctl[2]}')`) : !!this.script.evaluate(b.expr);
        if (b.kind === 'disabled') v = !v;
      }
    } catch {
      return; // e.g. player.currentMedia is null: keep the last value, like WMP
    }
    if (v === undefined || Object.is(v, b.last)) return;
    b.last = v;
    try {
      (com(b.el) as unknown as Record<string, unknown>)[b.prop] = v;
    } catch (err) {
      console.warn('[wmp] binding', b.expr, err);
    }
  }

  evaluateBindings(): void {
    if (this.disposed) return;
    for (const b of this.bindings) this.evaluateBinding(b);
    this.checkWatches();
  }

  /** Fires `<prop>_onchange` handlers whose property changed since the last check. */
  private checkWatches(): void {
    if (this.disposed || this.ctx.initializing) return;
    // A handler may change other watched properties; settle them, but never loop forever.
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (const w of this.watches) {
        const v = safeGet(w.get);
        if (Object.is(v, w.last)) continue;
        w.last = v;
        changed = true;
        w.el.fire(w.handler);
      }
      if (!changed) break;
    }
  }

  private queueTick(): void {
    if (this.tickQueued) return;
    this.tickQueued = window.setTimeout(() => {
      this.tickQueued = 0;
      this.evaluateBindings();
    }, 16);
  }

  private writeBack(el: WElement, prop: string, value: unknown): void {
    const b = this.bindings.find((x) => x.el === el && x.kind === 'prop' && x.prop.toLowerCase() === prop.toLowerCase());
    if (b) {
      this.script.assignTo(b.expr, value);
      b.last = value;
    }
    // value_onchange etc. should react to user input right away.
    this.checkWatches();
    this.queueTick();
  }

  private firePlayerEvent(name: string, args: Record<string, unknown>, comArg?: unknown): void {
    // Handler arguments are visible under any capitalisation (NewState / newState …).
    const ctx: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) {
      ctx[k] = v;
      ctx[k[0].toLowerCase() + k.slice(1)] = v;
    }
    for (const el of this.elements) {
      if (el instanceof PlayerElement) {
        const code = el.handlers[name];
        if (code) this.script.run(code, ctx, elementScope(el));
      }
    }
    const comName = {
      playstatechange: 'PlayStateChange', openstatechange: 'OpenStateChange', mediachange: 'MediaChange',
      currentitemchange: 'CurrentItemChange', modechange: 'ModeChange', error: 'Error',
    }[name];
    if (comName) this.script.fireComEvent('player', comName, comArg);
  }

  /** Redraws every element (e.g. after a dynamic image such as album art changed). */
  invalidateAll(): void {
    for (const el of this.elements) el.invalidate();
  }

  /** Fires a handler on every element of a given type (e.g. VIDEO onvideostart). */
  fireAll(type: abstract new (...a: never[]) => WElement, handler: string): void {
    for (const el of this.elements) if (el instanceof type) el.fire(handler);
  }

  hitTest(x: number, y: number): boolean {
    return !!this.paintedAt(x, y);
  }

  /** The topmost node painted at a point (transparent pixels don't count); null where the window is see-through. */
  private paintedAt(x: number, y: number): Element | null {
    for (const n of this.host.doc.elementsFromPoint(x, y)) {
      if (n === this.rootDom || !this.rootDom.contains(n)) continue;
      if (n.classList.contains('wmp-resize-grip')) return n;
      if (this.hiddenAt(n, x, y)) continue;
      if (n.tagName === 'CANVAS' && canvasPixels.has(n as HTMLCanvasElement)) {
        if (alphaAt(n as HTMLCanvasElement, x, y) > 0) return n;
        continue;
      }
      if (n.closest('.wmp-solid, .wmp-fallback-btn')) return n;
      if (n.closest('.wmp-text') && n.textContent?.trim()) return n;
    }
    return null;
  }

  /**
   * Whether an ancestor hides the node at this point: one faded out completely (alphaBlend 0;
   * Bionic Dot fades its visualization in over the pause button) or one whose region mask
   * clips it there (the page's hit testing ignores CSS masks).
   */
  private hiddenAt(n: Element, x: number, y: number): boolean {
    const win = this.host.doc.defaultView;
    for (let e: Element | null = n; e && e !== this.rootDom; e = e.parentElement) {
      if (win && win.getComputedStyle(e).opacity === '0') return true;
      const r = regionMasks.get(e);
      if (!r) continue;
      const box = e.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const mx = Math.floor(((x - box.left) * r.w) / box.width);
      const my = Math.floor(((y - box.top) * r.h) / box.height);
      if (mx < 0 || my < 0 || mx >= r.w || my >= r.h || !r.mask[my * r.w + mx]) return true;
    }
    return false;
  }

  /**
   * WMP sends mouse input to the topmost element painted at the point; the page sends it to the
   * topmost box. A subview whose picture has a see-through hole (Gold's body over its button
   * drawer, zIndex -1) would take every press meant for the buttons showing through. Mouse events
   * are re-aimed at what paintedAt() finds.
   */
  private reaimMouse(): void {
    const synthetic = new WeakSet<Event>();
    let hovered: Element | null = null;
    const leaveHovered = (e: MouseEvent) => {
      if (!hovered) return;
      const ev = new MouseEvent('mouseleave', e);
      synthetic.add(ev);
      hovered.dispatchEvent(ev);
      hovered = null;
    };
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'mousemove'] as const) {
      this.listen(
        this.rootDom,
        type,
        (e) => {
          if (synthetic.has(e)) return;
          const target = e.target as Element;
          const to = this.paintedAt(e.clientX, e.clientY);
          // Nothing painted (the window lets it through), or the target is the painted node or inside it.
          if (!to || to === target || to.contains(target)) {
            if (type === 'mousemove') leaveHovered(e);
            return;
          }
          e.stopPropagation();
          const ev = new MouseEvent(type, e);
          synthetic.add(ev);
          if (type === 'mousemove') {
            // The real pointer never enters the element below, so it gets no mouseleave either.
            const owner = ownerElement(to)?.dom ?? to;
            if (owner !== hovered) {
              leaveHovered(e);
              hovered = owner;
            }
          }
          if (!to.dispatchEvent(ev)) e.preventDefault();
        },
        true,
      );
    }
  }

  /** Bottom-right grip for resizable views (frameless transparent windows can't use OS resizing). */
  private addResizeGrip(): void {
    const grip = this.host.doc.createElement('div');
    grip.className = 'wmp-resize-grip';
    this.rootDom.appendChild(grip);
    const view = this.view;
    const keepGrip = () => {
      grip.style.left = `${view.width - 14}px`;
      grip.style.top = `${view.height - 14}px`;
    };
    keepGrip();
    grip.style.right = 'auto';
    grip.style.bottom = 'auto';
    this.listen(grip, 'mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      const release = this.host.shell.capture();
      const sx = e.screenX;
      const sy = e.screenY;
      const w0 = view.width;
      const h0 = view.height;
      const minW = Number(view.minWidth) || 50;
      const minH = Number(view.minHeight) || 50;
      const win = this.host.win;
      let raf = 0;
      let next: [number, number] | null = null;
      const move = (ev: MouseEvent) => {
        next = [Math.max(minW, w0 + ev.screenX - sx), Math.max(minH, h0 + ev.screenY - sy)];
        if (!raf) {
          raf = win.requestAnimationFrame(() => {
            raf = 0;
            if (!next) return;
            // Grow the window first so the reflowed content is never clipped.
            this.host.setSize(next[0], next[1]);
            view.width = next[0];
            view.height = next[1];
            keepGrip();
          });
        }
      };
      const up = () => {
        release();
        win.removeEventListener('mousemove', move);
        win.removeEventListener('mouseup', up);
      };
      win.addEventListener('mousemove', move);
      win.addEventListener('mouseup', up);
    });
  }

  /** Closes this view (script view.close(), theme.closeView, or the user closing its window). */
  close(byUser = false): void {
    if (this.closing || this.disposed) return;
    this.closing = true;
    this.view.fire('onclose');
    this.dispose(!byUser && this.host.isMain);
    this.skin.viewClosed(this);
  }

  /** Tears the view down. `keepHost` leaves its window open (view switch / main window). */
  dispose(keepHost = false): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offs.forEach((off) => off());
    clearInterval(this.tickTimer);
    clearTimeout(this.tickQueued);
    this.view.destroy();
    this.rootDom.remove();
    if (!keepHost) this.host.dispose();
  }
}

function safeGet(get: () => unknown): unknown {
  try {
    return get();
  } catch {
    return undefined;
  }
}
