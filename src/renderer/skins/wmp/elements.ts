// DOM implementations of WMP skin elements.
import type { PlayerCore } from '../../core/player';
import type { WmsNode } from './wmsParser';
import { alphaAt, canvasPixels, cssColor, parseColor, pixelAt, putBitmap, putHitMask, regionMasks, type Bitmap, type RGB, type SkinResources } from './resources';
import type { ScriptHost } from './script';
import { com } from './script';
import { loadMilkdrop } from '../html/milkdropLoader';
import type { Milkdrop } from '../html/milkdrop';

// ───────── shared context ─────────

export interface ViewContext {
  res: SkinResources;
  script: ScriptHost;
  core: PlayerCore;
  /** The skin's `player` object (what scripts see). */
  player: object;
  rootDom: HTMLElement;
  /** Window/document this view renders into (may be an extra view window). */
  win: Window;
  doc: Document;
  /** While true, setters only record values; everything renders once afterwards. */
  initializing: boolean;
  /** Writes a user-changed value back through the element's wmpprop binding. */
  writeBack(el: WElement, prop: string, value: unknown): void;
  /** Elements whose prop is being dragged by the user (bindings must not fight it). */
  isUserDriven(el: WElement, prop: string): boolean;
  setUserDriven(el: WElement, prop: string, on: boolean): void;
  resizeWindow(w: number, h: number): void;
  closeView(): void;
  minimize(): void;
  returnToMediaCenter(): void;
  showMenu(): void;
}

export const elementOfDom = new WeakMap<Element, WElement>();

const isBlank = (v: unknown) => typeof v === 'string' && !v.trim();

// Views may live in other windows (other JS realms for DOM classes), so DOM type
// checks use duck typing instead of `instanceof`.
const isElementNode = (t: unknown): t is Element => !!t && (t as Node).nodeType === 1;
const isMouseEvent = (e: unknown): e is MouseEvent => !!e && typeof (e as MouseEvent).clientX === 'number';
const isKeyEvent = (e: unknown): e is KeyboardEvent => !!e && typeof (e as KeyboardEvent).keyCode === 'number' && !isMouseEvent(e);

/** The innermost skin element containing a DOM node. */
export function ownerElement(target: EventTarget | null): WElement | undefined {
  for (let n = isElementNode(target) ? target : null; n; n = n.parentElement) {
    const el = elementOfDom.get(n);
    if (el) return el;
  }
  return undefined;
}

const num = (v: unknown, d = 0): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : d;
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : d;
};
const bool = (v: unknown): boolean => {
  if (typeof v === 'string') return !/^(false|0|no|off|)$/i.test(v.trim());
  return !!v;
};
const str = (v: unknown): string => (v == null ? '' : String(v));

// ───────── animation ─────────

interface Tween {
  key: string;
  start: number;
  dur: number;
  step(t: number): void;
  done(): void;
}
const tweens = new Map<string, Tween>();
let tweenTimer = 0;
let tweenSeq = 0;
// A timer (not requestAnimationFrame) drives tweens: views live in several windows, and
// the main window may be an invisible controller view whose frames don't tick.
const TWEEN_STEP_MS = 16;
function animate(key: string, dur: number, step: (t: number) => void, done: () => void): void {
  tweens.delete(key);
  if (dur <= 0) {
    step(1);
    done();
    return;
  }
  tweens.set(key, { key, start: performance.now(), dur, step, done });
  if (!tweenTimer) tweenTimer = window.setTimeout(runTweens, TWEEN_STEP_MS);
}
function runTweens(): void {
  tweenTimer = 0;
  const now = performance.now();
  for (const tw of [...tweens.values()]) {
    const t = Math.min(1, (now - tw.start) / tw.dur);
    tw.step(t);
    if (t >= 1) {
      tweens.delete(tw.key);
      tw.done();
    }
  }
  if (tweens.size) tweenTimer = window.setTimeout(runTweens, TWEEN_STEP_MS);
}

// ───────── base element ─────────

const CURSORS: Record<string, string> = { hand: 'pointer', arrow: 'default', system: 'default', sizeall: 'move', ibeam: 'text', no: 'not-allowed', wait: 'wait' };

export class WElement {
  readonly tag: string;
  readonly dom: HTMLElement;
  id: string;
  children: WElement[] = [];
  handlers: Record<string, string> = {};
  protected _left = 0;
  protected _top = 0;
  protected _width?: number;
  protected _height?: number;
  protected _visible = true;
  protected _enabled = true;
  protected _alpha = 255;
  protected _z = 0;
  protected _toolTip = '';
  private uid = ++tweenSeq;

  horizontalAlignment = 'left';
  verticalAlignment = 'top';
  private _tabStop = false;
  private keysWired = false;
  get tabStop(): boolean { return this._tabStop; }
  set tabStop(v: unknown) {
    this._tabStop = bool(v);
    // Script may make an element a tab stop after load.
    if (!this.ctx.initializing) this.wireKeys();
  }
  private _passThrough = false;
  /** passThrough="true": presses go to whatever is under the element (its children still take them). */
  get passThrough(): boolean { return this._passThrough; }
  set passThrough(v: unknown) {
    this._passThrough = bool(v);
    this.dom?.classList.toggle('wmp-passthrough', this._passThrough);
  }

  constructor(readonly ctx: ViewContext, readonly node: WmsNode, readonly parentEl?: WElement) {
    this.tag = node.tag;
    this.id = node.attrs.id ?? '';
    this.dom = this.createDom();
    this.dom.classList.add('wmp-el', `wmp-${this.tag.toLowerCase()}`);
    if (this.id) this.dom.dataset.id = this.id;
    elementOfDom.set(this.dom, this);
    (parentEl?.contentDom ?? ctx.rootDom).appendChild(this.dom);
    this.wireMouse();
  }

  protected createDom(): HTMLElement {
    return this.ctx.doc.createElement('div');
  }
  get contentDom(): HTMLElement {
    return this.dom;
  }

  // Geometry
  get left(): number { return this._left; }
  set left(v: unknown) { this._left = num(v); this.applyBox(); }
  get top(): number { return this._top; }
  set top(v: unknown) { this._top = num(v); this.applyBox(); }
  get width(): number { return this._width ?? this.naturalWidth(); }
  /** The width the skin gave, if any. */
  get explicitWidth(): number | undefined { return this._width; }
  get explicitHeight(): number | undefined { return this._height; }
  set width(v: unknown) {
    const old = this.width;
    // width="" (MSN's EQ sliders) means unset: the element's natural size, not 0.
    this._width = isBlank(v) ? undefined : Math.max(0, num(v));
    this.applyBox();
    this.invalidate();
    this.sizeChanged(this.width - old, 0);
  }
  get height(): number { return this._height ?? this.naturalHeight(); }
  set height(v: unknown) {
    const old = this.height;
    this._height = isBlank(v) ? undefined : Math.max(0, num(v));
    this.applyBox();
    this.invalidate();
    this.sizeChanged(0, this.height - old);
  }

  /** Re-lays out children (horizontalAlignment / verticalAlignment) after a size change. */
  protected sizeChanged(dw: number, dh: number): void {
    if (this.ctx.initializing || (!dw && !dh)) return;
    for (const c of this.children) c.parentResized(dw, dh);
  }

  /** WMP alignment: right/bottom keep the distance to the far edge, stretch grows with the parent. */
  parentResized(dw: number, dh: number): void {
    const h = str(this.horizontalAlignment).toLowerCase();
    const v = str(this.verticalAlignment).toLowerCase();
    let gw = 0;
    let gh = 0;
    if (h === 'right') this._left += dw;
    else if (h === 'center') this._left += dw / 2;
    else if (h === 'stretch') {
      this._width = Math.max(0, this.width + dw);
      gw = dw;
    }
    if (v === 'bottom') this._top += dh;
    else if (v === 'center') this._top += dh / 2;
    else if (v === 'stretch') {
      this._height = Math.max(0, this.height + dh);
      gh = dh;
    }
    this.applyBox();
    if (gw || gh) {
      this.invalidate();
      this.sizeChanged(gw, gh);
    }
  }

  protected naturalWidth(): number { return 0; }
  protected naturalHeight(): number { return 0; }

  get visible(): boolean { return this._visible; }
  set visible(v: unknown) { this._visible = bool(v); this.dom.style.display = this._visible ? '' : 'none'; }
  get enabled(): boolean { return this._enabled; }
  set enabled(v: unknown) {
    const e = bool(v);
    if (e === this._enabled) return;
    this._enabled = e;
    this.dom.classList.toggle('wmp-disabled', !e);
    this.invalidate();
  }
  get alphaBlend(): number { return this._alpha; }
  set alphaBlend(v: unknown) { this._alpha = Math.max(0, Math.min(255, num(v, 255))); this.dom.style.opacity = String(this._alpha / 255); }
  get zIndex(): number { return this._z; }
  set zIndex(v: unknown) { this._z = num(v); this.dom.style.zIndex = String(this._z); }
  get toolTip(): string { return this._toolTip; }
  set toolTip(v: unknown) { this._toolTip = str(v); this.dom.title = this._toolTip; }
  get upToolTip(): string { return this._toolTip; }
  set upToolTip(v: unknown) { this.toolTip = v; }
  get cursor(): string { return this.dom.style.cursor; }
  set cursor(v: unknown) { this.dom.style.cursor = CURSORS[str(v).toLowerCase()] ?? ''; }
  get elementType() { return this.tag; }

  protected applyBox(): void {
    const s = this.dom.style;
    s.left = `${this._left}px`;
    s.top = `${this._top}px`;
    s.width = `${this.width}px`;
    s.height = `${this.height}px`;
  }

  /** Schedules a redraw (batched to one per microtask). */
  invalidate(): void {
    if (this.ctx.initializing) return;
    dirty.add(this);
    if (!flushQueued) {
      flushQueued = true;
      queueMicrotask(flushDirty);
    }
  }

  /** Draws the element; subclasses override. */
  render(): void {}

  /** Called once after all attributes are applied. */
  finishInit(): void {
    this.wireKeys();
    this.applyBox();
    this.render();
  }

  // Script-visible methods
  moveTo(left: unknown, top: unknown, duration: unknown = 0): void {
    const fx = this._left;
    const fy = this._top;
    const tx = num(left, fx);
    const ty = num(top, fy);
    animate(`${this.uid}:move`, num(duration), (t) => {
      this._left = fx + (tx - fx) * t;
      this._top = fy + (ty - fy) * t;
      this.applyBox();
    }, () => this.fire('onendmove'));
  }
  alphaBlendTo(level: unknown, duration: unknown = 0): void {
    const from = this._alpha;
    const to = Math.max(0, Math.min(255, num(level, 255)));
    if (to > 0 && !this._visible) this.visible = true;
    animate(`${this.uid}:alpha`, num(duration), (t) => (this.alphaBlend = from + (to - from) * t), () => this.fire('onendalphablend'));
  }
  slideTo(left: unknown, top: unknown, duration: unknown = 0): void {
    this.moveTo(left, top, duration);
  }
  setFocus(): void {
    this.dom.focus?.();
  }
  click(): void {
    this.fire('onclick');
  }

  /**
   * Clipping colours of enclosing views/subviews. WMP drew skins into color-keyed layered
   * windows, so a pixel in the clipping colour is transparent no matter which image drew
   * it; skins rely on this (e.g. button-group art cut from a pure-red background).
   */
  protected inheritedKeys(): (RGB | null)[] {
    const keys: (RGB | null)[] = [];
    for (let p = this.parentEl; p; p = p.parentEl) {
      if (p instanceof SurfaceElement && !p.clippingImage) keys.push(parseColor(p.clippingColor));
    }
    return keys;
  }

  /** True while a value change originates from user input (vs. script or binding). */
  protected fromUser = false;
  protected userSet(v: unknown): void {
    this.fromUser = true;
    try {
      (this as unknown as { value: unknown }).value = v;
    } finally {
      this.fromUser = false;
    }
  }

