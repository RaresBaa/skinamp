// Runtime for imported Winamp 3 / 5 modern skins (.wal).
//
// The .wal importer (src/renderer/skins/import/wal.ts) writes an html-engine .skinamp package:
// index.html, config.js (window.WAL: the skin's XML with includes expanded, its bitmaps, fonts
// and colours, see wal/config.ts), the compiled .maki scripts, and this file, bundled. It runs
// inside the native skin sandbox and reaches the player only through the skinamp SDK.
//
// At start it builds every <container> (a window) with its <layout>s from the XML: groups are
// instantiated from their <groupdef>s, XUI tags (<Wasabi:StandardFrame:Status …>) from the
// groupdef that declares them, and each <script> gets a MAKI interpreter (wal/makiVm.ts) whose
// System object knows the group it belongs to. Then the scripts' System.onScriptLoaded run,
// the windows open, and player changes flow to the objects (texts, sliders, buttons) and to the
// scripts as System events (onPlay, onTitleChange, onVolumeChanged…). Behaviour follows Winamp's
// skinning documentation and Webamp's modern-skin engine (MIT) where the documentation is thin.
import type { WalNode } from './wal/config';
import { addStyles, bool, cfg, dispatch, groupdefs, instances, num, preloadImages, scripts, sk, state, uiHooks, warnOnce, xuitags } from './wal/ctx';
import {
  AlbumArt, AnimatedLayer, Button, Edit, GEOMETRY_ATTRS, Grid, Group, GuiObj, Layer, Layout, LayoutStatus, NStatesButton, installHitTest,
  MenuObj, Placeholder, ProgressGrid, Rect, Slider, Status, Text, ToggleButton, onFontsLoaded, type Ctor,
} from './wal/gui';
import {
  ColorThemeList, ComponentBucket, TitleBox, ComponentHolder, EqVis, FallbackFrame, PlaylistView, Vis, buckets, componentKind, hintTexts, isFallbackFrame, styleTextButton,
} from './wal/components';
import { classChain, classDef, parseMaki, type MakiClassDef } from './wal/makiParser';
import { ScriptInstance, type MakiHost } from './wal/makiVm';
import {
  Application, BitList, Config, FileObj, List, MakiMap, PlDir, PlEdit, PopupMenu, Region, SystemObj, Timer, WinampConfig, XmlDoc,
  cfgAttrib, configAttributes, eqToMaki, hooks, makiToEq, trackInput,
} from './wal/system';
import { Container, containers, docs, loadSaved, onEveryDoc, setLayoutHiddenHook, setLayoutShownHook, setMain, setScale } from './wal/windows';
import { openMenu } from './wal/menus';
import { installKeys } from './wal/keys';
import { currentTheme, selectTheme, setOnThemeApplied, setupColorThemes, themeNames } from './wal/gamma';
import { findContainer, videoContainer } from './wal/actions';

// ───────────── the script host ─────────────

const singletons = new Map<string, object>();
function singleton(name: string): object | null {
  let o = singletons.get(name);
  if (!o) {
    const make: Record<string, () => object> = {
      config: () => new Config(), winampconfig: () => new WinampConfig(), application: () => new Application(),
      pldir: () => new PlDir(), pledit: () => new PlEdit(),
    };
    o = make[name]?.();
    if (!o) return null;
    singletons.set(name, o);
  }
  return o;
}

const host: MakiHost = {
  call(obj, name, args, cls) {
    const fn = (obj as Record<string, unknown>)[`m_${name}`];
    if (typeof fn === 'function') return (fn as (...a: unknown[]) => unknown).apply(obj, args);
    // A script calling one of its own events (System.onSetXuiParam(…)) runs that event's bindings.
    if (name.startsWith('on')) return dispatch(obj, name, args);
    const owner = (obj as { makiClass?: string }).makiClass ?? cls?.name ?? 'object';
    warnOnce(`${owner}.${name}() is not supported`);
    return undefined;
  },
  create(cls: MakiClassDef | undefined) {
    const chain = classChain(cls).map((n) => n.toLowerCase());
    const make: Record<string, () => object> = {
      timer: () => new Timer(), list: () => new List(), bitlist: () => new BitList(), map: () => new MakiMap(),
      popupmenu: () => new PopupMenu(), region: () => new Region(), file: () => new FileObj(), xmldoc: () => new XmlDoc(),
      config: () => singleton('config')!, winampconfig: () => singleton('winampconfig')!, application: () => singleton('application')!,
      pledit: () => singleton('pledit')!, pldir: () => singleton('pldir')!,
    };
    for (const n of chain) if (make[n]) return make[n]();
    return null;
  },
  destroy(obj) {
    (obj as { destroy?: () => void }).destroy?.();
  },
  warn: (msg) => warnOnce(msg),
};

/** The System object of each running script. */
const systems = new Map<ScriptInstance, SystemObj>();

/** Sends a System event (onPlay, onTitleChange…) to every script. */
function systemEvent(event: string, args: unknown[] = []): void {
  for (const inst of instances.slice()) {
    if (!inst.listens(event)) continue;
    const sys = systems.get(inst);
    if (sys) inst.dispatch(sys, event, args);
  }
}

// ───────────── building objects from XML ─────────────

/** Work done once a tree is built: scripts start, XUI parameters arrive (in creation order). */
type Job = () => void;

const TAGS: Record<string, Ctor> = {
  layer: Layer, button: Button, togglebutton: ToggleButton, nstatesbutton: NStatesButton, text: Text, songticker: Text,
  slider: Slider, animatedlayer: AnimatedLayer, status: Status, vis: Vis, eqvis: EqVis, albumart: AlbumArt, grid: Grid,
  progressgrid: ProgressGrid, rect: Rect, edit: Edit, layoutstatus: LayoutStatus, playlisteditor: PlaylistView,
  'wasabi:text': Text, menu: MenuObj,
};
const HOLDERS = new Set(['component', 'windowholder']);
const GROUPISH = new Set(['groupxfade', 'frame', 'wasabi:frame', 'grouplist', 'cfggroup', 'tabsheet', 'wasabi:tabsheet', 'mousetrap']);
/** Elements that aren't objects in a layout. */
const NOT_OBJECTS = new Set(['groupdef', 'gammaset', 'gammagroup', 'accelerators', 'accelerator', 'skininfo', 'container', 'syscmds', 'snappoint', 'elements', 'cursor', 'elementalias']);

const allObjects = new Set<GuiObj>();

function registerDefs(nodes: WalNode[]): void {
  for (const n of nodes) {
    if (n.t === 'groupdef' && n.a.id) {
      groupdefs.set(n.a.id.toLowerCase(), n);
      if (n.a.xuitag) xuitags.set(n.a.xuitag.toLowerCase(), n.a.id.toLowerCase());
    }
    if (n.c && n.t !== 'groupdef') registerDefs(n.c);
  }
}

function newObject(tag: string, node: WalNode, jobs: Job[]): GuiObj | null {
  if (tag === 'group' || tag === 'guiobject') {
    const g = new Group();
    fillGroup(g, node.a.id ?? '', jobs);
    return g;
  }
  const xui = xuitags.get(tag);
  if (xui) {
    const g = new Group();
    fillGroup(g, xui, jobs);
    // The element's own attributes go to the group's scripts as XUI parameters (after they load).
    const params = Object.entries(node.a).filter(([k]) => !GEOMETRY_ATTRS.has(k));
    if (params.length) jobs.push(() => sendXuiParams(g, params));
    return g;
  }
  if (isFallbackFrame(tag)) {
    const f = new FallbackFrame(tag, titleFallback, () => {
      const b = new Button();
      styleTextButton(b, '×');
      return b;
    });
    const params = Object.entries(node.a).filter(([k]) => !GEOMETRY_ATTRS.has(k));
    jobs.push(() => {
      for (const [k, v] of params) {
        if (k === 'content') {
          const inner: Job[] = [];
          const content = new Group();
          fillGroup(content, v, inner);
          allObjects.add(content);
          f.setContent(content);
          markLive(content);
          runJobs(inner);
        } else if (k === 'shade') f.shade(v);
      }
    });
    return f;
  }
  if (HOLDERS.has(tag)) return new ComponentHolder();
  if (tag === 'componentbucket') return new ComponentBucket(bucketGroup);
  if (tag === 'colorthemes:list') return new ColorThemeList(themeNames, currentTheme, selectTheme);
  if (tag === 'colorthemes:mgr') return new Placeholder();
  const C = TAGS[tag];
  if (C) return new C();
  if (GROUPISH.has(tag)) return new Placeholder();
  if (tag === 'wasabi:titlebar') return titleFallback();
  if (tag === 'wasabi:titlebox') {
    const caption = new Text();
    for (const [k, v] of Object.entries({ default: node.a.title ?? '', align: 'left', color: '220,220,220', font: 'Arial', fontsize: '11' })) caption.setXml(k, v);
    const box = new TitleBox(caption);
    if (node.a.content) {
      const id = node.a.content;
      jobs.push(() => {
        const inner: Job[] = [];
        const content = new Group();
        fillGroup(content, id, inner);
        allObjects.add(content);
        box.setContent(content);
        markLive(content);
        runJobs(inner);
      });
    }
    return box;
  }
  if (tag === 'wasabi:button') {
    const b = new Button();
    // Winamp draws it as a framed button; image= is only a label centred on it.
    b.wholeRect = true;
    queueMicrotask(() => styleTextButton(b, node.a.text ?? ''));
    return b;
  }
  warnOnce(`<${tag}> is not supported; left empty`);
  return new Placeholder();
}