  /** A point (page px) inside the element as shown, or null when it isn't on screen. */
  controlPoint(): [number, number] | null {
    if (!this.visible || !this.dom.isConnected) return null;
    const r = this.dom.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || !this.dom.checkVisibility?.({ visibilityProperty: true })) return null;
    return [r.left + r.width / 2, r.top + r.height / 2];
  }

  hasHandler(...names: string[]): boolean {
    return names.some((n) => !!this.handlers[n]);
  }

  /** Runs the skin's handler for `name`; returns the event object it saw (undefined: no handler). */
  fire(name: string, e?: MouseEvent | KeyboardEvent, extra?: Record<string, unknown>): HandlerEvent | undefined {
    const code = this.handlers[name];
    if (!code) return undefined;
    const event = makeEvent(this, e) as HandlerEvent;
    // Handlers run with the element as scope: `value_onchange="x = value"` reads this.value.
    this.ctx.script.run(code, { event, ...extra }, elementScope(this));
    return event;
  }

  /** Whether the element takes keyboard focus: it's a tab stop, or it handles key/focus events. */
  protected get focusable(): boolean {
    return this._tabStop || this.hasHandler('onkeydown', 'onkeyup', 'onkeypress', 'onfocus', 'onblur');
  }

  /**
   * Keyboard, as WMP: a focused element gets onkeydown / onkeypress / onkeyup first, then the
   * view does, unless the handler sets `event.cancelBubble = true` or `event.returnValue = false`.
   * Tab stops are in the Tab order; any focusable element takes focus when clicked. Enter or
   * Space presses a button focused with the keyboard.
   */
  protected wireKeys(): void {
    if (!this.focusable) return;
    const d = this.dom;
    d.tabIndex = this._tabStop ? 0 : -1;
    if (this.keysWired) return;
    this.keysWired = true;
    d.classList.add('wmp-focusable');
    d.addEventListener('mousedown', (e) => {
      if (ownerElement(e.target) === this && this._enabled) d.focus({ preventScroll: true });
    });
    d.addEventListener('focus', (e) => void (e.target === d && this.fire('onfocus')));
    d.addEventListener('blur', (e) => void (e.target === d && this.fire('onblur')));
    d.addEventListener('keydown', (e) => {
      if (e.target !== d || !this._enabled) return;
      // WMP's onkeypress also sees non-character keys (arrows), so both fire on keydown.
      const down = this.fire('onkeydown', e);
      const press = this.fire('onkeypress', e);
      if (stopsBubble(down) || stopsBubble(press)) {
        e.stopPropagation();
        e.preventDefault();
        return;
      }
      const btn = this as unknown as { activate?: () => void };
      if ((e.key === 'Enter' || e.key === ' ') && typeof btn.activate === 'function' && d.matches(':focus-visible')) {
        e.stopPropagation();
        e.preventDefault();
        btn.activate();
      }
    });
    d.addEventListener('keyup', (e) => {
      if (e.target !== d || !this._enabled) return;
      if (stopsBubble(this.fire('onkeyup', e))) e.stopPropagation();
    });
  }

  /** Whether a mousedown on this element should drag the window. */
  get dragsWindow(): boolean {
    return !this.hasHandler('onclick', 'onmousedown', 'ondblclick', 'onmouseup');
  }

  protected wireMouse(): void {
    const d = this.dom;
    // WMP doesn't bubble mouse events to parent elements: only the innermost element reacts.
    const own = (name: string) => (e: MouseEvent) => {
      if (ownerElement(e.target) === this && this._enabled) this.fire(name, e);
    };
    d.addEventListener('click', own('onclick'));
    d.addEventListener('dblclick', own('ondblclick'));
    d.addEventListener('mousedown', own('onmousedown'));
    d.addEventListener('mouseup', own('onmouseup'));
    d.addEventListener('mouseenter', (e) => this.fire('onmouseover', e));
    d.addEventListener('mouseleave', (e) => this.fire('onmouseout', e));
  }

  destroy(): void {
    tweens.delete(`${this.uid}:move`);
    tweens.delete(`${this.uid}:alpha`);
    this.children.forEach((c) => c.destroy());
    this.dom.remove();
  }
}

/**
 * Names an element exposes unqualified inside its own handlers. Deliberately a whitelist
 * (plus the element's own attribute names): our internal members (render, destroy,
 * state…) must never shadow skin functions with the same name.
 */
const SCOPE_NAMES = new Set(
  ('id left top width height visible enabled alphablend zindex tooltip uptooltip cursor value min max ' +
    'image hoverimage downimage disabledimage hoverdownimage down sticky backgroundimage backgroundcolor ' +
    'foregroundcolor fontsize fontface fontstyle justification scrolling textwidth thumbimage direction ' +
    'mappingcolor mappingimage positionimage moveto alphablendto slideto setfocus currenteffecttype ' +
    'currentpreset elementtype passthrough horizontalalignment verticalalignment').split(' '),
);
const scopes = new WeakMap<WElement, object>();

export function elementScope(el: WElement): object {
  let s = scopes.get(el);
  if (s) return s;
  const target = com(el) as unknown as Record<string, unknown>;
  const visible = (key: string | symbol): key is string =>
    typeof key === 'string' && (SCOPE_NAMES.has(key.toLowerCase()) || key.toLowerCase() in el.node.attrs) && key in target;
  const scope: object = new Proxy(Object.create(null), {
    has: (_t, key) => visible(key),
    get: (_t, key) => (visible(key) ? target[key] : undefined),
    set: (_t, key, value) => {
      if (typeof key === 'string') target[key] = value;
      return true;
    },
  });
  scopes.set(el, scope);
  return scope;
}

const dirty = new Set<WElement>();
let flushQueued = false;
function flushDirty(): void {
  flushQueued = false;
  const items = [...dirty];
  dirty.clear();
  for (const el of items) {
    try {
      el.render();
    } catch (err) {
      console.warn(`[wmp] render ${el.tag}#${el.id} failed`, err);
    }
  }
}

type HandlerEvent = { cancelBubble?: unknown; returnValue?: unknown };
const stopsBubble = (ev?: HandlerEvent) => !!ev && (ev.cancelBubble === true || ev.returnValue === false);

function makeEvent(el: WElement, e?: MouseEvent | KeyboardEvent) {
  const rect = el.dom.getBoundingClientRect();
  const me = isMouseEvent(e) ? e : undefined;
  return com({
    x: me ? me.clientX - rect.left : 0,
    y: me ? me.clientY - rect.top : 0,
    offsetX: me ? me.clientX - rect.left : 0,
    offsetY: me ? me.clientY - rect.top : 0,
    screenX: me?.screenX ?? 0,
    screenY: me?.screenY ?? 0,
    screenWidth: screen.availWidth,
    screenHeight: screen.availHeight,
    button: me ? me.button + 1 : 0,
    shiftKey: !!e?.shiftKey,
    ctrlKey: !!e?.ctrlKey,
    altKey: !!e?.altKey,
    keyCode: isKeyEvent(e) ? e.keyCode : 0,
    returnValue: true,
    cancelBubble: false,
    srcElement: el.id,
  });
}

// ───────── surfaces: VIEW, SUBVIEW, unknown containers ─────────

/** Element painted from backgroundImage/backgroundColor with optional clipping. */
export class SurfaceElement extends WElement {
  protected canvas = this.ctx.doc.createElement('canvas');
  protected _backgroundImage = '';
  protected _backgroundColor = '';
  protected _clippingColor = '';
  protected _clippingImage = '';
  protected _transparencyColor = '';
  protected _tiled = false;

  constructor(ctx: ViewContext, node: WmsNode, parentEl?: WElement) {
    super(ctx, node, parentEl);
    this.canvas.className = 'wmp-surface';
    this.dom.prepend(this.canvas);
  }

  get backgroundImage(): string { return this._backgroundImage; }
  set backgroundImage(v: unknown) { this._backgroundImage = str(v); this.invalidate(); }
  get backgroundColor(): string { return this._backgroundColor; }
  set backgroundColor(v: unknown) { this._backgroundColor = str(v); this.invalidate(); }
  get clippingColor(): string { return this._clippingColor; }
  set clippingColor(v: unknown) { this._clippingColor = str(v); this.invalidate(); }
  get clippingImage(): string { return this._clippingImage; }
  set clippingImage(v: unknown) { this._clippingImage = str(v); this.invalidate(); }
  get transparencyColor(): string { return this._transparencyColor; }
  set transparencyColor(v: unknown) { this._transparencyColor = str(v); this.invalidate(); }
  get backgroundTiled(): boolean { return this._tiled; }
  set backgroundTiled(v: unknown) { this._tiled = bool(v); this.invalidate(); }

  protected override naturalWidth() {
    return this.ctx.res.image(this._backgroundImage)?.width ?? this.ctx.res.image(this._clippingImage)?.width ?? this.childExtent('x');
  }
  protected override naturalHeight() {
    return this.ctx.res.image(this._backgroundImage)?.height ?? this.ctx.res.image(this._clippingImage)?.height ?? this.childExtent('y');
  }

  /**
   * A subview with no size and no picture is as big as its children: Disney_Mix_Central's time
   * digits sit in sized boxes inside one. Text without a size counts for nothing, so a bare
   * container of strings stays empty and hidden (Disney's tooltip strings in `locSub`).
   */
  private childExtent(axis: 'x' | 'y'): number {
    if (!(this instanceof SubviewElement)) return 0;
    let end = 0;
    for (const c of this.children) {
      if (c instanceof TextElement && (axis === 'x' ? c.explicitWidth : c.explicitHeight) === undefined) continue;
      end = Math.max(end, axis === 'x' ? c.left + c.width : c.top + c.height);
    }
    return Math.max(0, end);
  }

  override render(): void {
    const w = Math.round(this.width);
    const h = Math.round(this.height);
    if (!w || !h) {
      putBitmap(this.canvas, undefined, 1, 1);
      return;
    }
    const res = this.ctx.res;
    const hasClipImage = !!res.image(this._clippingImage);
    const clipKey = parseColor(this._clippingColor);
    const bg = res.keyed(this._backgroundImage, [parseColor(this._transparencyColor), hasClipImage ? null : clipKey, ...this.inheritedKeys()]);

    const oc = new OffscreenCanvas(w, h);
    const g = oc.getContext('2d', { willReadFrequently: true })!;
    const fill = parseColor(this._backgroundColor);
    if (fill) {
      g.fillStyle = `rgb(${fill.join(',')})`;
      g.fillRect(0, 0, w, h);
    }
    if (bg) {
      const tmp = new OffscreenCanvas(bg.width, bg.height);
      tmp.getContext('2d')!.putImageData(new ImageData(bg.data, bg.width, bg.height), 0, 0);
      if (this._tiled) {
        g.fillStyle = g.createPattern(tmp, 'repeat')!;
        g.fillRect(0, 0, w, h);
      } else if (bg.name.startsWith('dyn:')) {
        // Runtime images (album art) have arbitrary sizes: fit them to the element.
        g.imageSmoothingQuality = 'high';
        g.drawImage(tmp, 0, 0, w, h);
      } else {
        g.drawImage(tmp, 0, 0);
      }
    }
    const img = g.getImageData(0, 0, w, h);

    // Region clipping: everything outside the region is fully transparent, children included.
    // A view whose region comes out empty gets none (the window stays whole; the background is
    // still keyed): Gorillaz tiles an all-clipping-colour background and draws everything with
    // subviews, which an empty region would hide.
    let mask = this.regionMask(w, h, bg, clipKey, hasClipImage);
    if (mask && this instanceof ViewElement && !mask.includes(1)) mask = undefined;
    // A subview's transparencyColor also clips its children to the rest of its picture: Ice's
    // Clip.png draws nothing (transparent inside the glass, the key colour outside) and is there
    // only to trim the frost; Josie's visualization is round only thanks to its black disc.
    // Not when a child sits behind the picture (zIndex < 0): it's meant to show through the
    // holes (Beck's visualization screen, in the hole of its body). An effect behind it is
    // still clipped: Bionic Dot's visMask is a white blob whose zIndex -15 visualization fills
    // the whole box, and shows (and takes presses) only inside the blob. Hidden texts don't count
    // (Plasma Ball keeps its tooltip strings in zIndex -2 texts). And only when the picture is
    // just a shape, i.e. its children cover what it draws: Gorillaz's head is a real picture
    // and its ears are child subviews beside it, over the key colour, and WMP shows them.
    if (
      !mask &&
      this instanceof SubviewElement &&
      this.children.length &&
      this.children.every((c) => c.zIndex >= 0 || (c instanceof TextElement && !c.visible) || c instanceof EffectsElement)
    ) {
      mask = this.keyedRegion(w, h);
      if (mask && !this.childrenCover(mask, w, h)) mask = undefined;
    }
    if (mask) {
      for (let i = 0, p = 0; p < mask.length; i += 4, p++) if (!mask[p]) img.data[i + 3] = 0;
      this.applyCssMask(mask, w, h);
    } else {
      this.dom.style.maskImage = '';
      regionMasks.delete(this.dom);
    }
    putBitmap(this.canvas, img, w, h);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }

  /** 1 = inside the element's region, 0 = clipped. Undefined when there is no clipping. */
  private regionMask(w: number, h: number, bg: Bitmap | undefined, key: RGB | null, hasClipImage: boolean): Uint8Array | undefined {
    if (hasClipImage) {
      const clip = this.ctx.res.image(this._clippingImage)!;
      const k = key ?? [255, 0, 255];
      const m = new Uint8Array(w * h);
      for (let y = 0; y < Math.min(h, clip.height); y++) {
        for (let x = 0; x < Math.min(w, clip.width); x++) {
          const i = (y * clip.width + x) * 4;
          m[y * w + x] = clip.data[i] === k[0] && clip.data[i + 1] === k[1] && clip.data[i + 2] === k[2] ? 0 : 1;
        }
      }
      return m;
    }
    if (key && bg) {
      const raw = this.ctx.res.image(this._backgroundImage)!;
      const m = new Uint8Array(w * h);
      for (let y = 0; y < Math.min(h, raw.height); y++) {
        for (let x = 0; x < Math.min(w, raw.width); x++) {
          const i = (y * raw.width + x) * 4;
          m[y * w + x] = raw.data[i] === key[0] && raw.data[i + 1] === key[1] && raw.data[i + 2] === key[2] ? 0 : 1;
        }
      }
      return m;
    }
    return undefined;
  }