/** Without the skin's own Wasabi:TitleBar, the container's name in plain text. */
function titleFallback(): GuiObj {
  const t = new Text();
  t.setXml('default', ':componentname');
  t.setXml('align', 'center');
  t.setXml('color', '230,230,230');
  t.setXml('font', 'Arial');
  t.setXml('fontsize', '13');
  t.setXml('bold', '1');
  return t;
}

/** Builds one XML element (and its children) into `parent`. */
function build(node: WalNode, parent: Group, jobs: Job[]): GuiObj | null {
  const tag = node.t;
  if (NOT_OBJECTS.has(tag)) return null;
  if (tag === 'script') {
    loadScript(node, parent, jobs);
    return null;
  }
  if (tag === 'scripts') {
    for (const c of node.c ?? []) build(c, parent, jobs);
    return null;
  }
  if (tag === 'hideobject') {
    const o = node.a.target ? parent.find(node.a.target) : null;
    o?.setVisible(false);
    return null;
  }
  if (tag === 'sendparams') {
    // group="…": the targets are inside that group.
    const scope = node.a.group ? parent.find(node.a.group) : parent;
    if (!(scope instanceof Group)) return null;
    for (const id of (node.a.target ?? '').split(';')) {
      const o = id ? scope.find(id) : null;
      if (!o) continue;
      for (const [k, v] of Object.entries(node.a)) if (k !== 'target' && k !== 'group') o.m_setxmlparam(k, v);
    }
    return null;
  }
  // A group's own scripts start (and an XUI element's parameters arrive) as soon as it is built
  // and placed, as in Winamp: the layout's next elements may already refer to what they made.
  const own: Job[] = [];
  const obj = newObject(tag, node, own);
  if (!obj) return null;
  // A <group>'s id names its groupdef; instance_id (if any) is the object's id.
  const attrs = { ...node.a };
  if (tag === 'group' && (attrs.instance_id || attrs.instanceid)) attrs.id = attrs.instance_id || attrs.instanceid;
  for (const [k, v] of Object.entries(attrs)) obj.setXml(k, v);
  parent.add(obj);
  allObjects.add(obj);
  if (obj instanceof ComponentHolder) obj.fill();
  if (tag === 'songticker') {
    obj.setXml('display', 'songtitle');
    obj.setXml('ticker', '1');
  }
  bindObject(obj);
  if (node.c && obj instanceof Group) for (const c of node.c) build(c, obj, own);
  // Inside a group that isn't in its layout yet: wait for it (scripts look for their layout).
  if (obj.layout()) runJobs(own);
  else jobs.push(...own);
  return obj;
}

/** Instantiates a <groupdef> into `g` (its inherit_group first). */
function fillGroup(g: Group, id: string, jobs: Job[], depth = 0): void {
  const def = groupdefs.get(id.toLowerCase());
  if (!def) {
    warnOnce(`group "${id}" is not defined in this skin`);
    return;
  }
  if (depth > 12) return;
  if (def.a.inherit_group) fillGroup(g, def.a.inherit_group, jobs, depth + 1);
  // The groupdef's attributes (geometry included) are the group's defaults; the <group>
  // element's own attributes, applied after, override them.
  for (const [k, v] of Object.entries(def.a)) {
    if (k === 'id' || k === 'xuitag' || k === 'inherit_group' || k === 'name') continue;
    g.setXml(k, v);
  }
  for (const c of def.c ?? []) build(c, g, jobs);
}