  /**
   * The transparencyColor region of the background (tiled if it is), for clipping children.
   * Where the picture doesn't reach counts as inside; none when nothing or everything is keyed.
   */
  private keyedRegion(w: number, h: number): Uint8Array | undefined {
    const key = parseColor(this._transparencyColor);
    const raw = key && this.ctx.res.image(this._backgroundImage);
    if (!key || !raw) return undefined;
    const m = new Uint8Array(w * h).fill(1);
    let keyed = 0;
    for (let y = 0; y < h; y++) {
      const sy: number = this._tiled ? y % raw.height : y;
      if (sy >= raw.height) break;
      for (let x = 0; x < w; x++) {
        const sx: number = this._tiled ? x % raw.width : x;
        if (sx >= raw.width) break;
        const i = (sy * raw.width + sx) * 4;
        if (raw.data[i] === key[0] && raw.data[i + 1] === key[1] && raw.data[i + 2] === key[2]) {
          m[y * w + x] = 0;
          keyed++;
        }
      }
    }
    return keyed && keyed < w * h && m.includes(1) ? m : undefined;
  }

  /**
   * Whether the children's boxes (hidden ones too: Josie's visualization starts hidden) cover
   * nearly all of the region the picture draws, so the picture only gives them their shape.
   * Pixels that draw nothing (alpha 0, as in Ice's Clip.png, or past the picture's edge) don't
   * need covering.
   */
  private childrenCover(region: Uint8Array, w: number, h: number): boolean {
    const raw = this.ctx.res.image(this._backgroundImage);
    const covered = new Uint8Array(w * h);
    for (const c of this.children) {
      if (c.zIndex < 0 && !(c instanceof EffectsElement)) continue;
      const x0 = Math.max(0, Math.round(c.left));
      const y0 = Math.max(0, Math.round(c.top));
      const x1 = Math.min(w, Math.round(c.left + c.width));
      const y1 = Math.min(h, Math.round(c.top + c.height));
      for (let y = y0; y < y1; y++) covered.fill(1, y * w + x0, Math.max(y * w + x0, y * w + x1));
    }
    let drawn = 0;
    let under = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (!region[p]) continue;
        if (raw) {
          const sx = this._tiled ? x % raw.width : x;
          const sy = this._tiled ? y % raw.height : y;
          // Beyond the picture (Hard_Boiled's 150×145 shell mask in a 190×253 subview) or a
          // transparent pixel of it: nothing drawn there.
          if (sx >= raw.width || sy >= raw.height || raw.data[(sy * raw.width + sx) * 4 + 3] === 0) continue;
        }
        drawn++;
        if (covered[p]) under++;
      }
    }
    return under >= drawn * 0.9;
  }

  private applyCssMask(mask: Uint8Array, w: number, h: number): void {
    const oc = this.ctx.doc.createElement('canvas');
    oc.width = w;
    oc.height = h;
    const g = oc.getContext('2d')!;
    const img = g.createImageData(w, h);
    for (let p = 0; p < mask.length; p++) img.data[p * 4 + 3] = mask[p] ? 255 : 0;
    g.putImageData(img, 0, 0);
    this.dom.style.maskImage = `url(${oc.toDataURL()})`;
    this.dom.style.maskSize = `${w}px ${h}px`;
    this.dom.style.maskRepeat = 'no-repeat';
    regionMasks.set(this.dom, { mask, w, h });
  }
}

export class SubviewElement extends SurfaceElement {}

/** Elements we don't implement: kept as containers so ids and children still work. */
export class GenericElement extends SurfaceElement {}

export class ViewElement extends SurfaceElement {
  title = '';
  resizable = false;
  titleBar = false;
  category = '';
  focusObjectID = '';
  scriptFile = '';
  minWidth = 0;
  minHeight = 0;
  maxWidth = 0;
  maxHeight = 0;
  private _timerInterval = 0;
  private timer = 0;

  constructor(ctx: ViewContext, node: WmsNode) {
    super(ctx, node);
    this.dom.classList.add('wmp-view');
  }
  /** The view's key handlers get the window's keys (runtime.ts), whatever has focus. */
  protected override wireKeys(): void {}
  // VIEW has no visible attribute: the window shows whatever it says. gnome.wmz has
  // visible="false" on its view and nothing that ever shows it, so WMP must ignore it.
  override get visible(): boolean { return true; }
  override set visible(_v: unknown) {}

  // No size and no background: an invisible "controller" view (e.g. Halo 2's controlView)
  // that only runs script and opens the real views.
  protected override naturalWidth() {
    return super.naturalWidth();
  }
  protected override naturalHeight() {
    return super.naturalHeight();
  }

  override set width(v: unknown) {
    super.width = v;
    if (!this.ctx.initializing) this.ctx.resizeWindow(this.width, this.height);
  }
  override get width(): number { return super.width; }
  override set height(v: unknown) {
    super.height = v;
    if (!this.ctx.initializing) this.ctx.resizeWindow(this.width, this.height);
  }
  override get height(): number { return super.height; }

  // The view is the window; its own left/top are always 0.
  protected override applyBox(): void {
    this.dom.style.left = '0px';
    this.dom.style.top = '0px';
    this.dom.style.width = `${this.width}px`;
    this.dom.style.height = `${this.height}px`;
  }

  get timerInterval(): number { return this._timerInterval; }
  set timerInterval(v: unknown) {
    this._timerInterval = Math.max(0, num(v));
    clearInterval(this.timer);
    if (this._timerInterval > 0) this.timer = window.setInterval(() => this.fire('ontimer'), Math.max(10, this._timerInterval));
  }

  close(): void { this.ctx.closeView(); }
  minimize(): void { this.ctx.minimize(); }
  maximize(): void {}
  restore(): void {}
  returnToMediaCenter(): void { this.ctx.returnToMediaCenter(); }
  setMouseCapture(): void {}
  releaseMouseCapture(): void {}
  size(): void {}

  override destroy(): void {
    clearInterval(this.timer);
    super.destroy();
  }
}

// ───────── buttons ─────────

type ButtonAction = (core: PlayerCore, ctx: ViewContext) => void;

export const PREDEFINED: Record<string, { action: ButtonAction; enabled?: string; down?: string; sticky?: boolean; glyph: string; tip: string }> = {
  RETURN: { action: (_c, ctx) => ctx.returnToMediaCenter(), glyph: '⇱', tip: 'Return to full mode' },
  REPEAT: { action: (c) => (c.repeat = !c.repeat), down: "wmpprop:player.settings.getMode('loop')", sticky: true, glyph: '🔁', tip: 'Repeat' },
  SHUFFLE: { action: (c) => (c.shuffle = !c.shuffle), down: "wmpprop:player.settings.getMode('shuffle')", sticky: true, glyph: '🔀', tip: 'Shuffle' },
  AUTOMENU: { action: (_c, ctx) => ctx.showMenu(), glyph: '☰', tip: 'Menu' },
  MINIMIZE: { action: (_c, ctx) => ctx.minimize(), glyph: '–', tip: 'Minimize' },
  CLOSE: { action: (_c, ctx) => ctx.closeView(), glyph: '✕', tip: 'Close' },
  MAXIMIZE: { action: () => {}, glyph: '□', tip: 'Maximize' },
  RESTORE: { action: () => {}, glyph: '❐', tip: 'Restore' },
  PLAY: { action: (c) => void c.play(), enabled: 'wmpenabled:player.controls.play', glyph: '▶', tip: 'Play' },
  PAUSE: { action: (c) => c.pause(), enabled: 'wmpenabled:player.controls.pause', glyph: '❚❚', tip: 'Pause' },
  PLAYPAUSE: { action: (c) => c.toggle(), glyph: '▶❚', tip: 'Play/Pause' },
  STOP: { action: (c) => c.stop(), enabled: 'wmpenabled:player.controls.stop', glyph: '■', tip: 'Stop' },
  PREV: { action: (c) => c.previous(), enabled: 'wmpenabled:player.controls.previous', glyph: '⏮', tip: 'Previous' },
  NEXT: { action: (c) => c.next(), enabled: 'wmpenabled:player.controls.next', glyph: '⏭', tip: 'Next' },
  REW: { action: (c) => c.skipBy(-10), enabled: 'wmpenabled:player.controls.fastReverse', glyph: '⏪', tip: 'Rewind' },
  FFWD: { action: (c) => c.skipBy(10), enabled: 'wmpenabled:player.controls.fastForward', glyph: '⏩', tip: 'Fast forward' },
  MUTE: { action: (c) => c.setMuted(!c.muted), down: 'wmpprop:player.settings.mute', sticky: true, glyph: '🔇', tip: 'Mute' },
  OPEN: { action: (c) => void window.api.openFiles().then((t) => c.add(t)), glyph: '⏏', tip: 'Open' },
};

/** "PLAYBUTTON" / "PLAYELEMENT" → "PLAY". */
export function predefinedKind(tag: string): string | undefined {
  const k = tag.replace(/(BUTTON|ELEMENT)$/, '');
  return k && k in PREDEFINED ? k : undefined;
}

type BtnState = 'normal' | 'hover' | 'down' | 'hoverDown' | 'disabled';

/** Shared state/image logic for BUTTON and button-group elements. */
abstract class ButtonBase extends WElement {
  image = '';
  hoverImage = '';
  downImage = '';
  disabledImage = '';
  hoverDownImage = '';
  protected _down = false;
  sticky = false;
  protected hovering = false;
  protected pressing = false;
  readonly kind = predefinedKind(this.tag);

  get down(): boolean { return this._down; }
  set down(v: unknown) {
    this._down = bool(v);
    this.invalidate();
  }

  get state(): BtnState {
    if (!this._enabled) return 'disabled';
    const isDown = this._down || (this.pressing && this.hovering);
    if (isDown && this.hovering) return 'hoverDown';
    if (isDown) return 'down';
    if (this.hovering) return 'hover';
    return 'normal';
  }

  /** Performs the click: built-in action first, then the skin's onclick. */
  activate(e?: MouseEvent): void {
    if (!this._enabled) return;
    if (this.sticky && !this.kind) this.down = !this._down;
    if (this.kind) PREDEFINED[this.kind].action(this.ctx.core, this.ctx);
    this.fire('onclick', e);
  }

  /** A press reaches the view only when it missed the button's pixels or the button is disabled. */
  override get dragsWindow() {
    return true;
  }
}

export class ButtonElement extends ButtonBase {
  transparencyColor = '';
  clippingColor = '';
  private canvas!: HTMLCanvasElement;
  private fallback?: HTMLSpanElement;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.canvas = this.ctx.doc.createElement('canvas');
    d.appendChild(this.canvas);
    return d;
  }

  protected override naturalWidth() {
    return this.ctx.res.image(this.image)?.width ?? (this.kind ? 24 : 0);
  }
  protected override naturalHeight() {
    return this.ctx.res.image(this.image)?.height ?? (this.kind ? 24 : 0);
  }

  private imageFor(state: BtnState): string {
    const pick = (...names: string[]) => names.find((n) => n && this.ctx.res.image(n)) ?? '';
    switch (state) {
      case 'disabled': return pick(this.disabledImage, this.image);
      case 'hoverDown': return pick(this.hoverDownImage, this.downImage, this.hoverImage, this.image);
      case 'down': return pick(this.downImage, this.image);
      case 'hover': return pick(this.hoverImage, this.image);
      default: return pick(this.image);
    }
  }

  override render(): void {
    const name = this.imageFor(this.state);
    // No transparencyColor: magenta is see-through all the same (see ButtonGroupElement.render).
    const key = this.transparencyColor ? parseColor(this.transparencyColor) : ([255, 0, 255] as RGB);
    const keys = [key, parseColor(this.clippingColor), ...this.inheritedKeys()];
    const bmp = this.ctx.res.keyed(name, keys);
    if (bmp) {
      this.fallback?.remove();
      this.fallback = undefined;
      this.canvas.style.display = '';
      putBitmap(this.canvas, bmp, this.width, this.height);
      // transparencyColor only stops pixels being drawn; they still take the mouse (Grinch's
      // buttons are all transparencyColor over art in the background, with a hover image).
      if (this.transparencyColor) {
        const hit = this.ctx.res.keyed(name, [parseColor(this.clippingColor), ...this.inheritedKeys()]);
        if (hit) putHitMask(this.canvas, hit);
      }
      this.canvas.style.width = `${this.width}px`;
      this.canvas.style.height = `${this.height}px`;
    } else if (this.kind) {
      // Built-in WMP button art isn't available: draw a simple stand-in.
      this.canvas.style.display = 'none';
      if (!this.fallback) {
        this.fallback = this.ctx.doc.createElement('span');
        this.fallback.className = 'wmp-fallback-btn';
        this.fallback.textContent = PREDEFINED[this.kind].glyph;
        this.dom.appendChild(this.fallback);
      }
      this.fallback.dataset.state = this.state;
    } else {
      putBitmap(this.canvas, undefined, 1, 1);
    }
  }

  /** Whether the pointer is over a painted pixel of the button. */
  private inside(e: MouseEvent): boolean {
    if (this.fallback) return true;
    return alphaAt(this.canvas, e.clientX, e.clientY) > 0;
  }

  protected override wireMouse(): void {
    const d = this.dom;
    d.addEventListener('mousemove', (e) => {
      const h = this.inside(e);
      if (h !== this.hovering) {
        this.hovering = h;
        this.fire(h ? 'onmouseover' : 'onmouseout', e);
        this.invalidate();
      }
    });
    d.addEventListener('mouseleave', (e) => {
      if (this.hovering) {
        this.hovering = false;
        this.fire('onmouseout', e);
        this.invalidate();
      }
    });
    d.addEventListener('mousedown', (e) => {
      // Transparent pixels and disabled buttons let the press through: it drags the window.
      if (e.button !== 0 || !this.inside(e) || !this._enabled) return;
      e.stopPropagation();
      this.pressing = true;
      this.fire('onmousedown', e);
      this.invalidate();
      const up = (ev: MouseEvent) => {
        this.ctx.win.removeEventListener('mouseup', up);
        this.pressing = false;
        this.fire('onmouseup', ev);
        const over = d.contains(ev.target as Node) && this.inside(ev);
        this.invalidate();
        if (over) this.activate(ev);
      };
      this.ctx.win.addEventListener('mouseup', up);
    });
    d.addEventListener('dblclick', (e) => this._enabled && this.fire('ondblclick', e));
  }
}

/** Child of BUTTONGROUP: a region of the group's mapping image. */
export class GroupButtonElement extends ButtonBase {
  private _mappingColor = '';
  group!: ButtonGroupElement;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    d.className = 'wmp-virtual';
    return d;
  }
  protected override wireMouse(): void {}

  get mappingColor(): string { return this._mappingColor; }
  set mappingColor(v: unknown) {
    this._mappingColor = str(v);
    this.group?.regionsChanged();
  }
  get rgb(): RGB | null {
    return parseColor(this._mappingColor);
  }

  override set visible(v: unknown) { this._visible = bool(v); this.invalidate(); }
  override get visible(): boolean { return this._visible; }
  override invalidate(): void {
    this.group?.invalidate();
  }
  override controlPoint(): [number, number] | null {
    return this.visible && this.group?.visible ? this.group.pointOf(this) : null;
  }
  // The group handles hover/press and calls these.
  setHover(h: boolean, e?: MouseEvent): void {
    if (h === this.hovering) return;
    this.hovering = h;
    this.fire(h ? 'onmouseover' : 'onmouseout', e);
    this.group.dom.title = h ? this.toolTip : '';
    this.invalidate();
  }
  setPressing(p: boolean): void {
    this.pressing = p;
    this.invalidate();
  }
}

export class ButtonGroupElement extends WElement {
  image = '';
  hoverImage = '';
  downImage = '';
  disabledImage = '';
  hoverDownImage = '';
  mappingImage = '';
  transparencyColor = '';
  clippingColor = '';
  showBackground = false;
  buttons: GroupButtonElement[] = [];
  private canvas!: HTMLCanvasElement;
  private regions?: Map<GroupButtonElement, Int32Array>;
  private hovered?: GroupButtonElement;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.canvas = this.ctx.doc.createElement('canvas');
    d.appendChild(this.canvas);
    return d;
  }
  override get contentDom(): HTMLElement {
    return this.dom;
  }

  protected override naturalWidth() {
    return this.ctx.res.image(this.mappingImage)?.width ?? this.ctx.res.image(this.image)?.width ?? 0;
  }
  protected override naturalHeight() {
    return this.ctx.res.image(this.mappingImage)?.height ?? this.ctx.res.image(this.image)?.height ?? 0;
  }

  regionsChanged(): void {
    this.regions = undefined;
    this.invalidate();
  }

  /** A pixel (page px) of a button's region, near its middle; null when the group is off screen. */
  pointOf(b: GroupButtonElement): [number, number] | null {
    const base = super.controlPoint();
    const mapping = this.ctx.res.image(this.mappingImage);
    if (!base || !mapping) return null;
    this.regions ??= this.computeRegions();
    const px = this.regions.get(b);
    if (!px?.length) return null;
    const p = px[px.length >> 1];
    const r = this.dom.getBoundingClientRect();
    return [r.left + (((p % mapping.width) + 0.5) * r.width) / Math.max(1, Math.round(this.width)), r.top + ((Math.floor(p / mapping.width) + 0.5) * r.height) / Math.max(1, Math.round(this.height))];
  }

  private computeRegions(): Map<GroupButtonElement, Int32Array> {
    const map = new Map<GroupButtonElement, Int32Array>();
    const mapping = this.ctx.res.image(this.mappingImage);
    if (!mapping) return map;
    const byColor = new Map<number, GroupButtonElement>();
    for (const b of this.buttons) {
      const c = b.rgb;
      if (c) byColor.set((c[0] << 16) | (c[1] << 8) | c[2], b);
    }
    const lists = new Map<GroupButtonElement, number[]>();
    const d = mapping.data;
    for (let p = 0, i = 0; i < d.length; p++, i += 4) {
      const b = byColor.get((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      if (b) {
        let l = lists.get(b);
        if (!l) lists.set(b, (l = []));
        l.push(p);
      }
    }
    for (const [b, l] of lists) map.set(b, Int32Array.from(l));
    return map;
  }

  buttonAt(e: MouseEvent): GroupButtonElement | undefined {
    const mapping = this.ctx.res.image(this.mappingImage);
    if (!mapping) return undefined;
    const r = this.canvas.getBoundingClientRect();
    const [cr, cg, cb] = pixelAt(mapping, e.clientX - r.left, e.clientY - r.top);
    return this.buttons.find((b) => {
      const c = b.rgb;
      return b.visible && c && c[0] === cr && c[1] === cg && c[2] === cb;
    });
  }

  override render(): void {
    const w = Math.round(this.width);
    const h = Math.round(this.height);
    if (!w || !h) return;
    this.regions ??= this.computeRegions();
    const res = this.ctx.res;
    // Without a transparencyColor, magenta is still see-through: the SDK lists no default, but
    // published skins (Age of Mythology, Darkling, Back to the Future…) ship button-group images
    // on a #FF00FF background with no key and look right in WMP.
    const key = this.transparencyColor ? parseColor(this.transparencyColor) : ([255, 0, 255] as RGB);
    const keys = [key, parseColor(this.clippingColor), ...this.inheritedKeys()];
    const out = new ImageData(w, h);
    const base = res.keyed(this.image, keys);
    if (base) blit(out, base);

    const stateImage: Record<BtnState, string[]> = {
      normal: [],
      hover: [this.hoverImage],
      down: [this.downImage],
      hoverDown: [this.hoverDownImage, this.downImage, this.hoverImage],
      disabled: [this.disabledImage],
    };
    for (const b of this.buttons) {
      if (!b.visible) continue;
      const region = this.regions.get(b);
      if (!region) continue;
      // Per-element images override the group's.
      const own: Record<BtnState, string[]> = {
        normal: [b.image],
        hover: [b.hoverImage],
        down: [b.downImage],
        hoverDown: [b.hoverDownImage, b.downImage],
        disabled: [b.disabledImage],
      };
      const st = b.state;
      const name = [...own[st], ...stateImage[st]].find((n) => n && res.image(n));
      if (!name) continue;
      const img = res.keyed(name, keys);
      if (!img) continue;
      copyRegion(out, img, region, this.ctx.res.image(this.mappingImage)!.width);
    }
    putBitmap(this.canvas, out, w, h);
    // Clicks anywhere on a mapped button count, even where nothing is painted.
    const hit = canvasPixels.get(this.canvas);
    if (hit) {
      for (const region of this.regions.values()) {
        const mw = this.ctx.res.image(this.mappingImage)!.width;
        for (const p of region) {
          const x = p % mw;
          const y = (p / mw) | 0;
          if (x < w && y < h) hit.data[(y * w + x) * 4 + 3] = Math.max(hit.data[(y * w + x) * 4 + 3], 1);
        }
      }
    }
  }

  /**
   * Button groups stacked on the same spot (Back to the Future has two identical ones, each with
   * half the buttons): a point that isn't one of this group's buttons belongs to the group below.
   */
  private groupBelow(e: MouseEvent): ButtonGroupElement | undefined {
    let past = false;
    for (const n of this.ctx.doc.elementsFromPoint(e.clientX, e.clientY)) {
      if (this.dom.contains(n)) {
        past = true;
        continue;
      }
      if (!past) continue;
      const el = ownerElement(n);
      if (el instanceof ButtonGroupElement) {
        if (el.buttonAt(e)) return el;
        continue;
      }
      // Anything else painted here hides what's below.
      if (n.tagName === 'CANVAS' && canvasPixels.has(n as HTMLCanvasElement)) {
        if (alphaAt(n as HTMLCanvasElement, e.clientX, e.clientY) > 0) return undefined;
        continue;
      }
      if (el && n.closest('.wmp-solid')) return undefined;
    }
    return undefined;
  }

  private hover(e: MouseEvent): void {
    const own = this.buttonAt(e);
    const below = own ? undefined : this.groupBelow(e);
    const b = own ?? below?.buttonAt(e);
    if (b !== this.hovered) {
      this.hovered?.setHover(false, e);
      this.hovered = b;
      b?.setHover(true, e);
    }
    this.dom.style.cursor = b?.enabled ? 'pointer' : '';
  }

  /** Presses this group's button at the point; false when there's none (or it's disabled). */
  private press(e: MouseEvent): boolean {
    const b = this.buttonAt(e);
    if (!b || !b.enabled || e.button !== 0) return false;
    e.stopPropagation();
    b.setPressing(true);
    b.fire('onmousedown', e);
    const up = (ev: MouseEvent) => {
      this.ctx.win.removeEventListener('mouseup', up);
      b.setPressing(false);
      b.fire('onmouseup', ev);
      // buttonAt() is out of bounds (no match) off the group, so this also covers "released outside".
      if (this.buttonAt(ev) === b) b.activate(ev);
    };
    this.ctx.win.addEventListener('mouseup', up);
    return true;
  }

  protected override wireMouse(): void {
    const d = this.dom;
    d.addEventListener('mousemove', (e) => this.hover(e));
    d.addEventListener('mouseleave', (e) => {
      this.hovered?.setHover(false, e);
      this.hovered = undefined;
    });
    d.addEventListener('mousedown', (e) => {
      // Neither this group nor one below: falls through to window dragging.
      if (!this.press(e)) this.groupBelow(e)?.press(e);
    });
  }

  override get dragsWindow() {
    return true;
  }
}

function blit(out: ImageData, src: Bitmap): void {
  const w = Math.min(out.width, src.width);
  const h = Math.min(out.height, src.height);
  for (let y = 0; y < h; y++) {
    const so = y * src.width * 4;
    out.data.set(src.data.subarray(so, so + w * 4), y * out.width * 4);
  }
}

function copyRegion(out: ImageData, src: Bitmap, region: Int32Array, mapWidth: number): void {
  for (const p of region) {
    const x = p % mapWidth;
    const y = (p / mapWidth) | 0;
    if (x >= out.width || y >= out.height || x >= src.width || y >= src.height) continue;
    const si = (y * src.width + x) * 4;
    if (src.data[si + 3] === 0) continue;
    const di = (y * out.width + x) * 4;
    out.data[di] = src.data[si];
    out.data[di + 1] = src.data[si + 1];
    out.data[di + 2] = src.data[si + 2];
    out.data[di + 3] = src.data[si + 3];
  }
}

// ───────── sliders ─────────

export class SliderElement extends WElement {
  private _min = 0;
  private _max = 100;
  private _value = 0;
  direction = 'horizontal';
  backgroundImage = '';
  foregroundImage = '';
  thumbImage = '';
  thumbHoverImage = '';
  thumbDownImage = '';
  thumbDisabledImage = '';
  disabledImage = '';
  transparencyColor = '';
  /** Keyed out of every slider picture too (springflower's volume bar is red around its wedge). */
  clippingColor = '';
  borderSize = 0;
  tiled = false;
  slide = true;
  invert = false;
  private bg!: HTMLCanvasElement;
  private fg!: HTMLCanvasElement;
  private thumb!: HTMLCanvasElement;
  private thumbHover = false;
  private dragging = false;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.bg = this.ctx.doc.createElement('canvas');
    this.fg = this.ctx.doc.createElement('canvas');
    this.thumb = this.ctx.doc.createElement('canvas');
    this.bg.className = 'wmp-slider-bg';
    this.fg.className = 'wmp-slider-fg';
    this.thumb.className = 'wmp-slider-thumb';
    d.append(this.bg, this.fg, this.thumb);
    // A slider takes presses anywhere in its box, painted or not (Grinch's seek bar is just a
    // thumb over art in the background, with see-through corners).
    d.classList.add('wmp-solid');
    return d;
  }

  get min(): number { return this._min; }
  set min(v: unknown) { this._min = num(v); this.invalidate(); }
  get max(): number { return this._max; }
  set max(v: unknown) { this._max = num(v, 100); this.invalidate(); }
  get value(): number { return this._value; }
  set value(v: unknown) {
    // While the user drags, scripts (e.g. currentPosition_onchange) must not move the thumb.
    if (!this.fromUser && this.ctx.isUserDriven(this, 'value')) return;
    const n = num(v);
    if (n === this._value) return;
    this._value = n;
    this.positionParts();
  }

  private get vertical() {
    return /^v/i.test(this.direction);
  }
  protected override naturalWidth() {
    return this.ctx.res.image(this.backgroundImage)?.width ?? this.ctx.res.image(this.foregroundImage)?.width ?? 100;
  }
  protected override naturalHeight() {
    const res = this.ctx.res;
    return res.image(this.backgroundImage)?.height ?? res.image(this.foregroundImage)?.height ?? res.image(this.thumbImage)?.height ?? 12;
  }

  private thumbName(): string {
    const res = this.ctx.res;
    const pick = (...n: string[]) => n.find((x) => x && res.image(x)) ?? '';
    if (!this._enabled) return pick(this.thumbDisabledImage, this.thumbImage);
    if (this.dragging) return pick(this.thumbDownImage, this.thumbHoverImage, this.thumbImage);
    if (this.thumbHover) return pick(this.thumbHoverImage, this.thumbImage);
    return pick(this.thumbImage);
  }

  override render(): void {
    const res = this.ctx.res;
    const keys = [parseColor(this.transparencyColor), parseColor(this.clippingColor), ...this.inheritedKeys()];
    const w = Math.round(this.width);
    const h = Math.round(this.height);
    const bgName = !this._enabled && res.image(this.disabledImage) ? this.disabledImage : this.backgroundImage;
    this.drawStretched(this.bg, res.keyed(bgName, keys), w, h);
    this.drawStretched(this.fg, res.keyed(this.foregroundImage, keys), w, h);
    const t = res.keyed(this.thumbName(), keys);
    if (t) {
      putBitmap(this.thumb, t);
      this.thumb.style.display = '';
    } else {
      this.thumb.style.display = 'none';
      this.thumb.width = 0;
      this.thumb.height = 0;
    }
    this.positionParts();
  }

  private drawStretched(c: HTMLCanvasElement, bmp: Bitmap | undefined, w: number, h: number): void {
    if (!bmp || !w || !h) {
      c.style.display = 'none';
      return;
    }
    c.style.display = '';
    if (this.tiled && (bmp.width < w || bmp.height < h)) {
      const oc = new OffscreenCanvas(w, h);
      const g = oc.getContext('2d', { willReadFrequently: true })!;
      const tmp = new OffscreenCanvas(bmp.width, bmp.height);
      tmp.getContext('2d')!.putImageData(new ImageData(bmp.data, bmp.width, bmp.height), 0, 0);
      g.fillStyle = g.createPattern(tmp, 'repeat')!;
      g.fillRect(0, 0, w, h);
      putBitmap(c, g.getImageData(0, 0, w, h));
    } else {
      putBitmap(c, bmp);
    }
  }

  private frac(): number {
    const range = this._max - this._min;
    const f = range ? (this._value - this._min) / range : 0;
    const clamped = Math.max(0, Math.min(1, f));
    return this.invert ? 1 - clamped : clamped;
  }

  private positionParts(): void {
    if (this.ctx.initializing) return;
    const w = this.width;
    const h = this.height;
    const tw = this.thumb.width;
    const th = this.thumb.height;
    const f = this.frac();
    if (this.vertical) {
      const m = this.thumbMargin(th);
      const avail = Math.max(0, h - 2 * m);
      const y = m - th / 2 + (1 - f) * avail;
      this.thumb.style.left = `${Math.round((w - tw) / 2)}px`;
      this.thumb.style.top = `${Math.round(y)}px`;
      this.fg.style.clipPath = `inset(${Math.round(y + th / 2)}px 0 0 0)`;
    } else {
      const m = this.thumbMargin(tw);
      const avail = Math.max(0, w - 2 * m);
      const x = m - tw / 2 + f * avail;
      this.thumb.style.left = `${Math.round(x)}px`;
      this.thumb.style.top = `${Math.round((h - th) / 2)}px`;
      this.fg.style.clipPath = `inset(0 ${Math.max(0, Math.round(w - x - tw / 2))}px 0 0)`;
    }
  }

  /**
   * How close the thumb's centre comes to either end. borderSize is that distance in WMP (most
   * skins set it to half the thumb: Beck's 95 px video sliders with a 32 px thumb and border 16,
   * 9SeriesDefault's EQ); a smaller border still keeps the thumb inside the slider.
   */
  private thumbMargin(thumb: number): number {
    return Math.max(num(this.borderSize), thumb / 2);
  }

  private valueFromPointer(e: MouseEvent): number {
    const r = this.dom.getBoundingClientRect();
    let f: number;
    if (this.vertical) {
      const m = this.thumbMargin(this.thumb.height);
      f = 1 - (e.clientY - r.top - m) / Math.max(1, r.height - 2 * m);
    } else {
      const m = this.thumbMargin(this.thumb.width);
      f = (e.clientX - r.left - m) / Math.max(1, r.width - 2 * m);
    }
    f = Math.max(0, Math.min(1, f));
    if (this.invert) f = 1 - f;
    return this._min + f * (this._max - this._min);
  }

  /** Seeking on every mouse move stutters; commit position changes on release. */
  private get commitOnRelease(): boolean {
    return /^(SEEK|PROGRESS)/.test(this.tag) || /currentposition/i.test(this.bindingExpr);
  }
  /** Expression of the `value` binding, set by the runtime. */
  bindingExpr = '';

  protected override wireMouse(): void {
    const d = this.dom;
    this.thumb.addEventListener('mouseenter', () => {
      this.thumbHover = true;
      this.invalidate();
    });
    this.thumb.addEventListener('mouseleave', () => {
      this.thumbHover = false;
      this.invalidate();
    });
    d.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      if (!this._enabled) return;
      this.dragging = true;
      this.ctx.setUserDriven(this, 'value', true);
      this.fire('ondragstart', e);
      this.fire('onmousedown', e);
      const apply = (ev: MouseEvent, final: boolean) => {
        this.userSet(this.valueFromPointer(ev));
        if (final || !this.commitOnRelease) {
          this.ctx.writeBack(this, 'value', this._value);
          this.fire('onchange', ev);
        }
      };
      apply(e, false);
      this.invalidate();
      const move = (ev: MouseEvent) => apply(ev, false);
      const up = (ev: MouseEvent) => {
        this.ctx.win.removeEventListener('mousemove', move);
        this.ctx.win.removeEventListener('mouseup', up);
        apply(ev, true);
        this.dragging = false;
        this.ctx.setUserDriven(this, 'value', false);
        this.fire('ondragend', ev);
        this.fire('onmouseup', ev);
        this.invalidate();
      };
      this.ctx.win.addEventListener('mousemove', move);
      this.ctx.win.addEventListener('mouseup', up);
    });
    d.addEventListener('wheel', (e) => {
      if (!this._enabled || this.commitOnRelease) return;
      const step = (this._max - this._min) / 20;
      this.value = Math.max(this._min, Math.min(this._max, this._value + (e.deltaY < 0 ? step : -step)));
      this.ctx.writeBack(this, 'value', this._value);
      this.fire('onchange');
    });
  }

  override get dragsWindow() {
    return false;
  }
}