function sendXuiParams(g: Group, params: [string, string][]): void {
  for (const inst of instances.slice()) {
    const sys = systems.get(inst);
    if (!sys || sys.group !== g) continue;
    for (const [k, v] of params) inst.dispatch(sys, 'onsetxuiparam', [k, v]);
  }
  // embed_xui="id": the element's parameters also go to that object (a title's text, colour…).
  const embed = g.a.embed_xui ? g.find(g.a.embed_xui) : null;
  if (embed) for (const [k, v] of params) embed.m_setxmlparam(k, v);
  // Groups without a script that handles a parameter: set it on the group itself.
  for (const [k, v] of params) if (k === 'content' && !g.children.length) {
    const jobs: Job[] = [];
    const content = new Group();
    fillGroup(content, v, jobs);
    content.setXml('w', '0');
    content.setXml('h', '0');
    content.setXml('relatw', '1');
    content.setXml('relath', '1');
    g.add(content);
    runJobs(jobs);
  }
}

function loadScript(node: WalNode, owner: Group | null, jobs: Job[]): void {
  const file = node.a.file ?? '';
  const parsed = scripts.get(file.toLowerCase());
  if (!parsed) {
    warnOnce(`script ${file} could not be loaded`);
    return;
  }
  const inst = new ScriptInstance(parsed, host, `${file}${node.a.id ? ` (${node.a.id})` : ''}`);
  const sys = new SystemObj(owner, node.a.param ?? '');
  // Predeclared objects: the script's System, and the Config / WinampConfig / PlDir singletons.
  parsed.variables.forEach((v, i) => {
    if (!v.system) return;
    const cls = (classDef(parsed.classes[v.classIndex ?? -1])?.name ?? '').toLowerCase();
    inst.vars[i].v = cls === 'system' ? sys : singleton(cls);
  });
  inst.vars[0].v ??= sys;
  instances.push(inst);
  systems.set(inst, sys);
  jobs.push(() => inst.dispatch(sys, 'onscriptloaded', []));
}

function runJobs(jobs: Job[]): void {
  for (const j of jobs) {
    try {
      j();
    } catch (err) {
      console.error('[wal]', err);
    }
  }
}

/** An item of a component bucket: an instance of a groupdef, with its scripts running. */
function bucketGroup(id: string): Group | null {
  if (!groupdefs.has(id.toLowerCase())) return null;
  const jobs: Job[] = [];
  const g = new Group();
  g.id = id;
  fillGroup(g, id, jobs);
  allObjects.add(g);
  bindObject(g);
  markLive(g);
  queueMicrotask(() => runJobs(jobs));
  return g;
}

/** Groupdef ids of a window type (a component bucket's wndtype), in the skin's order. */
function groupdefsOfType(type: string): string[] {
  const t = type.toLowerCase();
  return [...groupdefs.entries()].filter(([, n]) => (n.a.windowtype ?? '').toLowerCase() === t).map(([id]) => n2id(id));
}
const n2id = (id: string) => groupdefs.get(id)?.a.id ?? id;

/** CB_PREV / CB_NEXT…: the bucket the button names (cbtarget), else the one in its layout. */
function bucketAction(action: string, from: GuiObj | null): void {
  const lay = from?.layout();
  const want = (from?.a.cbtarget ?? '').toLowerCase();
  const inLay = buckets.filter((b) => b.layout() === lay);
  const b = (want && buckets.find((x) => x.id.toLowerCase() === want)) || inLay[0] || buckets.find((x) => x.layout()?.container?.visible) || buckets[0];
  if (!b) return;
  if (action === 'CB_PREV') b.scrollBy(-1);
  else if (action === 'CB_NEXT') b.scrollBy(1);
  else if (action === 'CB_PREVPAGE') b.scrollPage(-1);
  else b.scrollPage(1);
}

/** System.newGroup(id): a group not yet in a layout (its script calls init(parent) on it). */
hooks.newGroup = (id: string) => {
  if (!groupdefs.has(String(id).toLowerCase())) return null;
  const jobs: Job[] = [];
  const g = new Group();
  g.id = String(id);
  fillGroup(g, String(id), jobs);
  allObjects.add(g);
  bindObject(g);
  g.live = true;
  // Its scripts start once it is placed somewhere (init), as in Winamp.
  const run = () => runJobs(jobs);
  const init = g.m_init.bind(g);
  g.m_init = (parent: Group) => {
    init(parent);
    markLive(g);
    run();
  };
  return g;
};