/** Slider drawn from a strip of frames, positioned through a grayscale map. */
export class CustomSliderElement extends WElement {
  private _min = 0;
  private _max = 100;
  private _value = 0;
  image = '';
  positionImage = '';
  hoverImage = '';
  downImage = '';
  transparencyColor = '';
  private canvas!: HTMLCanvasElement;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.canvas = this.ctx.doc.createElement('canvas');
    d.appendChild(this.canvas);
    return d;
  }

  get min(): number { return this._min; }
  set min(v: unknown) { this._min = num(v); this.invalidate(); }
  get max(): number { return this._max; }
  set max(v: unknown) { this._max = num(v, 100); this.invalidate(); }
  get value(): number { return this._value; }
  set value(v: unknown) {
    // While the user drags, scripts (e.g. currentPosition_onchange) must not move the thumb.
    if (!this.fromUser && this.ctx.isUserDriven(this, 'value')) return;
    const n = num(v);
    if (n === this._value) return;
    this._value = n;
    this.invalidate();
  }

  protected override naturalWidth() {
    return this.ctx.res.image(this.positionImage)?.width ?? this.ctx.res.image(this.image)?.height ?? 0;
  }
  protected override naturalHeight() {
    return this.ctx.res.image(this.positionImage)?.height ?? this.ctx.res.image(this.image)?.height ?? 0;
  }

  override render(): void {
    const img = this.ctx.res.keyed(this.image, [parseColor(this.transparencyColor), ...this.inheritedKeys()]);
    // One frame is positionImage's size when there is one (Ice's EQ: 5x65 frames in a 5x715
    // strip, on sliders declared 20x140); else the element's.
    const pos = this.ctx.res.image(this.positionImage);
    const w = Math.round(pos?.width ?? this.width);
    const h = Math.round(pos?.height ?? this.height);
    if (!img || !w || !h) return;
    // Frames are laid out side by side (or stacked, if the strip is taller than wide).
    const horizontal = img.width >= img.height ? img.width > w : false;
    const frames = Math.max(1, horizontal ? Math.round(img.width / w) : Math.round(img.height / h));
    const range = this._max - this._min;
    const f = range ? Math.max(0, Math.min(1, (this._value - this._min) / range)) : 0;
    const idx = Math.min(frames - 1, Math.round(f * (frames - 1)));
    const out = new ImageData(w, h);
    const sx = horizontal ? idx * w : 0;
    const sy = horizontal ? 0 : idx * h;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const si = ((sy + y) * img.width + sx + x) * 4;
        const di = (y * w + x) * 4;
        if (sy + y >= img.height || sx + x >= img.width) continue;
        out.data[di] = img.data[si];
        out.data[di + 1] = img.data[si + 1];
        out.data[di + 2] = img.data[si + 2];
        out.data[di + 3] = img.data[si + 3];
      }
    }
    putBitmap(this.canvas, out);
  }

  private valueAt(e: MouseEvent): number | undefined {
    const pos = this.ctx.res.image(this.positionImage);
    if (!pos) return undefined;
    const r = this.dom.getBoundingClientRect();
    const [red, g, b] = pixelAt(pos, e.clientX - r.left, e.clientY - r.top);
    if (red < 0) return undefined;
    const gray = (red + g + b) / 3;
    return this._min + (gray / 255) * (this._max - this._min);
  }

  protected override wireMouse(): void {
    this.dom.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const v0 = this.valueAt(e);
      if (v0 === undefined) return;
      e.stopPropagation();
      if (!this._enabled) return;
      this.ctx.setUserDriven(this, 'value', true);
      const apply = (ev: MouseEvent) => {
        const v = this.valueAt(ev);
        if (v === undefined) return;
        this.userSet(v);
        this.ctx.writeBack(this, 'value', v);
        this.fire('onchange', ev);
      };
      apply(e);
      const move = (ev: MouseEvent) => apply(ev);
      const up = () => {
        this.ctx.win.removeEventListener('mousemove', move);
        this.ctx.win.removeEventListener('mouseup', up);
        this.ctx.setUserDriven(this, 'value', false);
      };
      this.ctx.win.addEventListener('mousemove', move);
      this.ctx.win.addEventListener('mouseup', up);
    });
  }

  override get dragsWindow() {
    return false;
  }
}

// ───────── text ─────────

/**
 * Windows symbol fonts that skins draw buttons with (Colorchooser's transport is Webdings text:
 * " 4 " is play). Other systems don't have them, so their media and window glyphs are drawn as
 * Unicode symbols in an ordinary font instead.
 */
const SYMBOL_FONTS: Record<string, Record<string, string>> = {
  webdings: {
    '3': '◀', '4': '▶', '5': '▲', '6': '▼', '7': '⏪', '8': '⏩', '9': '⏮', ':': '⏭', ';': '⏸', '<': '⏹', '=': '⏺',
  },
  marlett: { '0': '🗕', '1': '🗖', '2': '🗗', '3': '◀', '4': '▶', '5': '▲', '6': '▼', r: '✕', a: '✓' },
};

export class TextElement extends WElement {
  private _value = '';
  private _fg = 'black';
  private _bg = '';
  private _hoverFg = '';
  private _hoverBg = '';
  private _fontFace = 'Tahoma';
  private _fontSize = 8;
  private _fontStyle = '';
  private _hoverFontStyle = '';
  private _justification = 'left';
  private _scrolling = false;
  scrollingAmount = 1;
  scrollingDelay = 50;
  private _wordWrap = false;
  truncate = false;
  private span!: HTMLSpanElement;
  private scrollTimer = 0;
  private scrollX = 0;
  private hovering = false;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.span = this.ctx.doc.createElement('span');
    d.appendChild(this.span);
    return d;
  }

  /** The value as drawn: symbol-font characters become the Unicode symbols they show. */
  private shownText(): string {
    const map = SYMBOL_FONTS[this._fontFace.toLowerCase()];
    return map ? [...this._value].map((c) => map[c] ?? c).join('') : this._value;
  }

  get value(): string { return this._value; }
  set value(v: unknown) {
    const s = str(v);
    if (s === this._value) return;
    this._value = s;
    this.span.textContent = this.shownText();
    if (!this._width) this.applyBox();
    this.updateScrolling();
  }
  get foregroundColor(): string { return this._fg; }
  set foregroundColor(v: unknown) { this._fg = str(v); this.applyStyle(); }
  get backgroundColor(): string { return this._bg; }
  set backgroundColor(v: unknown) { this._bg = str(v); this.applyStyle(); }
  get hoverForegroundColor(): string { return this._hoverFg; }
  set hoverForegroundColor(v: unknown) { this._hoverFg = str(v); }
  get hoverBackgroundColor(): string { return this._hoverBg; }
  set hoverBackgroundColor(v: unknown) { this._hoverBg = str(v); }
  get fontFace(): string { return this._fontFace; }
  set fontFace(v: unknown) {
    this._fontFace = str(v);
    this.span.textContent = this.shownText();
    this.applyStyle();
  }
  get fontSize(): number { return this._fontSize; }
  set fontSize(v: unknown) { this._fontSize = num(v, 8); this.applyStyle(); }
  get fontStyle(): string { return this._fontStyle; }
  set fontStyle(v: unknown) { this._fontStyle = str(v); this.applyStyle(); }
  get hoverFontStyle(): string { return this._hoverFontStyle; }
  set hoverFontStyle(v: unknown) { this._hoverFontStyle = str(v); }
  get justification(): string { return this._justification; }
  set justification(v: unknown) { this._justification = str(v).toLowerCase(); this.applyStyle(); }
  get scrolling(): boolean { return this._scrolling; }
  set scrolling(v: unknown) { this._scrolling = bool(v); this.updateScrolling(); }
  get wordWrap(): boolean { return this._wordWrap; }
  set wordWrap(v: unknown) { this._wordWrap = bool(v); this.applyStyle(); }
  get textWidth() { return this.span.offsetWidth; }

  protected override naturalWidth() {
    return Math.ceil(this.span.offsetWidth) || 0;
  }
  protected override naturalHeight() {
    return Math.ceil(this._fontSize * 1.6);
  }

  private applyStyle(): void {
    const s = this.dom.style;
    const style = (this.hovering && this._hoverFontStyle ? this._hoverFontStyle : this._fontStyle).toLowerCase();
    const fg = this.hovering && this._hoverFg ? this._hoverFg : this._fg;
    const bg = this.hovering && this._hoverBg ? this._hoverBg : this._bg;
    s.color = cssColor(fg);
    s.backgroundColor = bg ? cssColor(bg) : 'transparent';
    s.fontFamily = SYMBOL_FONTS[this._fontFace.toLowerCase()] ? 'Tahoma, Verdana, sans-serif' : `"${this._fontFace}", Tahoma, Verdana, sans-serif`;
    s.fontSize = `${this._fontSize}pt`;
    s.fontWeight = style.includes('bold') ? 'bold' : 'normal';
    s.fontStyle = style.includes('italic') ? 'italic' : 'normal';
    s.textDecoration = style.includes('underline') ? 'underline' : 'none';
    s.textAlign = this._justification === 'center' ? 'center' : this._justification === 'right' ? 'right' : 'left';
    s.whiteSpace = this._wordWrap ? 'normal' : 'nowrap';
    s.textOverflow = this.truncate ? 'ellipsis' : 'clip';
    this.dom.classList.toggle('wmp-solid', !!bg);
  }

  override finishInit(): void {
    this.applyStyle();
    super.finishInit();
    this.updateScrolling();
  }

  private updateScrolling(): void {
    clearInterval(this.scrollTimer);
    this.span.style.transform = '';
    this.scrollX = 0;
    if (!this._scrolling || this.ctx.initializing) return;
    this.ctx.win.requestAnimationFrame(() => {
      const overflow = this.span.offsetWidth > this.dom.clientWidth;
      if (!overflow) return;
      this.span.style.paddingRight = '40px';
      this.scrollTimer = window.setInterval(() => {
        this.scrollX -= Math.max(1, num(this.scrollingAmount, 1));
        if (-this.scrollX > this.span.offsetWidth) this.scrollX = this.dom.clientWidth;
        this.span.style.transform = `translateX(${this.scrollX}px)`;
      }, Math.max(16, num(this.scrollingDelay, 50)));
    });
  }

  protected override wireMouse(): void {
    super.wireMouse();
    this.dom.addEventListener('mouseenter', () => {
      this.hovering = true;
      if (this._hoverFg || this._hoverBg || this._hoverFontStyle) this.applyStyle();
    });
    this.dom.addEventListener('mouseleave', () => {
      this.hovering = false;
      if (this._hoverFg || this._hoverBg || this._hoverFontStyle) this.applyStyle();
    });
  }

  override destroy(): void {
    clearInterval(this.scrollTimer);
    super.destroy();
  }
}

// ───────── video, effects, playlist ─────────

export class VideoElement extends WElement {
  private _bg = 'black';
  maintainAspectRatio = true;
  shrinkToFit = true;
  // WMP defaults this to false (small videos stay at their native size). We default to
  // filling the area, which is what people expect today; skins that say false get WMP's look.
  stretchToFit = true;
  /** Percent of the native size. Applied only when the video isn't shrunk or stretched to fit. */
  zoom = 100;
  windowless = false;
  get fullScreen(): boolean { return this.ctx.core.fullscreen; }
  set fullScreen(v: unknown) { this.ctx.core.requestFullscreen(v === true || v === 'true' || v === 1); }

  // Skins often have several VIDEO elements (a hidden one in the main view that only
  // fires onvideostart, a real one in a video window), so each one mirrors the single
  // playback element onto its own canvas instead of re-parenting it.
  private canvas!: HTMLCanvasElement;
  private raf = 0;

  constructor(ctx: ViewContext, node: WmsNode, parentEl?: WElement) {
    super(ctx, node, parentEl);
    this.dom.classList.add('wmp-solid');
    this.dom.style.backgroundColor = cssColor(this._bg);
    // As in WMP: double-clicking the picture goes fullscreen.
    this.dom.addEventListener('dblclick', () => this.ctx.core.requestFullscreen(true));
  }
  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.canvas = this.ctx.doc.createElement('canvas');
    this.canvas.className = 'wmp-video-canvas';
    d.appendChild(this.canvas);
    return d;
  }
  get backgroundColor(): string { return this._bg; }
  set backgroundColor(v: unknown) { this._bg = str(v); this.dom.style.backgroundColor = cssColor(v); }
  override render(): void {
    if (!this.raf) this.raf = this.ctx.win.requestAnimationFrame(this.draw);
  }
  private draw = () => {
    this.raf = this.ctx.win.requestAnimationFrame(this.draw);
    const m = this.ctx.core.media;
    const w = Math.max(1, Math.round(this.width));
    const h = Math.max(1, Math.round(this.height));
    if (!this._visible || !m.videoWidth) {
      if (this.canvas.width !== 1) this.canvas.width = this.canvas.height = 1;
      return;
    }
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
    const g = this.canvas.getContext('2d')!;
    const vw = m.videoWidth;
    const vh = m.videoHeight;
    const z = num(this.zoom) > 0 ? num(this.zoom) / 100 : 1;
    const tooBig = vw * z > w || vh * z > h;
    const fits = (tooBig && bool(this.shrinkToFit)) || (!tooBig && bool(this.stretchToFit));
    let dw = vw * z;
    let dh = vh * z;
    if (fits && !bool(this.maintainAspectRatio)) {
      dw = w;
      dh = h;
    } else if (fits) {
      const s = Math.min(w / vw, h / vh);
      dw = vw * s;
      dh = vh * s;
    }
    g.clearRect(0, 0, w, h);
    g.drawImage(m, (w - dw) / 2, (h - dh) / 2, dw, dh);
    // The picture is copied, so the <video>'s own subtitle rendering isn't: draw them here.
    const sub = this.ctx.core.subtitleText;
    if (sub) drawSubtitle(g, sub, w, h);
  };
  override destroy(): void {
    this.ctx.win.cancelAnimationFrame(this.raf);
    super.destroy();
  }
}

// MilkDrop (Butterchurn, see skins/html/milkdrop.ts) stands in for WMP's own plug-in
// visualizations; its presets are the effect's presets. The chosen effect is remembered.
const EFFECT_TYPES = ['Bars', 'Ocean Mist', 'Scope', 'MilkDrop'];
const MILKDROP = EFFECT_TYPES.indexOf('MilkDrop');
const EFFECT_KEY = 'wmp.effect';
const savedEffect = (): number => {
  try {
    const i = EFFECT_TYPES.indexOf(localStorage.getItem(EFFECT_KEY) ?? '');
    return i < 0 ? 0 : i;
  } catch {
    return 0;
  }
};