function markLive(o: GuiObj): void {
  o.live = true;
  if (o instanceof Group) o.children.forEach(markLive);
}

// ───────────── player bindings ─────────────

const SLIDER_RANGE: Record<string, [number, number]> = { eq_band: [-127, 127], eq_preamp: [-127, 127], pan: [-127, 127] };

/** Connects an object's XML action / cfgattrib to the player. */
function bindObject(o: GuiObj): void {
  if (o instanceof Slider) {
    const action = (o.a.action ?? '').toLowerCase();
    const range = SLIDER_RANGE[action];
    if (range && o.a.low == null && o.a.high == null) {
      o.low = range[0];
      o.high = range[1];
    }
    const band = Math.max(1, Math.min(10, num(o.a.param, 1))) - 1;
    const frac = (v: number) => (o.high === o.low ? 0 : (v - o.low) / (o.high - o.low));
    switch (action) {
      case 'seek':
        o.onUser = (v, final) => {
          const s = state();
          if (final && s?.duration) sk.player.seek(frac(v) * s.duration);
        };
        break;
      case 'volume':
        o.onUser = (v) => sk.player.setVolume(Math.max(0, Math.min(1, frac(v))));
        break;
      case 'pan':
        o.onUser = (v) => sk.player.setBalance(Math.max(-1, Math.min(1, frac(v) * 2 - 1)));
        break;
      case 'eq_band':
        o.onUser = (v) => sk.player.setEqGain(band, makiToEq(frac(v) * 254 - 127));
        break;
      case 'eq_preamp':
        o.onUser = (v) => sk.player.setEqPreamp(makiToEq(frac(v) * 254 - 127));
        break;
    }
    if (o.a.cfgattrib) {
      const attr = cfgAttrib(o.a.cfgattrib);
      if (attr) {
        o.onUser = (v, final) => final && attr.set(String(v));
        o.setFromPlayer(num(attr.get()));
      }
    }
  } else if (o instanceof ToggleButton && o.a.cfgattrib) {
    const attr = cfgAttrib(o.a.cfgattrib);
    if (attr) {
      o.setActivated(attr.get() !== '0' && attr.get() !== '', false);
      o.onToggle = (on) => attr.set(on ? '1' : '0');
    }
  }
}

/** Player state → objects. */
function updateObjects(): void {
  const s = state();
  if (!s) return;
  for (const o of allObjects) {
    if (o instanceof Text) {
      if (o.a.display || o.text.startsWith(':')) o.update();
    } else if (o instanceof Slider) {
      const action = (o.a.action ?? '').toLowerCase();
      const span = o.high - o.low;
      const put = (f: number) => o.setFromPlayer(o.low + f * span);
      if (action === 'seek') put(s.duration ? s.position / s.duration : 0);
      else if (action === 'volume') put(s.volume);
      else if (action === 'pan') put((s.balance + 1) / 2);
      else if (action === 'eq_band') put((eqToMaki(s.eq.gains[Math.max(1, Math.min(10, num(o.a.param, 1))) - 1] ?? 0) + 127) / 254);
      else if (action === 'eq_preamp') put((eqToMaki(s.eq.preamp) + 127) / 254);
    } else if (o instanceof Status) o.draw();
    else if (o instanceof AlbumArt) o.update();
    else if (o instanceof ProgressGrid) o.update();
    else if (o instanceof ComponentHolder) o.update();
    else if (o instanceof EqVis) o.draw();
    else if (o instanceof Button && (o.a.action ?? '').toUpperCase() === 'EQ_TOGGLE') o.setActivated(s.eq.enabled, false);
    if (o instanceof ToggleButton && o.a.cfgattrib) {
      const attr = cfgAttrib(o.a.cfgattrib);
      if (attr) o.setActivated(attr.get() !== '0' && attr.get() !== '', false);
    }
  }
}

let prev: ReturnType<typeof state> = null;
/** The video window when a picture starting opened it (it closes with the picture). */
let autoVideo: ReturnType<typeof videoContainer> | null = null;
function onState(): void {
  const s = state();
  if (!s) return;
  const p = prev;
  prev = JSON.parse(JSON.stringify({ ...s, track: s.track ? { ...s.track, cover: undefined } : null, playlist: [] }));
  updateObjects();
  if (!p) return;
  const playing = (x: typeof s) => x.playState === 'playing' || x.playState === 'buffering';
  if (playing(s) && !playing(p)) systemEvent(p.playState === 'paused' ? 'onresume' : 'onplay');
  else if (s.playState === 'paused' && p.playState !== 'paused') systemEvent('onpause');
  else if ((s.playState === 'stopped' || s.playState === 'ended') && s.playState !== p.playState) systemEvent('onstop');
  if (s.track?.url !== p.track?.url || s.track?.title !== p.track?.title) {
    const t = s.track;
    systemEvent('ontitlechange', [t ? [t.artist, t.title].filter(Boolean).join(' - ') : '']);
    systemEvent('oninfochange', [t ? [t.bitrate ? `${t.bitrate}kbps` : '', t.sampleRate ? `${Math.round(t.sampleRate / 1000)}khz` : ''].filter(Boolean).join(' ') : '']);
  }
  // A video starting opens the skin's video window, as Winamp does; when the picture goes
  // (an ad before an audio-only YouTube Music song, the next track), a window opened that way
  // closes again. One the user opened or left open stays.
  if (s.video && !p.video) {
    const c = videoContainer();
    if (c && !c.visible) {
      c.show();
      autoVideo = c;
    }
  } else if (!s.video && p.video && autoVideo) {
    if (autoVideo.visible) autoVideo.hide();
    autoVideo = null;
  }
  if (s.volume !== p.volume) systemEvent('onvolumechanged', [Math.round(s.volume * 255)]);
  if (s.eq.enabled !== p.eq.enabled) systemEvent('oneqchanged', [s.eq.enabled ? 1 : 0]);
  if (s.eq.preamp !== p.eq.preamp) systemEvent('oneqpreampchanged', [eqToMaki(s.eq.preamp)]);
  s.eq.gains.forEach((g, i) => {
    if (g !== p.eq.gains[i]) systemEvent('oneqbandchanged', [i, eqToMaki(g)]);
  });
  if (s.shuffle !== p.shuffle || s.repeat !== p.repeat || s.repeatOne !== p.repeatOne) {
    for (const a of configAttributes) if (/^(shuffle|repeat)$/i.test(a.name)) a.changed();
  }
}

// ───────────── start ─────────────

/** A file of the package (XHR: also works where the package is served as plain files). */
function readFile(url: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.responseType = 'arraybuffer';
    x.onload = () => (x.response ? resolve(new Uint8Array(x.response as ArrayBuffer)) : reject(new Error('empty')));
    x.onerror = () => reject(new Error('not found'));
    x.send();
  });
}

async function loadScripts(): Promise<void> {
  await Promise.all(
    Object.entries(cfg.scripts).map(async ([key, url]) => {
      try {
        const bytes = await readFile(url);
        scripts.set(key.toLowerCase(), parseMaki(bytes));
      } catch (err) {
        warnOnce(`could not read script ${key}: ${(err as Error).message}`);
      }
    }),
  );
}

function buildContainers(): Job[] {
  const jobs: Job[] = [];
  /** <script>s, also inside <scripts>. */
  const scriptsIn = (nodes: WalNode[]): WalNode[] => nodes.flatMap((n) => (n.t === 'script' ? [n] : n.t === 'scripts' ? scriptsIn(n.c ?? []) : []));
  // Scripts outside any container (in skin.xml itself) belong to no group.
  for (const n of scriptsIn(cfg.root)) loadScript(n, null, jobs);
  for (const n of cfg.root) {
    if (n.t !== 'container') continue;
    const c = new Container(n);
    if (bool(n.a.dynamic)) c.dynamic = true;
    for (const s of scriptsIn(n.c ?? [])) loadScript(s, null, jobs);
    for (const ln of n.c ?? []) {
      if (ln.t !== 'layout') continue;
      const l = new Layout();
      c.addLayout(l);
      const attrs = { ...ln.a };
      for (const [k, v] of Object.entries(attrs)) l.setXml(k, v);
      l.relayout();
      allObjects.add(l);
      for (const ch of ln.c ?? []) build(ch, l, jobs);
      l.relayout();
    }
  }
  return jobs;
}

function pickMain(): Container | null {
  return containers.find((c) => c.id.toLowerCase() === 'main') ?? containers.find((c) => bool(c.node.a.default_visible, true) && c.layouts.length) ?? containers[0] ?? null;
}