export class EffectsElement extends WElement {
  private canvas!: HTMLCanvasElement;
  private raf = 0;
  private _type = savedEffect();
  private _fg = '';
  private _bg = 'black';
  /** MilkDrop, once loaded (null while loading, or when WebGL 2 isn't there). */
  private md: Milkdrop | null = null;
  private mdState: 'none' | 'loading' | 'failed' = 'none';
  private mdWave = new Uint8Array(1);
  /** The canvas holds a MilkDrop frame (resizing it wipes it). */
  private mdDrawn = false;
  private offTrack: (() => void) | null = null;
  allowAll = true;
  windowed = true;
  fullScreen = false;
  private _clippingImage = '';
  private _clippingColor = '';
  /** Shapes the effect (holiday_skin's snow globe): see applyClip(). */
  get clippingImage(): string { return this._clippingImage; }
  set clippingImage(v: unknown) { this._clippingImage = str(v); this.invalidate(); }
  get clippingColor(): string { return this._clippingColor; }
  set clippingColor(v: unknown) { this._clippingColor = str(v); this.invalidate(); }
  private bins = new Uint8Array(1024);
  private peaks = new Float32Array(64);

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.canvas = this.ctx.doc.createElement('canvas');
    d.appendChild(this.canvas);
    d.classList.add('wmp-solid');
    return d;
  }

  get foregroundColor(): string { return this._fg; }
  set foregroundColor(v: unknown) { this._fg = str(v); }
  get backgroundColor(): string { return this._bg; }
  set backgroundColor(v: unknown) { this._bg = str(v); this.dom.style.backgroundColor = cssColor(v); }
  private get type(): number { return this._type; }
  private set type(i: number) {
    if (i === this._type) return;
    this._type = i;
    try {
      localStorage.setItem(EFFECT_KEY, EFFECT_TYPES[i]);
    } catch {
      /* ignore */
    }
    if (i !== MILKDROP) this.dropMilkdrop();
  }
  private get onMilkdrop(): boolean { return this.type === MILKDROP && !!this.md; }
  private presetIndex(): number { return this.md ? Math.max(0, this.md.presets.indexOf(this.md.preset)) : 0; }
  private selectPreset(i: number): void {
    const p = this.md?.presets;
    if (p?.length) this.md!.select(p[((i % p.length) + p.length) % p.length]);
  }
  get effectCount() { return EFFECT_TYPES.length; }
  get currentEffectType(): string { return EFFECT_TYPES[this.type]; }
  set currentEffectType(v: unknown) {
    const i = EFFECT_TYPES.findIndex((t) => t.toLowerCase() === str(v).toLowerCase());
    if (i >= 0) this.type = i;
  }
  get effectType(): string { return this.currentEffectType; }
  set effectType(v: unknown) { this.currentEffectType = v; }
  get currentEffectTitle() { return this.currentEffectType; }
  get currentEffect(): number { return this.type; }
  set currentEffect(v: unknown) { this.type = Math.abs(num(v)) % EFFECT_TYPES.length; }
  get currentPreset(): number { return this.presetIndex(); }
  set currentPreset(v: unknown) { this.selectPreset(Math.abs(num(v))); }
  get currentPresetTitle() { return this.onMilkdrop ? this.md!.preset : this.currentEffectType; }
  get presetCount() { return this.onMilkdrop ? this.md!.presets.length : 1; }
  get preset(): number { return this.currentPreset; }
  set preset(v: unknown) { this.currentPreset = v; }
  /** As WMP: the next preset, and after the effect's last one the next effect. */
  next(): void {
    if (this.onMilkdrop && this.presetIndex() < this.md!.presets.length - 1) return this.selectPreset(this.presetIndex() + 1);
    this.nextEffect();
  }
  previous(): void {
    if (this.onMilkdrop && this.presetIndex() > 0) return this.selectPreset(this.presetIndex() - 1);
    this.previousEffect();
  }
  nextEffect(): void { this.type = (this.type + 1) % EFFECT_TYPES.length; }
  previousEffect(): void { this.type = (this.type - 1 + EFFECT_TYPES.length) % EFFECT_TYPES.length; }
  nextPreset(): void {
    if (this.onMilkdrop) this.selectPreset(this.presetIndex() + 1);
    else this.nextEffect();
  }
  previousPreset(): void {
    if (this.onMilkdrop) this.selectPreset(this.presetIndex() - 1);
    else this.previousEffect();
  }
  getEffectTitle(i: number): string { return EFFECT_TYPES[num(i)] ?? ''; }
  getEffectType(i: number): string { return EFFECT_TYPES[num(i)] ?? ''; }
  getPresetTitle(i?: unknown): string {
    return this.onMilkdrop ? this.md!.presets[i === undefined ? this.presetIndex() : num(i)] ?? '' : this.currentEffectType;
  }

  override render(): void {
    const w = Math.max(1, Math.round(this.width));
    const h = Math.max(1, Math.round(this.height));
    this.canvas.width = w * 2;
    this.canvas.height = h * 2;
    this.mdDrawn = false;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.applyClip(w, h);
    if (!this.raf) this.raf = this.ctx.win.requestAnimationFrame(this.draw);
  }

  /**
   * clippingImage: the effect shows (and takes clicks) only where that picture isn't
   * clippingColor (magenta by default), stretched over the element.
   */
  private applyClip(w: number, h: number): void {
    const clip = this.ctx.res.image(this._clippingImage);
    const s = this.dom.style;
    if (!clip) {
      s.maskImage = '';
      canvasPixels.delete(this.canvas);
      this.dom.classList.add('wmp-solid');
      return;
    }
    const key = parseColor(this._clippingColor) ?? ([255, 0, 255] as RGB);
    const mask = new ImageData(clip.width, clip.height);
    for (let i = 0; i < mask.data.length; i += 4) {
      const out = clip.data[i] === key[0] && clip.data[i + 1] === key[1] && clip.data[i + 2] === key[2];
      mask.data[i + 3] = out ? 0 : 255;
    }
    const c = this.ctx.doc.createElement('canvas');
    c.width = clip.width;
    c.height = clip.height;
    c.getContext('2d')!.putImageData(mask, 0, 0);
    s.maskImage = `url(${c.toDataURL()})`;
    s.maskSize = `${w}px ${h}px`;
    s.maskRepeat = 'no-repeat';
    // Hit tests read the mask as the canvas's pixels (the frames drawn on it never are).
    canvasPixels.set(this.canvas, mask);
    this.dom.classList.remove('wmp-solid');
  }

  private draw = () => {
    this.raf = this.ctx.win.requestAnimationFrame(this.draw);
    if (!this._visible) return;
    const c = this.canvas;
    const g = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    // MilkDrop clears for itself: stopped, it keeps its last frame.
    if (this.type === MILKDROP) return this.drawMilkdrop(g, w, h);
    g.clearRect(0, 0, w, h);
    const core = this.ctx.core;
    if (this.bins.length !== core.analyserBins) this.bins = new Uint8Array(core.analyserBins);
    const fg = parseColor(this._fg);
    const color = (a: number, i = 0) => (fg ? `rgba(${fg.join(',')},${a})` : `hsla(${190 + i * 2},90%,60%,${a})`);
    if (EFFECT_TYPES[this.type] === 'Scope') {
      if (!core.waveform(this.bins)) return;
      g.strokeStyle = color(1);
      g.lineWidth = 2;
      g.beginPath();
      for (let i = 0; i < this.bins.length; i += 4) {
        const x = (i / this.bins.length) * w;
        const y = (this.bins[i] / 255) * h;
        if (i) g.lineTo(x, y);
        else g.moveTo(x, y);
      }
      g.stroke();
      return;
    }
    if (!core.frequencies(this.bins)) return;
    // Bars at least ~6 device px wide: small effect areas (Goo's is 63 px) get fewer bars.
    const n = Math.max(4, Math.min(64, Math.floor(w / 6)));
    if (this.peaks.length !== n) this.peaks = new Float32Array(n);
    const bw = w / n;
    const gap = bw >= 5 ? Math.max(1, Math.round(bw * 0.2)) : 0;
    const hueStep = 128 / n; // same colour sweep whatever the bar count
    const mist = EFFECT_TYPES[this.type] === 'Ocean Mist';
    for (let i = 0; i < n; i++) {
      const bin = core.bandBin(i, n);
      const v = this.bins[bin] / 255;
      this.peaks[i] = Math.max(v, this.peaks[i] - 0.015);
      const bh = v * h;
      const hue = i * hueStep / 2;
      if (mist) {
        const grad = g.createLinearGradient(0, h, 0, h - bh);
        grad.addColorStop(0, color(0.9, hue));
        grad.addColorStop(1, color(0.05, hue));
        g.fillStyle = grad;
        g.fillRect(i * bw, h - bh, bw + 1, bh);
      } else {
        g.fillStyle = color(0.9, hue);
        g.fillRect(i * bw + gap / 2, h - bh, bw - gap, bh);
        g.fillStyle = color(1, hue);
        g.fillRect(i * bw + gap / 2, h - this.peaks[i] * h - 2, bw - gap, 2);
      }
    }
  };

  /** Butterchurn draws at CSS pixels x the screen's scale; each frame is copied onto the canvas. */
  private drawMilkdrop(g: CanvasRenderingContext2D, w: number, h: number): void {
    const core = this.ctx.core;
    const dpr = Math.min(2, this.ctx.win.devicePixelRatio || 1);
    const mw = Math.max(1, Math.round((w / 2) * dpr));
    const mh = Math.max(1, Math.round((h / 2) * dpr));
    if (!this.md) {
      g.clearRect(0, 0, w, h);
      if (this.mdState === 'failed') {
        // No WebGL 2: back to the bars.
        this.type = 0;
        return;
      }
      if (this.mdState === 'none') {
        this.mdState = 'loading';
        loadMilkdrop().then(
          (mod) => {
            if (this.mdState !== 'loading') return;
            try {
              this.md = mod.createMilkdrop(mw, mh);
              this.mdState = 'none';
              const t = core.current;
              if (t) this.md.title(t.title || t.fileName || '');
              this.offTrack ??= core.on('track', () => {
                const c = core.current;
                if (c) this.md?.title(c.title || c.fileName || '');
              });
            } catch (err) {
              console.warn('[milkdrop] no WebGL 2', err);
              this.mdState = 'failed';
            }
          },
          (err) => {
            console.warn('[milkdrop] failed to load', err);
            this.mdState = 'failed';
          },
        );
      }
      return;
    }
    const md = this.md;
    // Nothing plays: the picture stands still (its last frame) instead of animating to silence.
    if (!core.isPlaying && this.mdDrawn) return;
    if (this.mdWave.length !== core.analyserBins * 2) this.mdWave = new Uint8Array(core.analyserBins * 2);
    const bmp = md.frame(core.waveform(this.mdWave) ? this.mdWave : null);
    if (bmp.width !== mw || bmp.height !== mh) md.resize(mw, mh);
    g.clearRect(0, 0, w, h);
    g.drawImage(bmp, 0, 0, w, h);
    this.mdDrawn = true;
    bmp.close();
  }

  private dropMilkdrop(): void {
    this.mdDrawn = false;
    this.md?.dispose();
    this.md = null;
    if (this.mdState === 'loading') this.mdState = 'none';
    this.offTrack?.();
    this.offTrack = null;
  }

  override destroy(): void {
    this.ctx.win.cancelAnimationFrame(this.raf);
    this.dropMilkdrop();
    this.mdState = 'failed';
    super.destroy();
  }
}

/** The skin's PLAYLIST elements: their colours dress the YouTube Music panel (libraryWindow.ts). */
export const livePlaylists = new Set<PlaylistElement>();

export class PlaylistElement extends WElement {
  private list!: HTMLDivElement;
  private _fg = 'black';
  private _bg = 'white';
  itemPlayingColor = 'blue';
  itemPlayingBackgroundColor = '';
  itemSelectedColor = 'white';
  itemSelectedBackgroundColor = 'navy';
  fontFace = 'Tahoma';
  fontSize = 8;
  columns = '';
  allowColumnSort = false;
  dropDownVisible = false;
  private selected = -1;
  private off?: () => void;

  constructor(ctx: ViewContext, node: WmsNode, parentEl?: WElement) {
    super(ctx, node, parentEl);
    this.dom.classList.add('wmp-solid');
    this.off = ctx.core.onAny(() => this.invalidate());
    livePlaylists.add(this);
  }

  /** The panel's colours and font, as this playlist shows its own rows. */
  libraryTheme(): { bg: string; fg: string; selBg: string; selFg: string; font: string } {
    return {
      bg: cssColor(this._bg),
      fg: cssColor(this._fg),
      selBg: cssColor(this.itemSelectedBackgroundColor),
      selFg: cssColor(this.itemSelectedColor),
      font: `${num(this.fontSize, 8)}pt "${this.fontFace}", Tahoma, sans-serif`,
    };
  }

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.list = this.ctx.doc.createElement('div');
    this.list.className = 'wmp-playlist-items';
    d.appendChild(this.list);
    return d;
  }

  get foregroundColor(): string { return this._fg; }
  set foregroundColor(v: unknown) { this._fg = str(v); this.invalidate(); }
  get backgroundColor(): string { return this._bg; }
  set backgroundColor(v: unknown) { this._bg = str(v); this.invalidate(); }
  get selectedCount() { return this.selected >= 0 ? 1 : 0; }
  getNextSelectedItem(i: number): number { return num(i) < this.selected ? this.selected : -1; }
  setSelectedState(i: number, on: unknown): void { this.selected = bool(on) ? num(i) : -1; this.invalidate(); }
  getSelectedState(i: number): boolean { return num(i) === this.selected; }
  deleteSelected(): void {}
  // Column layout API: we render a single column, so these are accepted and ignored.
  setColumnResizeMode(): void {}
  setColumnWidth(): void {}
  getColumnWidth(): number { return Math.round(this.width); }
  getColumnCount(): number { return 1; }
  getColumnAttribute(): string { return 'Title'; }
  setColumnAttribute(): void {}
  get count(): number { return this.ctx.core.playlist.length; }
  /** The playlist shown: always the current one (skins read its count and items). */
  get playlist(): unknown { return (this.ctx.player as { currentPlaylist: unknown }).currentPlaylist; }
  set playlist(_v: unknown) {}
  get selectedItem(): number { return this.selected; }
  ensureVisible(): void {}
  invertSelection(): void {}
  selectAll(): void {}
  deselectAll(): void { this.selected = -1; this.invalidate(); }
  moveSelectedUp(): void {}
  moveSelectedDown(): void {}
  sortColumn(): void {}

  private renderedKey = '';
  override render(): void {
    const core = this.ctx.core;
    this.dom.style.backgroundColor = cssColor(this._bg);
    this.dom.style.color = cssColor(this._fg);
    this.dom.style.fontFamily = `"${this.fontFace}", Tahoma, sans-serif`;
    this.dom.style.fontSize = `${num(this.fontSize, 8)}pt`;
    const key = `${core.playlist.length}|${core.index}|${this.selected}`;
    if (key === this.renderedKey) return;
    this.renderedKey = key;
    this.list.replaceChildren(
      ...core.playlist.map((t, i) => {
        const row = this.ctx.doc.createElement('div');
        row.className = 'wmp-playlist-item';
        row.textContent = `${i + 1}. ${t.artist ? t.artist + ' - ' : ''}${t.title}`;
        if (i === core.index) {
          row.style.color = cssColor(this.itemPlayingColor);
          if (this.itemPlayingBackgroundColor) row.style.backgroundColor = cssColor(this.itemPlayingBackgroundColor);
        }
        if (i === this.selected) {
          row.style.color = cssColor(this.itemSelectedColor);
          row.style.backgroundColor = cssColor(this.itemSelectedBackgroundColor);
        }
        row.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          this.selected = i;
          this.invalidate();
        });
        row.addEventListener('dblclick', () => core.load(i, true));
        return row;
      }),
    );
  }

  override get dragsWindow() {
    return false;
  }

  override destroy(): void {
    this.off?.();
    livePlaylists.delete(this);
    super.destroy();
  }
}