async function start(): Promise<void> {
  addStyles();
  onEveryDoc(trackInput);
  onEveryDoc(installHitTest);
  onEveryDoc(installKeys);
  await Promise.all([loadScripts(), preloadImages()]);
  // Stored values (scripts' private settings, window places) arrive with the first player state.
  await firstState();
  loadSaved();
  registerDefs(cfg.root);
  setOnThemeApplied(() => allObjects.forEach((o) => o.draw()));
  setupColorThemes();
  uiHooks.openMenu = openMenu;
  uiHooks.setScale = setScale;
  uiHooks.bucketAction = bucketAction;
  hintTexts.add(() => {
    for (const o of allObjects) if (o instanceof Text && (o.a.display ?? '').toLowerCase() === 'componentbucket') o.update();
  });
  const jobs = buildContainers();
  for (const b of buckets) b.fill(groupdefsOfType);
  const main = pickMain();
  setMain(main);
  if (!main) {
    // ClassicPro skins build their windows with the ClassicPro plugin's engine
    // (@COLORTHEMESPATH@/../../Plugins/classicPro/engine/load.xml), which isn't in the skin file.
    const plugin = cfg.missingIncludes?.map((p) => /plugins[\\/]+([^\\/]+)/i.exec(p)?.[1]).find(Boolean);
    document.body.textContent = plugin
      ? `This skin needs Winamp's ${/^classicpro$/i.test(plugin) ? 'ClassicPro' : plugin} plugin, which isn't part of the skin file, so it has no windows of its own.`
      : 'This skin has no windows.';
    return;
  }
  for (const o of allObjects) markLive(o);
  // A layout coming on screen: its objects' scripts hear onResize (they place things then).
  setLayoutShownHook((l) => {
    const walk = (o: GuiObj) => {
      dispatch(o, 'onresize', [o.L, o.T, o.W, o.H]);
      if (o instanceof Group) o.children.forEach(walk);
    };
    walk(l);
    // …and System.onShowLayout: EMP only knows which layout is current from it, and its
    // play / pause button does nothing until then.
    systemEvent('onshowlayout', [l]);
  });
  setLayoutHiddenHook((l) => systemEvent('onhidelayout', [l]));
  runJobs(jobs);
  updateObjects();
  for (const c of containers) c.start();
  // Text sizes measured before the skin's fonts loaded are redone with them.
  onFontsLoaded(() => allObjects.forEach((o) => o instanceof Text && o.draw()));
  // Ctrl+B (YouTube Music in the skin): the skin's Media Library window, when it has one.
  const ml = findContainer('ml');
  if (ml && sk.library?.onToggle) sk.library.onToggle(() => ml.toggle());
  // Right-click → Video window / MilkDrop: the skin's own windows, else the player's plain ones.
  sk.video?.onToggle?.(() => {
    autoVideo = null;
    const c = videoContainer();
    if (c) c.toggle();
    else sk.video.toggleWindow();
  });
  sk.milkdrop?.onToggle?.(() => {
    const c = findContainer('avs');
    if (c) c.toggle();
    else sk.milkdrop.toggleWindow();
  });
  sk.on('state', onState);
  onState();
  window.addEventListener('pagehide', () => systemEvent('onscriptunloading'));
  // Test harness: ?waldump=<container id> prints that container's object tree.
  const dump = new URLSearchParams(location.search).get('waldump');
  if (dump != null) setTimeout(() => console.log(dumpTree(dump)), 800);
  void docs;
}

function dumpTree(id: string): string {
  const lines: string[] = [];
  const walk = (o: GuiObj, depth: number) => {
    lines.push(`${'  '.repeat(depth)}${o.makiClass}#${o.id} ${o.L},${o.T} ${o.W}x${o.H}${o.visible ? '' : ' hidden'} [${['x', 'y', 'w', 'h', 'relatx', 'relaty', 'relatw', 'relath'].map((k) => o.a[k] ?? '').join(',')}]`);
    if (o instanceof Group) o.children.forEach((c) => walk(c, depth + 1));
  };
  for (const c of containers) if (!id || c.id.toLowerCase() === id.toLowerCase()) for (const l of c.layouts) walk(l, 0);
  return lines.join(String.fromCharCode(10));
}

function firstState(): Promise<void> {
  if (sk.state) return Promise.resolve();
  return new Promise((resolve) => {
    const off = sk.on('state', () => {
      off();
      resolve();
    });
    setTimeout(resolve, 1500);
  });
}

void start();