// ───────── non-visual ─────────

export class NonVisualElement extends WElement {
  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    d.className = 'wmp-virtual';
    return d;
  }
  protected override wireMouse(): void {}
}

/** <PLAYER>: its attributes are player event handlers. */
export class PlayerElement extends NonVisualElement {}

/** WMP-style equalizer presets: 10 bands (31 Hz … 16 kHz), dB. */
const EQ_PRESETS: [string, number[]][] = [
  ['Custom', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  ['Rock', [5, 3, 1, -1, -2, -1, 1, 3, 5, 6]],
  ['Rap', [5, 4, 1, -1, -1, 1, 2, 1, 2, 3]],
  ['Grunge', [4, 3, 0, -2, 0, 2, 3, 1, 3, 4]],
  ['Metal', [6, 4, 1, 0, -1, 1, 3, 4, 5, 5]],
  ['Dance', [6, 5, 2, 0, -1, 0, 2, 3, 4, 4]],
  ['Country', [2, 1, 0, 1, 2, 3, 3, 2, 2, 3]],
  ['Jazz', [3, 2, 1, 2, -1, -1, 0, 1, 2, 3]],
  ['Speech', [-3, -2, 0, 2, 4, 4, 3, 1, -1, -3]],
  ['Classical', [4, 3, 2, 1, -1, -1, 0, 2, 3, 4]],
  ['Blues', [3, 2, 1, 0, -1, 0, 1, 2, 3, 3]],
  ['Oldies', [-2, 0, 2, 3, 3, 2, 1, 0, -1, -2]],
  ['Reggae', [4, 3, 0, -2, 0, 2, 3, 2, 1, 1]],
  ['Opera', [-1, 0, 1, 3, 4, 3, 2, 1, 0, -1]],
  ['Swing', [2, 1, 0, 1, 2, 2, 1, 1, 2, 2]],
  ['Acoustic', [4, 3, 2, 1, 2, 2, 3, 3, 3, 2]],
  ['New Age', [3, 2, 1, 0, 1, 2, 2, 3, 3, 2]],
];

/** EQUALIZERSETTINGS drives the player core's real 10-band equalizer. */
export class EqualizerSettingsElement extends NonVisualElement {
  private _preset = 0;
  truBassLevel = 0;
  wowLevel = 0;
  enhancedAudio = false;
  speakerSize = 0;
  normalization = false;
  splineTension = 0;
  get balance(): number { return Math.round(this.ctx.core.balance * 100); }
  set balance(v: unknown) { this.ctx.core.setBalance(num(v) / 100); }

  get enableEqualizer(): boolean { return this.ctx.core.eqEnabled; }
  set enableEqualizer(v: unknown) { this.ctx.core.eqEnabled = bool(v); }
  get bypass(): boolean { return !this.ctx.core.eqEnabled; }
  set bypass(v: unknown) { this.ctx.core.eqEnabled = !bool(v); }

  get presetCount(): number { return EQ_PRESETS.length; }
  get currentPreset(): number { return this._preset; }
  set currentPreset(v: unknown) {
    const i = Math.round(num(v));
    if (i < 0 || i >= EQ_PRESETS.length) return;
    this._preset = i;
    if (i > 0) EQ_PRESETS[i][1].forEach((db, band) => this.ctx.core.setEqGain(band, db));
  }
  get currentPresetTitle(): string { return EQ_PRESETS[this._preset][0]; }
  presetTitle(i: unknown): string { return EQ_PRESETS[Math.round(num(i))]?.[0] ?? ''; }
  getPresetTitle(i: unknown): string { return this.presetTitle(i); }
  nextPreset(): void { this.currentPreset = (this._preset + 1) % EQ_PRESETS.length; }
  previousPreset(): void { this.currentPreset = (this._preset - 1 + EQ_PRESETS.length) % EQ_PRESETS.length; }
  reset(): void {
    for (let b = 0; b < 10; b++) this.ctx.core.setEqGain(b, 0);
    this._preset = 0;
  }
  /** Manual band changes switch to the "Custom" preset, like WMP. */
  setBand(band: number, v: unknown): void {
    this.ctx.core.setEqGain(band, num(v));
    this._preset = 0;
  }
}
// gainLevel1 … gainLevel10 (and the WMP 11 alias gainLevel0-based "gain" isn't used by skins).
for (let i = 1; i <= 10; i++) {
  Object.defineProperty(EqualizerSettingsElement.prototype, `gainLevel${i}`, {
    get(this: EqualizerSettingsElement) {
      return this.ctx.core.getEqGain(i - 1);
    },
    set(this: EqualizerSettingsElement, v: unknown) {
      this.setBand(i - 1, v);
    },
    configurable: true,
  });
}

/** POPUP: a scriptable menu (appendItem / show / selectedItem_onchange). */
export class PopupElement extends NonVisualElement {
  private items: { text: string; enabled: boolean; checked: boolean }[] = [];
  private menu?: HTMLElement;
  private _sel = -1;
  get selectedItem(): number { return this._sel; }
  set selectedItem(v: unknown) { this._sel = Math.round(num(v, -1)); }
  get itemCount(): number { return this.items.length; }
  appendItem(text: unknown): void { this.items.push({ text: str(text), enabled: true, checked: false }); }
  insertItem(i: unknown, text: unknown): void { this.items.splice(num(i), 0, { text: str(text), enabled: true, checked: false }); }
  deleteItem(i: unknown): void { this.items.splice(num(i), 1); }
  deleteAll(): void { this.items = []; }
  getItem(i: unknown): string { return this.items[num(i)]?.text ?? ''; }
  checkItem(i: unknown, on: unknown): void { const it = this.items[num(i)]; if (it) it.checked = bool(on); }
  enableItem(i: unknown, on: unknown): void { const it = this.items[num(i)]; if (it) it.enabled = bool(on); }
  dismiss(): void {
    this.menu?.remove();
    this.menu = undefined;
  }
  /** Opens the menu at the element's position (or `left`/`top` if given). */
  show(x?: unknown, y?: unknown): void {
    this.dismiss();
    const doc = this.ctx.doc;
    const m = doc.createElement('div');
    m.className = 'wmp-popup';
    m.style.left = `${num(x, this.left)}px`;
    m.style.top = `${num(y, this.top)}px`;
    this.items.forEach((it, i) => {
      const row = doc.createElement('div');
      row.className = 'wmp-popup-item';
      row.textContent = (it.checked ? '✓ ' : '') + it.text;
      if (!it.enabled) row.classList.add('disabled');
      row.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        if (!it.enabled) return;
        this._sel = i;
        this.dismiss();
        this.ctx.writeBack(this, 'selectedItem', i); // fires selectedItem_onchange
      });
      m.appendChild(row);
    });
    this.ctx.rootDom.appendChild(m);
    this.menu = m;
    // Click anywhere else closes it.
    const away = (e: MouseEvent) => {
      if (!m.contains(e.target as Node)) {
        this.dismiss();
        this.ctx.win.removeEventListener('mousedown', away, true);
      }
    };
    setTimeout(() => this.ctx.win.addEventListener('mousedown', away, true), 0);
  }
  override destroy(): void {
    this.dismiss();
    super.destroy();
  }
}

/** LISTBOX: a scriptable list of strings. */
export class ListBoxElement extends WElement {
  private items: string[] = [];
  private _sel = -1;
  private list!: HTMLDivElement;
  private _fg = 'black';
  private _bg = 'white';
  fontFace = 'Tahoma';
  fontSize = 8;
  border = true;
  popUp = false;

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.list = this.ctx.doc.createElement('div');
    this.list.className = 'wmp-playlist-items';
    d.appendChild(this.list);
    d.classList.add('wmp-solid', 'wmp-listbox');
    return d;
  }
  get foregroundColor(): string { return this._fg; }
  set foregroundColor(v: unknown) { this._fg = str(v); this.invalidate(); }
  get backgroundColor(): string { return this._bg; }
  set backgroundColor(v: unknown) { this._bg = str(v); this.invalidate(); }
  get itemCount(): number { return this.items.length; }
  get selectedItem(): number { return this._sel; }
  set selectedItem(v: unknown) { this._sel = Math.round(num(v, -1)); this.invalidate(); }
  appendItem(text: unknown): void { this.items.push(str(text)); this.invalidate(); }
  insertItem(i: unknown, text: unknown): void { this.items.splice(num(i), 0, str(text)); this.invalidate(); }
  deleteItem(i: unknown): void { this.items.splice(num(i), 1); this.invalidate(); }
  deleteAll(): void { this.items = []; this._sel = -1; this.invalidate(); }
  getItem(i: unknown): string { return this.items[num(i)] ?? ''; }
  setItem(i: unknown, text: unknown): void { if (num(i) < this.items.length) this.items[num(i)] = str(text); this.invalidate(); }
  ensureVisible(): void {}
  override render(): void {
    const s = this.dom.style;
    s.backgroundColor = cssColor(this._bg);
    s.color = cssColor(this._fg);
    s.fontFamily = `"${this.fontFace}", Tahoma, sans-serif`;
    s.fontSize = `${num(this.fontSize, 8)}pt`;
    this.list.replaceChildren(
      ...this.items.map((text, i) => {
        const row = this.ctx.doc.createElement('div');
        row.className = 'wmp-playlist-item';
        row.textContent = text;
        if (i === this._sel) row.classList.add('selected');
        row.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          this._sel = i;
          this.invalidate();
          this.ctx.writeBack(this, 'selectedItem', i);
        });
        return row;
      }),
    );
  }
  override get dragsWindow(): boolean {
    return false;
  }
}

/** EDITBOX: a single-line text input. */
export class EditBoxElement extends WElement {
  private input!: HTMLInputElement;
  private _fg = 'black';
  private _bg = 'white';
  border = true;
  editStyle = 'normal';

  protected override createDom(): HTMLElement {
    const d = this.ctx.doc.createElement('div');
    this.input = this.ctx.doc.createElement('input');
    this.input.className = 'wmp-editbox-input';
    this.input.spellcheck = false;
    d.appendChild(this.input);
    d.classList.add('wmp-solid');
    return d;
  }
  get value(): string { return this.input.value; }
  set value(v: unknown) { this.input.value = str(v); }
  get textLimit(): number { return this.input.maxLength; }
  set textLimit(v: unknown) { this.input.maxLength = Math.max(0, num(v, 255)); }
  get foregroundColor(): string { return this._fg; }
  set foregroundColor(v: unknown) { this._fg = str(v); this.input.style.color = cssColor(v); }
  get backgroundColor(): string { return this._bg; }
  set backgroundColor(v: unknown) { this._bg = str(v); this.input.style.backgroundColor = cssColor(v); }
  set fontFace(v: unknown) { this.input.style.fontFamily = `"${str(v)}", Tahoma, sans-serif`; }
  get fontFace(): string { return this.input.style.fontFamily; }
  set fontSize(v: unknown) { this.input.style.fontSize = `${num(v, 8)}pt`; }
  get fontSize(): number { return parseFloat(this.input.style.fontSize) || 8; }
  override setFocus(): void { this.input.focus(); }
  /** The input handles its own keys and focus (below). */
  protected override wireKeys(): void {}
  protected override wireMouse(): void {
    super.wireMouse();
    const i = this.input;
    // Typing must not reach the view's hotkeys (space = play/pause etc).
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      i.addEventListener(type, (e) => {
        e.stopPropagation();
        this.fire(`on${type}`, e);
      });
    }
    i.addEventListener('focus', () => this.fire('onfocus'));
    i.addEventListener('blur', () => this.fire('onblur'));
    i.addEventListener('mousedown', (e) => e.stopPropagation());
  }
  override render(): void {
    this.input.style.border = bool(this.border) ? '' : 'none';
  }
  override get dragsWindow(): boolean {
    return false;
  }
}

/** BARS: a level-meter visualizer (levelColor / peakColor). */
export class BarsElement extends EffectsElement {
  get levelColor(): string { return this.foregroundColor; }
  set levelColor(v: unknown) { this.foregroundColor = v; }
  peakColor = '';
}

export function drawSubtitle(g: CanvasRenderingContext2D, text: string, w: number, h: number): void {
  const size = Math.max(11, Math.round(h * 0.055));
  g.save();
  g.font = `600 ${size}px 'Segoe UI', system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'bottom';
  const lines = text.split('\n');
  let y = h - size * 0.6;
  for (let i = lines.length - 1; i >= 0; i--) {
    const tw = g.measureText(lines[i]).width;
    g.fillStyle = 'rgba(0,0,0,0.6)';
    g.fillRect(w / 2 - tw / 2 - 4, y - size * 1.2, tw + 8, size * 1.25);
    g.fillStyle = '#fff';
    g.fillText(lines[i], w / 2, y);
    y -= size * 1.25;
  }
  g.restore();
}
