// The GUI objects of modern skins: every XML element of a layout becomes one of these, with a
// <div> in the page and the MAKI methods scripts call on it (methods named `m_<lower-case MAKI
// name>`; the host in winampModern.ts calls them). Geometry follows Wasabi: x / y / w / h in
// pixels, or with relatx / relaty / relatw / relath = 1 counted from the parent's right / bottom
// edge (relat = 2: percent of the parent), and the computed box is kept in L / T / W / H.
import type { WalNode } from './config';
import { bitmap, bool, cssColor, dispatch, formatTime, handles, num, opaqueAt, paint, sk, state, uiHooks, uiScale, warnOnce } from './ctx';
import { Region } from './region';
import type { Container } from './windows';
import { runAction } from './actions';

export type Ctor = new (node?: WalNode) => GuiObj;

const RELAT = (v: string | undefined) => (v === '1' ? 1 : v === '2' ? 2 : 0);

/** Attributes every object handles itself (the rest of an XUI element's go to its scripts). */
export const GEOMETRY_ATTRS = new Set([
  'id', 'x', 'y', 'w', 'h', 'relatx', 'relaty', 'relatw', 'relath', 'default_x', 'default_y', 'default_w', 'default_h',
  'visible', 'alpha', 'ghost', 'tooltip', 'move', 'resize', 'minimum_w', 'minimum_h', 'maximum_w', 'maximum_h',
  'fitparent', 'sysregion', 'activealpha', 'inactivealpha', 'instance_id', 'instanceid', 'cfgattrib',
]);

export abstract class GuiObj {
  /** The MAKI class this object answers to (getClassName). */
  static makiClass = 'GuiObject';
  readonly el: HTMLDivElement;
  parent: Group | null = null;
  id = '';
  /** XML parameters (lower-cased names) as last set. */
  readonly a: Record<string, string> = {};
  x = 0;
  y = 0;
  w: number | undefined;
  h: number | undefined;
  rx = 0;
  ry = 0;
  rw = 0;
  rh = 0;
  visible = true;
  alpha = 255;
  ghost = false;
  enabled = true;
  /** Computed box, relative to the parent. */
  L = 0;
  T = 0;
  W = 0;
  H = 0;
  private target: { x?: number; y?: number; w?: number; h?: number; a?: number; speed: number } = { speed: 0.2 };
  private anim = 0;

  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'wal-o';
    (this.el as unknown as { walObj: GuiObj }).walObj = this;
    this.listen();
  }

  get makiClass(): string {
    return (this.constructor as typeof GuiObj).makiClass;
  }

  // ───── XML ─────

  /** Applies an XML attribute; returns false for ones this class doesn't know. */
  setXml(key: string, value: string): boolean {
    this.a[key] = value;
    switch (key) {
      case 'id':
        this.id = value;
        return true;
      case 'x': case 'default_x': this.x = num(value); break;
      case 'y': case 'default_y': this.y = num(value); break;
      case 'w': case 'default_w': this.w = num(value); break;
      case 'h': case 'default_h': this.h = num(value); break;
      case 'relatx': this.rx = RELAT(value); break;
      case 'relaty': this.ry = RELAT(value); break;
      case 'relatw': this.rw = RELAT(value); break;
      case 'relath': this.rh = RELAT(value); break;
      case 'fitparent':
        if (bool(value)) {
          this.x = this.y = this.w = this.h = 0;
          this.rw = this.rh = 1;
        }
        break;
      case 'visible':
        this.setVisible(bool(value, true));
        return true;
      case 'alpha':
        this.alpha = Math.max(0, Math.min(255, num(value, 255)));
        this.applyAlpha();
        return true;
      case 'ghost':
        this.ghost = bool(value);
        this.el.style.pointerEvents = this.ghost ? 'none' : '';
        return true;
      case 'tooltip':
        if (value) this.el.title = value;
        else this.el.removeAttribute('title');
        return true;
      case 'activealpha': case 'inactivealpha':
        this.applyAlpha();
        return true;
      case 'minimum_w': case 'minimum_h': case 'maximum_w': case 'maximum_h':
      case 'move': case 'resize': case 'sysregion':
      case 'instance_id': case 'instanceid':
        return true;
      default:
        return false;
    }
    if (this.parent) this.relayout();
    return true;
  }

  applyNode(node: WalNode): void {
    for (const [k, v] of Object.entries(node.a)) this.setXml(k, v);
  }

  // ───── geometry ─────

  /** Size without w / h attributes (an image's size, for most). */
  naturalSize(): [number, number] {
    return [0, 0];
  }

  /** The parent's client size. */
  protected parentSize(): [number, number] {
    return this.parent ? [this.parent.W, this.parent.H] : [this.W, this.H];
  }

  /** Recomputes the box from the XML geometry and the parent's size; resizes children. */
  relayout(): void {
    const [pw, ph] = this.parentSize();
    const [nw, nh] = this.naturalSize();
    const dim = (v: number | undefined, mode: number, p: number, nat: number) => (mode === 1 ? p + (v ?? 0) : mode === 2 ? (p * (v ?? 0)) / 100 : v ?? nat);
    const pos = (v: number, mode: number, p: number) => (mode === 1 ? p + v : mode === 2 ? (p * v) / 100 : v);
    let W = Math.round(dim(this.w, this.rw, pw, nw));
    let H = Math.round(dim(this.h, this.rh, ph, nh));
    const a = this.a;
    if (a.minimum_w) W = Math.max(W, num(a.minimum_w));
    if (a.maximum_w && num(a.maximum_w) > 0) W = Math.min(W, num(a.maximum_w));
    if (a.minimum_h) H = Math.max(H, num(a.minimum_h));
    if (a.maximum_h && num(a.maximum_h) > 0) H = Math.min(H, num(a.maximum_h));
    W = Math.max(0, W);
    H = Math.max(0, H);
    this.place(Math.round(pos(this.x, this.rx, pw)), Math.round(pos(this.y, this.ry, ph)), W, H);
  }

  protected place(L: number, T: number, W: number, H: number): void {
    const moved = L !== this.L || T !== this.T;
    const resized = W !== this.W || H !== this.H;
    this.L = L;
    this.T = T;
    this.W = W;
    this.H = H;
    const s = this.el.style;
    s.left = `${L}px`;
    s.top = `${T}px`;
    s.width = `${W}px`;
    s.height = `${H}px`;
    if (resized || !this.drawn) {
      this.drawn = true;
      this.draw();
    }
    if (resized) this.onResized();
    if ((moved || resized) && this.live) dispatch(this, 'onresize', [L, T, W, H]);
  }
  private drawn = false;
  /** Set once the object is in a built layout (events only flow then). */
  live = false;

  /** Paints the object for its current size and state. */
  draw(): void {}
  protected onResized(): void {}

  setVisible(on: boolean): void {
    const changed = on !== this.visible;
    this.visible = on;
    this.el.style.display = on ? '' : 'none';
    if (changed && this.live) dispatch(this, 'onsetvisible', [on]);
  }

  /** Whether this object's window has the focus (activealpha / inactivealpha pick the alpha). */
  focused = true;
  applyAlpha(): void {
    const a = this.a;
    const which = this.focused ? a.activealpha : a.inactivealpha;
    const set = which != null && which !== '';
    const alpha = set ? Math.max(0, Math.min(255, num(which, 255))) : this.alpha;
    this.el.style.opacity = alpha >= 255 ? '' : String(alpha / 255);
    // Invisible for the window's state: not there for the mouse either (Winamp's sysmenu
    // buttons come in an active and an inactive copy, one above the other).
    if (set && !this.ghost) this.el.style.pointerEvents = alpha <= 0 ? 'none' : '';
  }
  /** The window gained or lost the focus. */
  setActive(on: boolean): void {
    this.focused = on;
    if (this.a.activealpha != null || this.a.inactivealpha != null) this.applyAlpha();
    if (this instanceof Group) for (const c of this.children) c.setActive(on);
  }

  // ───── regions ─────

  /** The shape this object is cut to (setRegion, a layer's region="…"), in its own coordinates. */
  region: Region | null = null;
  setRegion(r: Region | null): void {
    this.region = r;
    Region.apply(this.el, r);
  }
  /** Set for objects Winamp treats as plain rectangles (<Wasabi:Button>). */
  wholeRect = false;
  /** Clicks count anywhere in its box, not only on painted pixels (rectrgn="1"). */
  get clicksWholeRect(): boolean {
    return this.wholeRect || /^(1|true)$/i.test(this.a.rectrgn ?? '');
  }
  /** Is a point (client coordinates) inside the region, if the object has one? */
  inRegion(cx: number, cy: number): boolean {
    if (!this.region) return true;
    const r = this.el.getBoundingClientRect();
    const sx = r.width / Math.max(1, this.W) || 1;
    const sy = r.height / Math.max(1, this.H) || 1;
    return this.region.contains((cx - r.left) / sx, (cy - r.top) / sy);
  }

  /** The layout this object is in. */
  layout(): Layout | null {
    let o: GuiObj | null = this;
    while (o && !(o instanceof Layout)) o = o.parent;
    return o;
  }

  /** Position relative to the layout (event coordinates). */
  layoutPos(): [number, number] {
    let x = 0;
    let y = 0;
    for (let o: GuiObj | null = this; o && !(o instanceof Layout); o = o.parent) {
      x += o.L;
      y += o.T;
    }
    return [x, y];
  }

  // ───── mouse ─────

  /** Interactive controls never move the window. */
  protected interactive = false;
  /** Takes clicks itself (a control, or a component window), even where it has no picture. */
  get takesClicks(): boolean {
    return this.interactive;
  }
  private downAt: [number, number] | null = null;

  private listen(): void {
    const el = this.el;
    el.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      if (!this.enabled) return;
      const [x, y] = this.eventPos(e);
      if (e.button === 0) {
        this.downAt = [x, y];
        dispatch(this, 'onleftbuttondown', [x, y]);
        this.mouseDown(e, x, y);
        if (!e.defaultPrevented) this.maybeMoveWindow(e);
      } else if (e.button === 2) {
        dispatch(this, 'onrightbuttondown', [x, y]);
      }
    });
    el.addEventListener('mouseup', (e) => {
      e.stopPropagation();
      if (!this.enabled) return;
      const [x, y] = this.eventPos(e);
      if (e.button === 0) {
        dispatch(this, 'onleftbuttonup', [x, y]);
        if (this.downAt) this.click(e, x, y);
        this.downAt = null;
      } else if (e.button === 2) {
        dispatch(this, 'onrightbuttonup', [x, y]);
        if (this instanceof Button) dispatch(this, 'onrightclick');
      }
    });
    el.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const [x, y] = this.eventPos(e);
      dispatch(this, 'onleftbuttondblclk', [x, y]);
      const dbl = this.a.dblclickaction;
      if (dbl) {
        const [action, param, target] = dbl.split(';');
        runAction(action, param ?? '', target ?? '', this);
      }
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      // A script that handles right clicks here shows its own menu; else the player's.
      if (!this.rightHandled()) sk.window.menu();
    });
    el.addEventListener('mouseenter', () => dispatch(this, 'onenterarea'));
    el.addEventListener('mouseleave', () => dispatch(this, 'onleavearea'));
    el.addEventListener('mousemove', (e) => {
      const [x, y] = this.eventPos(e);
      dispatch(this, 'onmousemove', [x, y]);
    });
  }

  /** Does a script listen for right clicks on this object (or one of its parents)? */
  private rightHandled(): boolean {
    for (let o: GuiObj | null = this; o; o = o.parent) if (handles(o, 'onrightbuttonup', 'onrightbuttondown', 'onrightclick')) return true;
    return false;
  }

  protected eventPos(e: MouseEvent): [number, number] {
    const lay = this.layout();
    if (!lay) return [e.offsetX, e.offsetY];
    const r = lay.el.getBoundingClientRect();
    return [Math.round((e.clientX - r.left) / uiScale), Math.round((e.clientY - r.top) / uiScale)];
  }

  protected mouseDown(_e: MouseEvent, _x: number, _y: number): void {}
  protected click(_e: MouseEvent, _x: number, _y: number): void {}

  /** Clicking a non-control moves the window, unless something on the way says move="0". */
  private maybeMoveWindow(e: MouseEvent): void {
    for (let o: GuiObj | null = this; o; o = o.parent) {
      const m = o.a.move;
      if (m != null && m !== '') {
        if (!bool(m)) return;
        break;
      }
      // Controls never move the window. Objects a script reacts to clicks on still do, as in
      // Wasabi: skins that don't want that say move="0" (CornerAmp's script watches its
      // background layers' clicks to snap the moved window to a screen corner).
      if (o.interactive) return;
      const rz = o.a.resize;
      if (rz && rz !== '0') {
        o.layout()?.container?.startResize(e, rz);
        return;
      }
    }
    this.layout()?.container?.startMove(e);
  }

  // ───── targets (animated moves) ─────

  private startTarget(): void {
    cancelAnimationFrame(this.anim);
    const t = this.target;
    const from = { x: this.L, y: this.T, w: this.W, h: this.H, a: this.alpha };
    const start = performance.now();
    const dur = Math.max(0, t.speed) * 1000;
    const step = (now: number) => {
      const k = dur ? Math.min(1, (now - start) / dur) : 1;
      const lerp = (a: number, b: number | undefined) => (b == null ? a : Math.round(a + (b - a) * k));
      this.rx = this.ry = 0;
      if (t.w != null || t.h != null) this.rw = this.rh = 0;
      this.x = lerp(from.x, t.x);
      this.y = lerp(from.y, t.y);
      if (t.w != null) this.w = lerp(from.w, t.w);
      if (t.h != null) this.h = lerp(from.h, t.h);
      if (t.a != null) {
        this.alpha = lerp(from.a, t.a);
        this.applyAlpha();
      }
      this.relayout();
      if (k < 1) this.anim = requestAnimationFrame(step);
      else {
        this.anim = 0;
        this.target = { speed: t.speed };
        dispatch(this, 'ontargetreached');
      }
    };
    this.anim = requestAnimationFrame(step);
  }

  // ───── MAKI: GuiObject ─────

  m_show() { this.setVisible(true); }
  m_hide() { this.setVisible(false); }
  m_isvisible() { return this.visible; }
  m_onsetvisible() {}
  m_getleft() { return this.L; }
  m_gettop() { return this.T; }
  m_getwidth() { return this.W; }
  m_getheight() { return this.H; }
  m_getguix() { return this.x; }
  m_getguiy() { return this.y; }
  m_getguiw() { return this.w ?? 0; }
  m_getguih() { return this.h ?? 0; }
  m_getguirelatx() { return this.rx; }
  m_getguirelaty() { return this.ry; }
  m_getguirelatw() { return this.rw; }
  m_getguirelath() { return this.rh; }
  m_resize(x: number, y: number, w: number, h: number) {
    this.x = x;
    this.y = y;
    this.w = w;
    this.h = h;
    this.rx = this.ry = this.rw = this.rh = 0;
    this.relayout();
  }
  m_setalpha(a: number) {
    this.alpha = Math.max(0, Math.min(255, Math.round(a)));
    this.applyAlpha();
  }
  m_getalpha() { return this.alpha; }
  m_setxmlparam(key: string, value: string) {
    const k = String(key).toLowerCase();
    if (!this.setXml(k, String(value))) this.a[k] = String(value);
  }
  m_getxmlparam(key: string) { return this.a[String(key).toLowerCase()] ?? ''; }
  m_getid() { return this.id; }
  m_getclassname() { return this.makiClass; }
  m_getparent() { return this.parent; }
  m_getparentlayout() { return this.layout(); }
  /** In this object's subtree first, then in its parents' (up to the layout), as Wasabi does. */
  m_findobject(id: string) {
    for (let g: GuiObj | null = this; g; g = g.parent) {
      if (g instanceof Group) {
        const o = g.find(id);
        if (o) return o;
      }
    }
    return null;
  }
  m_findobjectxy() { return null; }
  m_settargetx(v: number) { this.target.x = v; }
  m_settargety(v: number) { this.target.y = v; }
  m_settargetw(v: number) { this.target.w = v; }
  m_settargeth(v: number) { this.target.h = v; }
  m_settargeta(v: number) { this.target.a = v; }
  m_settargetspeed(s: number) { this.target.speed = s; }
  m_gototarget() { this.startTarget(); }
  m_canceltarget() {
    cancelAnimationFrame(this.anim);
    this.anim = 0;
    this.target = { speed: this.target.speed };
  }
  m_reversetarget() {}
  m_isgoingtotarget() { return this.anim !== 0; }
  m_setenabled(on: boolean) {
    this.enabled = !!on;
    this.el.style.filter = '';
  }
  m_getenabled() { return this.enabled; }
  m_onenable() {}
  m_bringtofront() { this.el.parentElement?.appendChild(this.el); }
  m_bringtoback() { this.el.parentElement?.prepend(this.el); }
  m_bringabove() {}
  m_bringbelow() {}
  m_clienttoscreenx(x: number) { return x + this.screenOrigin()[0]; }
  m_clienttoscreeny(y: number) { return y + this.screenOrigin()[1]; }
  m_clienttoscreenw(w: number) { return w; }
  m_clienttoscreenh(h: number) { return h; }
  m_screentoclientx(x: number) { return x - this.screenOrigin()[0]; }
  m_screentoclienty(y: number) { return y - this.screenOrigin()[1]; }
  m_screentoclientw(w: number) { return w; }
  m_screentoclienth(h: number) { return h; }
  private screenOrigin(): [number, number] {
    const lay = this.layout();
    const [wx, wy] = lay?.container?.screenPos() ?? [0, 0];
    return [wx, wy];
  }
  m_getautowidth() { return this.autoSize()[0]; }
  m_getautoheight() { return this.autoSize()[1]; }
  protected autoSize(): [number, number] {
    return [this.W, this.H];
  }
  m_sendaction(action: string, param: string, x: number, y: number, p1: number, p2: number) {
    return (dispatch(this, 'onaction', [action, param, x, y, p1, p2, this]) as number) ?? 0;
  }
  m_onaction() { return 0; }
  m_setfocus() {}
  m_getfocus() { return false; }
  m_cancapturefocus() { return false; }
  m_ismouseoverrect() { return this.el.matches(':hover'); }
  m_ismouseover() { return this.el.matches(':hover'); }
  m_getinterface() { return null; }
  m_setregion(r: Region | null) { this.setRegion(r instanceof Region ? r.copy() : null); }
  m_setregionfrommap(map: { pixelData?: () => ImageData | null } | null, threshold: number, reversed: boolean) {
    this.setRegion(new Region().fromValues(map?.pixelData?.() ?? null, Number(threshold) || 0, !!reversed));
  }
  m_getregion() { return this.region?.copy() ?? null; }
  m_isactive() { return true; }
  m_getmouseposx() { return 0; }
  m_getmouseposy() { return 0; }
  m_getnotifyid() { return 0; }
  m_runmodal() { return 0; }
  m_endmodal() {}
  m_init(parent: Group) {
    parent?.add(this);
  }
  m_getrealvalue?(): number;
  m_onnotify() { return 0; }
  m_notify(cmd: string, param: string, a: number, b: number) {
    return (dispatch(this, 'onnotify', [cmd, param, a, b]) as number) ?? 0;
  }
  m_gettopparent() { return this.layout(); }
}

// ─────────────────────────────── groups ───────────────────────────────

export class Group extends GuiObj {
  static override makiClass = 'Group';
  children: GuiObj[] = [];
  background?: string;
  /** Size from the <groupdef>, when the <group> doesn't give one. */
  defW = 0;
  defH = 0;

  override setXml(key: string, value: string): boolean {
    if (key === 'background') {
      this.a[key] = value;
      this.background = value;
      this.draw();
      return true;
    }
    if (key === 'autowidthsource') {
      this.a[key] = value;
      if (this.parent) this.relayout();
      return true;
    }
    if (key === 'drawbackground' || key === 'allowzerosize' || key === 'inherit_group' || key === 'xuitag' || key === 'name' || key === 'embed_xui') {
      this.a[key] = value;
      return true;
    }
    return super.setXml(key, value);
  }

  override naturalSize(): [number, number] {
    const b = bitmap(this.background);
    // autowidthsource: as wide as one of its objects (a menu title's text image).
    const src = this.a.autowidthsource ? this.children.find((c) => c.id.toLowerCase() === this.a.autowidthsource.toLowerCase()) : undefined;
    return [src ? src.W : this.defW || b?.w || 0, this.defH || b?.h || 0];
  }
  protected override autoSize(): [number, number] {
    return this.naturalSize();
  }

  override draw(): void {
    const b = bitmap(this.background);
    paint(this.el, b, this.W, this.H);
    // A group is only its objects: clicks on its empty parts reach what is under it.
    if (!(this instanceof Layout) && !this.ghost) this.el.style.pointerEvents = b || this.a.move === '1' ? '' : 'none';
  }

  add(child: GuiObj, before?: GuiObj): void {
    child.parent = this;
    if (before && this.children.includes(before)) {
      this.children.splice(this.children.indexOf(before), 0, child);
      this.el.insertBefore(child.el, before.el);
    } else {
      this.children.push(child);
      this.el.appendChild(child.el);
    }
    child.relayout();
  }

  remove(child: GuiObj): void {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.el.remove();
    child.parent = null;
  }

  protected override onResized(): void {
    for (const c of this.children) c.relayout();
  }

  /** The first object with this id, searching the whole subtree (own children first). */
  find(id: string): GuiObj | null {
    const want = String(id).toLowerCase();
    for (const c of this.children) if (c.id.toLowerCase() === want) return c;
    for (const c of this.children) {
      if (c instanceof Group) {
        const f = c.find(want);
        if (f) return f;
      }
    }
    return null;
  }

  m_getobject(id: string) {
    const o = this.find(id);
    if (!o) warnOnce(`getObject("${id}") not found in ${this.id || this.makiClass}`);
    return o;
  }
  m_getnumobjects() { return this.children.length; }
  m_enumobject(i: number) { return this.children[i] ?? null; }
  m_oncreateobject() {}
  override m_getmouseposx() { return 0; }
  override m_getmouseposy() { return 0; }
  m_islayout() { return this instanceof Layout; }
  m_autoresize() {}
}

export class Layout extends Group {
  static override makiClass = 'Layout';
  container: Container | null = null;
  constructor() {
    super();
    this.el.style.overflow = 'hidden';
  }
  /** The layout's own size (it has no parent): w / h, else its background's. */
  protected override parentSize(): [number, number] {
    return [this.W, this.H];
  }
  override relayout(): void {
    const [nw, nh] = this.naturalSize();
    let W = this.w ?? nw;
    let H = this.h ?? nh;
    const a = this.a;
    if (a.minimum_w) W = Math.max(W, num(a.minimum_w));
    if (a.maximum_w && num(a.maximum_w) > 0) W = Math.min(W, num(a.maximum_w));
    if (a.minimum_h) H = Math.max(H, num(a.minimum_h));
    if (a.maximum_h && num(a.maximum_h) > 0) H = Math.min(H, num(a.maximum_h));
    this.place(0, 0, Math.max(1, Math.round(W)), Math.max(1, Math.round(H)));
    this.container?.layoutResized(this);
  }
  override setXml(key: string, value: string): boolean {
    if (key === 'desktopalpha' || key === 'droptarget' || key === 'linkwidth' || key === 'linkheight' || key === 'lockto' || key === 'snapadjustleft' || key === 'snapadjusttop' || key === 'snapadjustright' || key === 'snapadjustbottom' || key === 'ontop' || key === 'taskbar' || key === 'unlinked' || key === 'nodock' || key === 'noparent' || key === 'nooffscreencheck' || key === 'appbar' || key === 'resizable' || key === 'scalable' || key === 'opacity') {
      this.a[key] = value;
      return true;
    }
    return super.setXml(key, value);
  }
  m_getcontainer() { return this.container; }
  override m_isactive() { return true; }
  m_islayoutanimationsafe() { return true; }
  m_istransparencysafe() { return true; }
  m_center() {}
  m_beforeredock() {}
  m_redock() {}
  m_snapadjust(l: number, t: number, r: number, b: number) {
    this.a.snapadjustleft = String(l);
    this.a.snapadjusttop = String(t);
    this.a.snapadjustright = String(r);
    this.a.snapadjustbottom = String(b);
    dispatch(this, 'onsnapadjustchanged');
  }
  m_getsnapadjustleft() { return num(this.a.snapadjustleft); }
  m_getsnapadjusttop() { return num(this.a.snapadjusttop); }
  m_getsnapadjustright() { return num(this.a.snapadjustright); }
  m_getsnapadjustbottom() { return num(this.a.snapadjustbottom); }
  m_setredrawonresize() {}
  m_setendmovenresize() {}
  // Windows are always per-pixel transparent, so the layout always gets desktop alpha; the
  // flag is only remembered for scripts that read it back.
  m_setdesktopalpha(on: boolean) { this.a.desktopalpha = on ? '1' : '0'; }
  m_getdesktopalpha() { return this.a.desktopalpha == null || this.a.desktopalpha === '' ? true : bool(this.a.desktopalpha); }
  m_getscale() { return uiScale; }
  m_setscale(s: number) { uiHooks.setScale(Number(s) >= 1.5 ? 2 : 1); }
  m_settransparency(a: number) { this.m_setalpha(a); }
  m_gettransparency() { return this.alpha; }
  override m_resize(x: number, y: number, w: number, h: number) {
    this.w = w;
    this.h = h;
    this.relayout();
    this.container?.moveLayoutTo(this, x, y);
  }
  override m_getleft() { return this.container?.screenPos()[0] ?? 0; }
  override m_gettop() { return this.container?.screenPos()[1] ?? 0; }
  m_clicktoactivate() {}
}

// ─────────────────────────────── images ───────────────────────────────

export class Layer extends GuiObj {
  static override makiClass = 'Layer';
  image?: string;
  tile = false;
  override setXml(key: string, value: string): boolean {
    switch (key) {
      case 'image':
        this.a.image = value;
        this.image = value;
        if (this.parent) this.relayout();
        this.draw();
        return true;
      case 'tile':
        this.a.tile = value;
        this.tile = bool(value);
        this.draw();
        return true;
      case 'region':
        this.a.region = value;
        this.setRegion(value ? new Region().fromBitmap(value) : null);
        return true;
      case 'inactiveimage': case 'resize_cursor': case 'dblclickaction': case 'nativealpha':
        this.a[key] = value;
        return true;
    }
    return super.setXml(key, value);
  }
  override naturalSize(): [number, number] {
    const b = bitmap(this.image);
    return [b?.w ?? 0, b?.h ?? 0];
  }
  override draw(): void {
    paint(this.el, bitmap(this.image), this.W, this.H, this.tile);
  }
  m_isinvalid() { return false; }
  m_fx_setenabled() {}
  m_fx_getenabled() { return false; }
  m_fx_update() {}
  m_fx_restart() {}
  m_fx_setrealtime() {}
  m_fx_setlocalized() {}
  m_fx_setclear() {}
  m_fx_setgridsize() {}
  m_fx_setbilinear() {}
  m_fx_setalphamode() {}
  m_fx_setwrap() {}
  m_fx_setrect() {}
  m_fx_setbgfx() {}
  m_fx_setspeed() {}
  m_settile(on: boolean) { this.setXml('tile', on ? '1' : '0'); }
  m_istiled() { return this.tile; }
}

export class AnimatedLayer extends Layer {
  static override makiClass = 'AnimatedLayer';
  frame = 0;
  start = 0;
  end = -1;
  speed = 200;
  playing = false;
  paused = false;
  autoreplay = true;
  private timer = 0;
  override setXml(key: string, value: string): boolean {
    switch (key) {
      case 'speed': this.speed = Math.max(10, num(value, 200)); break;
      case 'start': this.start = num(value); break;
      case 'end': this.end = num(value, -1); break;
      case 'autoreplay': this.autoreplay = bool(value, true); break;
      case 'autoplay':
        this.a.autoplay = value;
        if (bool(value)) queueMicrotask(() => this.m_play());
        return true;
      case 'frameheight': case 'framewidth':
        this.a[key] = value;
        this.draw();
        return true;
      default:
        return super.setXml(key, value);
    }
    this.a[key] = value;
    return true;
  }
  /** Frames are stacked vertically (frameheight), or side by side (framewidth). */
  private frameBox(): { fw: number; fh: number; n: number; horiz: boolean } {
    const b = bitmap(this.image);
    if (!b) return { fw: 0, fh: 0, n: 0, horiz: false };
    const fh = num(this.a.frameheight);
    const fw = num(this.a.framewidth);
    if (fw > 0) return { fw, fh: b.h, n: Math.max(1, Math.floor(b.w / fw)), horiz: true };
    if (fh > 0) return { fw: b.w, fh, n: Math.max(1, Math.floor(b.h / fh)), horiz: false };
    // Without either: square frames along the longer side, or the object's own size.
    const h = this.h && this.h > 0 && !this.rh ? this.h : 0;
    const w = this.w && this.w > 0 && !this.rw ? this.w : 0;
    if (b.w > b.h) {
      const s = w || b.h;
      return { fw: s, fh: b.h, n: Math.max(1, Math.floor(b.w / s)), horiz: true };
    }
    const s = h || b.w;
    return { fw: b.w, fh: s, n: Math.max(1, Math.floor(b.h / s)), horiz: false };
  }
  override naturalSize(): [number, number] {
    const f = this.frameBox();
    return [f.fw, f.fh];
  }
  override draw(): void {
    const b = bitmap(this.image);
    const f = this.frameBox();
    if (!b || !f.n) {
      paint(this.el, undefined);
      return;
    }
    const i = Math.max(0, Math.min(f.n - 1, this.frame));
    paint(this.el, { ...b, x: b.x + (f.horiz ? i * f.fw : 0), y: b.y + (f.horiz ? 0 : i * f.fh), w: f.fw, h: f.fh }, this.W || f.fw, this.H || f.fh);
  }
  private last(): number {
    const n = this.frameBox().n;
    return this.end >= 0 ? Math.min(this.end, n - 1) : n - 1;
  }
  private tick = () => {
    const last = this.last();
    const dir = this.start <= last ? 1 : -1;
    if (this.frame === last) {
      if (!this.autoreplay) {
        this.m_stop();
        return;
      }
      this.frame = this.start;
    } else this.frame += dir;
    this.draw();
    dispatch(this, 'onframe', [this.frame]);
  };
  m_play() {
    if (this.playing && !this.paused) return;
    this.playing = true;
    this.paused = false;
    clearInterval(this.timer);
    this.timer = window.setInterval(this.tick, this.speed);
    dispatch(this, 'onplay');
  }
  m_pause() {
    this.paused = true;
    clearInterval(this.timer);
    dispatch(this, 'onpause');
  }
  m_stop() {
    clearInterval(this.timer);
    this.playing = false;
    this.paused = false;
    dispatch(this, 'onstop');
  }
  m_setspeed(ms: number) {
    this.speed = Math.max(10, ms);
    if (this.playing && !this.paused) {
      clearInterval(this.timer);
      this.timer = window.setInterval(this.tick, this.speed);
    }
  }
  m_gotoframe(f: number) {
    this.frame = Math.max(0, Math.min(this.frameBox().n - 1, Math.round(f)));
    this.draw();
  }
  m_setstartframe(f: number) { this.start = f; }
  m_setendframe(f: number) { this.end = f; }
  m_setautoreplay(on: boolean) { this.autoreplay = on; }
  m_isplaying() { return this.playing && !this.paused; }
  m_ispaused() { return this.paused; }
  m_isstopped() { return !this.playing; }
  m_getstartframe() { return this.start; }
  m_getendframe() { return this.end; }
  m_getlength() { return this.frameBox().n; }
  m_getdirection() { return 1; }
  m_getautoreplay() { return this.autoreplay; }
  m_getcurframe() { return this.frame; }
  m_setrealtime() {}
}

export class AlbumArt extends Layer {
  static override makiClass = 'AlbumArtLayer';
  private url = '';
  constructor() {
    super();
    this.el.style.backgroundRepeat = 'no-repeat';
  }
  override draw(): void {
    const cover = state()?.track?.cover;
    if (cover) {
      const s = this.el.style;
      s.backgroundImage = `url("${cover}")`;
      s.backgroundSize = this.a.stretched === '0' ? 'contain' : '100% 100%';
      s.backgroundPosition = 'center';
    } else super.draw();
  }
  update(): void {
    const cover = state()?.track?.cover ?? '';
    if (cover === this.url) return;
    this.url = cover;
    this.draw();
    dispatch(this, 'onalbumartloaded', [!!cover]);
  }
  m_refresh() { this.draw(); }
  m_isloading() { return false; }
  override m_isinvalid() { return !state()?.track?.cover; }
}

// ─────────────────────────────── buttons ───────────────────────────────

export class Button extends GuiObj {
  static override makiClass = 'Button';
  image?: string;
  down?: string;
  hover?: string;
  active?: string;
  activated = false;
  pressed = false;
  over = false;
  constructor() {
    super();
    this.interactive = true;
    this.el.addEventListener('mouseenter', () => {
      this.over = true;
      this.draw();
    });
    this.el.addEventListener('mouseleave', () => {
      this.over = false;
      this.pressed = false;
      this.draw();
    });
  }
  override setXml(key: string, value: string): boolean {
    switch (key) {
      case 'image': this.image = value; break;
      case 'downimage': this.down = value; break;
      case 'hoverimage': this.hover = value; break;
      case 'activeimage': this.active = value; break;
      case 'action':
        this.el.dataset.action = value; // (read by debug runs: tests/sweep)
        break;
      case 'param': case 'action_target': case 'cbtarget': case 'borders': case 'retcode': case 'text': case 'style':
        break;
      case 'activated':
        this.activated = bool(value);
        break;
      default:
        return super.setXml(key, value);
    }
    this.a[key] = value;
    if (key === 'image' && this.parent) this.relayout();
    this.draw();
    return true;
  }
  override naturalSize(): [number, number] {
    const b = bitmap(this.image);
    return [b?.w ?? 0, b?.h ?? 0];
  }
  current(): string | undefined {
    if (this.pressed && this.down) return this.down;
    if (this.activated && this.active) return this.active;
    if (this.pressed && this.active) return this.active;
    if (this.over && this.hover) return this.hover;
    return this.image;
  }
  override draw(): void {
    paint(this.el, bitmap(this.current()), this.W, this.H);
  }
  protected override mouseDown(e: MouseEvent): void {
    e.preventDefault();
    this.pressed = true;
    this.draw();
    const doc = this.el.ownerDocument;
    const up = () => {
      doc.removeEventListener('mouseup', up, true);
      this.pressed = false;
      this.draw();
    };
    doc.addEventListener('mouseup', up, true);
  }
  protected override click(): void {
    this.pressed = false;
    this.leftClick();
  }
  /** What a click does: the script's onLeftClick, then the XML action. */
  leftClick(): void {
    dispatch(this, 'onleftclick');
    const action = this.a.action;
    if (action) runAction(action, this.a.param ?? '', this.a.action_target ?? '', this);
  }
  setActivated(on: boolean, notify = true): void {
    if (on === this.activated) return;
    this.activated = on;
    this.draw();
    if (notify) dispatch(this, 'onactivate', [on]);
  }
  m_leftclick() { this.leftClick(); }
  m_rightclick() { dispatch(this, 'onrightclick'); }
  m_setactivated(on: boolean) { this.setActivated(!!on); }
  m_setactivatednocallback(on: boolean) { this.setActivated(!!on, false); }
  m_getactivated() { return this.activated; }
}

export class ToggleButton extends Button {
  static override makiClass = 'ToggleButton';
  /** Called with the new state when clicked (cfgattrib / action bindings set it). */
  onToggle?: (on: boolean) => void;
  protected override click(): void {
    this.pressed = false;
    const on = !this.activated;
    this.setActivated(on);
    dispatch(this, 'ontoggle', [on]);
    this.onToggle?.(on);
    this.leftClick();
  }
  m_getcurcfgval() { return this.activated ? 1 : 0; }
}

/** <nstatesbutton>: cycles through `nstates` images (image0, image1… or one strip). */
export class NStatesButton extends Button {
  static override makiClass = 'Button';
  nstate = 0;
  override current(): string | undefined {
    const n = this.a[`image${this.nstate}`];
    return n ?? super.current();
  }
  protected override click(): void {
    this.nstate = (this.nstate + 1) % Math.max(1, num(this.a.nstates, 1));
    super.click();
  }
}

// ─────────────────────────────── text ───────────────────────────────

const CHARS = ['abcdefghijklmnopqrstuvwxyz"@  ', "0123456789….:()-'!_+\\/[]^&%,=$#\nÂÖÄ?*"];
const CHAR_AT = new Map<string, [number, number]>();
CHARS.forEach((row, y) => [...row].forEach((c, x) => { if (!CHAR_AT.has(c)) CHAR_AT.set(c, [x, y]); }));
CHAR_AT.set('â', CHAR_AT.get('Â')!);
CHAR_AT.set('ö', CHAR_AT.get('Ö')!);
CHAR_AT.set('ä', CHAR_AT.get('Ä')!);

/** Text sources for display="…". */
export function displayText(display: string, o?: Text): string {
  const s = state();
  const t = s?.track;
  switch (display.toLowerCase()) {
    case 'time': {
      if (!s || s.playState === 'stopped' || !t) return o?.a.timeroffstyle === '0' ? '' : o?.a.timeroffstyle === '2' ? '00:00' : '  :  ';
      const remaining = o?.remaining;
      const v = remaining && s.duration ? s.duration - s.position : s.position;
      return (remaining ? '-' : '') + formatTime(v);
    }
    case 'timeelapsed': return t ? formatTime(s!.position) : '';
    case 'timeremaining': return t && s!.duration ? formatTime(s!.duration - s!.position) : '';
    case 'songname': case 'songtitle': case 'pe_songname':
      return t ? `${s!.playlist.length ? `${s!.index + 1}. ` : ''}${[t.artist, t.title].filter(Boolean).join(' - ') || t.fileName || ''}${o?.a.showlen === '1' && t.duration ? ` (${formatTime(t.duration)})` : ''}` : '';
    case 'songartist': return t?.artist ?? '';
    case 'songalbum': return t?.album ?? '';
    case 'songlength': return t?.duration ? formatTime(t.duration) : '';
    case 'songinfo': case 'songinfotext': return songInfo();
    case 'songbitrate': return t?.bitrate ? String(t.bitrate) : '';
    case 'songsamplerate': return t?.sampleRate ? String(Math.round(t.sampleRate / 1000)) : '';
    case 'pl_curtimelen': case 'pe_info': {
      const total = s?.playlist.reduce((a, p) => a + (p.duration || 0), 0) ?? 0;
      return t ? `${formatTime(s!.position)}/${formatTime(total)}` : `0:00/${formatTime(total)}`;
    }
    case 'vol': case 'volume': return s ? `${Math.round(s.volume * 100)}%` : '';
    case 'componentname': case 'title': return o?.layout()?.container?.name ?? '';
    case 'lyrics': return '';
    case 'componentbucket': return uiHooks.bucketHint;
    default: return '';
  }
}

export function songInfo(): string {
  const t = state()?.track;
  if (!t) return '';
  return [t.bitrate ? `${t.bitrate}kbps` : '', t.sampleRate ? `${Math.round(t.sampleRate / 1000)}khz` : '', t.channels ? (t.channels > 1 ? 'stereo' : 'mono') : '']
    .filter(Boolean)
    .join(' ');
}

let measurer: CanvasRenderingContext2D | null = null;
const measureCtx = () => (measurer ??= document.createElement('canvas').getContext('2d')!);

/**
 * Wasabi's font sizes are cell heights (Windows' CreateFont with a positive height: ascent plus
 * descent), not em sizes as in CSS. The CSS size that gives that cell, per font.
 */
const cellRatio = new Map<string, number>();
export function cssFontSize(family: string, size: number): number {
  let r = cellRatio.get(family);
  if (r == null) {
    const g = measureCtx();
    g.font = `100px ${family}`;
    const m = g.measureText('Hg');
    const cell = (m.fontBoundingBoxAscent ?? 0) + (m.fontBoundingBoxDescent ?? 0);
    r = cell > 0 ? 100 / cell : 0.87;
    // A skin font that hasn't loaded yet measures as the fallback: ask again later.
    const first = family.split(',')[0].trim();
    if (!first.startsWith('wal-font-') || document.fonts.check(`100px ${first}`)) cellRatio.set(family, r);
  }
  return Math.round(size * r);
}
/** Skin fonts finishing loading: sizes measured with the fallback are measured again. */
export function onFontsLoaded(fn: () => void): void {
  void document.fonts.ready.then(() => {
    cellRatio.clear();
    fn();
  });
}

export class Text extends GuiObj {
  static override makiClass = 'Text';
  text = '';
  alt: string | null = null;
  remaining = false;
  private inner: HTMLSpanElement;
  private tickX = 0;
  private tickTimer = 0;
  constructor() {
    super();
    this.el.classList.add('wal-text');
    this.inner = document.createElement('span');
    this.el.appendChild(this.inner);
  }
  override setXml(key: string, value: string): boolean {
    switch (key) {
      case 'text': case 'default': case 'display': case 'font': case 'fontsize': case 'color': case 'align': case 'valign':
      case 'bold': case 'italic': case 'antialias': case 'shadowcolor': case 'shadowx': case 'shadowy': case 'ticker':
      case 'timeroffstyle': case 'timecolonwidth': case 'forceupcase': case 'forceuppercase': case 'forcelowercase': case 'forcelocase':
      case 'offsetx': case 'offsety': case 'nograb': case 'showlen': case 'wrap': case 'multiline': case 'dblclickaction': case 'underline':
        this.a[key] = value;
        if (key === 'text') this.text = value;
        if (key === 'ticker') this.setTicker(bool(value));
        this.update();
        return true;
    }
    return super.setXml(key, value);
  }
  /** The string shown now. */
  value(): string {
    if (this.alt != null) return this.alt;
    const a = this.a;
    let v = '';
    if (a.display) v = displayText(a.display, this);
    else v = this.text;
    if (v.startsWith(':')) v = displayText(v.slice(1), this) || '';
    if (!v && a.default) v = a.default.startsWith(':') ? displayText(a.default.slice(1), this) : a.default;
    if (bool(a.forceupcase) || bool(a.forceuppercase)) v = v.toUpperCase();
    if (bool(a.forcelowercase) || bool(a.forcelocase)) v = v.toLowerCase();
    return v;
  }
  private shown = '';
  update(): void {
    const v = this.value();
    if (v === this.shown && this.inner.childNodes.length) return;
    const changed = v !== this.shown;
    this.shown = v;
    this.render(v);
    if (changed && this.live) dispatch(this, 'ontextchanged', [v]);
  }
  private bitmapFont(): { b: ReturnType<typeof bitmap>; cw: number; ch: number; hs: number; vs: number; digits: boolean } | null {
    const f = window.WAL.fonts[(this.a.font ?? '').toLowerCase()];
    if (f?.kind !== 'bitmap') return null;
    const b = bitmap(f.bitmap);
    return b ? { b, cw: f.cw, ch: f.ch, hs: f.hs, vs: f.vs, digits: !!f.digits } : null;
  }
  private render(v: string): void {
    const a = this.a;
    const inner = this.inner;
    inner.textContent = '';
    const s = this.el.style;
    const bf = this.bitmapFont();
    const align = (a.align ?? 'left').toLowerCase();
    s.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left';
    if (bf) {
      const colonW = num(a.timecolonwidth, 0);
      inner.style.font = '';
      for (const ch of v) {
        const span = document.createElement('span');
        span.className = 'wal-bf';
        let [cx, cy] = CHAR_AT.get(ch.toLowerCase()) ?? CHAR_AT.get(ch) ?? CHAR_AT.get(' ')!;
        if (bf.digits) [cx, cy] = cy === 1 ? [cx, 0] : [-1, 0];
        const w = ch === ':' && colonW ? colonW : bf.cw;
        span.style.width = `${w}px`;
        span.style.height = `${bf.ch}px`;
        span.style.marginRight = `${bf.hs}px`;
        if (cx < 0) {
          inner.appendChild(span);
          continue;
        }
        span.style.backgroundImage = `url("${bf.b!.url}")`;
        span.style.backgroundPosition = `${-(bf.b!.x + cx * bf.cw)}px ${-(bf.b!.y + cy * bf.ch)}px`;
        span.style.backgroundRepeat = 'no-repeat';
        inner.appendChild(span);
      }
      inner.style.lineHeight = `${bf.ch}px`;
      s.lineHeight = `${this.H || bf.ch}px`;
    } else {
      const f = window.WAL.fonts[(a.font ?? '').toLowerCase()];
      const family = f?.kind === 'ttf' ? `${f.family}, Arial, sans-serif` : a.font ? `"${a.font}", Arial, sans-serif` : 'Arial, sans-serif';
      const size = num(a.fontsize, 12);
      inner.style.font = `${bool(a.bold) ? 'bold ' : ''}${bool(a.italic) ? 'italic ' : ''}${Math.max(6, cssFontSize(family, size))}px ${family}`;
      inner.style.color = cssColor(a.color, '#fff');
      const sc = cssColor(a.shadowcolor);
      inner.style.textShadow = sc ? `${num(a.shadowx, 1)}px ${num(a.shadowy, 1)}px 0 ${sc}` : '';
      inner.textContent = v;
      s.lineHeight = `${this.H}px`;
    }
    const valign = (a.valign ?? 'center').toLowerCase();
    inner.style.verticalAlign = valign === 'top' ? 'top' : valign === 'bottom' ? 'bottom' : 'middle';
    if (valign === 'top') s.lineHeight = 'normal';
    inner.style.position = 'relative';
    inner.style.left = `${num(a.offsetx)}px`;
    inner.style.top = `${num(a.offsety)}px`;
    this.tickX = 0;
    this.applyTick();
  }
  private setTicker(on: boolean): void {
    clearInterval(this.tickTimer);
    this.tickTimer = 0;
    if (on) {
      this.tickTimer = window.setInterval(() => {
        const over = this.inner.offsetWidth - this.W;
        if (over <= 0) {
          if (this.tickX) {
            this.tickX = 0;
            this.applyTick();
          }
          return;
        }
        this.tickX = (this.tickX + 1) % (this.inner.offsetWidth + 20);
        this.applyTick();
      }, 60);
    }
  }
  private applyTick(): void {
    this.inner.style.transform = this.tickX ? `translateX(${-this.tickX}px)` : '';
    if (this.tickX) this.el.style.textAlign = 'left';
  }
  override draw(): void {
    this.shown = '\u0000';
    this.update();
  }
  /** The text's size, computed (the object may be in a window that isn't shown). */
  protected override autoSize(): [number, number] {
    const v = this.value();
    const bf = this.bitmapFont();
    if (bf) {
      const colonW = num(this.a.timecolonwidth, 0);
      let w = 0;
      for (const ch of v) w += (ch === ':' && colonW ? colonW : bf.cw) + bf.hs;
      return [Math.max(0, w), bf.ch];
    }
    const g = measureCtx();
    g.font = this.inner.style.font || '12px Arial';
    return [Math.ceil(g.measureText(v).width), Math.round(num(this.a.fontsize, 12))];
  }
  protected override click(): void {
    if ((this.a.display ?? '').toLowerCase() === 'time') {
      this.remaining = !this.remaining;
      this.update();
    }
  }
  m_settext(t: string) {
    this.text = String(t);
    this.a.text = this.text;
    this.update();
  }
  m_setalternatetext(t: string) {
    this.alt = t ? String(t) : null;
    this.update();
  }
  m_gettext() { return this.value(); }
  m_gettextwidth() { return this.autoSize()[0]; }
  m_ontextchanged() {}
}

// ─────────────────────────────── sliders ───────────────────────────────

export class Slider extends GuiObj {
  static override makiClass = 'Slider';
  low = 0;
  high = 255;
  pos = 0;
  dragging = false;
  locked = false;
  private thumb: HTMLDivElement;
  private over = false;
  constructor() {
    super();
    this.interactive = true;
    this.thumb = document.createElement('div');
    this.thumb.style.position = 'absolute';
    this.thumb.style.pointerEvents = 'none';
    this.el.appendChild(this.thumb);
    this.el.addEventListener('mouseenter', () => {
      this.over = true;
      this.draw();
    });
    this.el.addEventListener('mouseleave', () => {
      this.over = false;
      this.draw();
    });
    this.el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = Math.max(1, Math.round((this.high - this.low) / 20));
      this.userSet(this.pos + (e.deltaY < 0 ? step : -step), true);
    }, { passive: false });
  }
  override setXml(key: string, value: string): boolean {
    switch (key) {
      case 'low': this.low = num(value); break;
      case 'high': this.high = num(value, 255); break;
      case 'thumb': case 'downthumb': case 'hoverthumb': case 'barleft': case 'barmiddle': case 'barright':
      case 'orientation': case 'action': case 'param': case 'thumbofsetx': case 'thumboffsetx': case 'thumboffsety':
        break;
      default:
        return super.setXml(key, value);
    }
    this.a[key] = value;
    this.draw();
    return true;
  }
  vertical(): boolean {
    const o = (this.a.orientation ?? '').toLowerCase();
    return o === 'v' || o === 'vertical';
  }
  /** Fraction of the range the position stands at. */
  frac(): number {
    return this.high === this.low ? 0 : (this.pos - this.low) / (this.high - this.low);
  }
  override draw(): void {
    const a = this.a;
    const tId = this.dragging && a.downthumb ? a.downthumb : this.over && a.hoverthumb ? a.hoverthumb : a.thumb;
    const tb = bitmap(tId);
    paint(this.el, bitmap(a.barmiddle), this.W, this.H, true);
    if (!tb) {
      this.thumb.style.display = 'none';
      return;
    }
    this.thumb.style.display = '';
    const f = Math.max(0, Math.min(1, this.frac()));
    let x = 0;
    let y = 0;
    if (this.vertical()) y = Math.round((1 - f) * Math.max(0, this.H - tb.h));
    else x = Math.round(f * Math.max(0, this.W - tb.w));
    Object.assign(this.thumb.style, { left: `${x}px`, top: `${y}px`, width: `${tb.w}px`, height: `${tb.h}px` });
    paint(this.thumb, tb);
  }
  /** The slider's box in its own units (the page draws it at uiScale). */
  private box(): { left: number; top: number; width: number; height: number } {
    const r = this.el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width / uiScale, height: r.height / uiScale };
  }
  private valueAt(e: MouseEvent, grab: number): number {
    const r = this.box();
    const cx = (e.clientX - r.left) / uiScale;
    const cy = (e.clientY - r.top) / uiScale;
    const tb = bitmap(this.a.thumb);
    let f: number;
    if (this.vertical()) {
      const span = Math.max(1, r.height - (tb?.h ?? 0));
      f = 1 - (cy - grab) / span;
    } else {
      const span = Math.max(1, r.width - (tb?.w ?? 0));
      f = (cx - grab) / span;
    }
    f = Math.max(0, Math.min(1, f));
    return Math.round(this.low + f * (this.high - this.low));
  }
  protected override mouseDown(e: MouseEvent): void {
    e.preventDefault();
    const tb = bitmap(this.a.thumb);
    const r = this.box();
    const cx = (e.clientX - r.left) / uiScale;
    const cy = (e.clientY - r.top) / uiScale;
    // Grab the thumb where it was clicked; a click elsewhere centres it there.
    const f = Math.max(0, Math.min(1, this.frac()));
    const tx = this.vertical() ? (1 - f) * Math.max(0, r.height - (tb?.h ?? 0)) : f * Math.max(0, r.width - (tb?.w ?? 0));
    const inThumb = this.vertical() ? cy >= tx && cy < tx + (tb?.h ?? 0) : cx >= tx && cx < tx + (tb?.w ?? 0);
    const grab = inThumb ? (this.vertical() ? cy - tx : cx - tx) : (this.vertical() ? tb?.h ?? 0 : tb?.w ?? 0) / 2;
    this.dragging = true;
    this.userSet(this.valueAt(e, grab), false);
    const doc = this.el.ownerDocument;
    const move = (ev: MouseEvent) => this.userSet(this.valueAt(ev, grab), false);
    const up = (ev: MouseEvent) => {
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mouseup', up, true);
      this.dragging = false;
      this.userSet(this.valueAt(ev, grab), true);
    };
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
  }
  /** A position chosen by the user: events, then the slider's action. */
  userSet(v: number, final: boolean): void {
    v = Math.max(Math.min(this.low, this.high), Math.min(Math.max(this.low, this.high), Math.round(v)));
    this.pos = v;
    this.draw();
    dispatch(this, 'onsetposition', [v]);
    if (final) {
      dispatch(this, 'onsetfinalposition', [v]);
      dispatch(this, 'onpostedposition', [v]);
    }
    this.onUser?.(v, final);
  }
  /** Set by the action binding (seek, volume, EQ…). */
  onUser?: (v: number, final: boolean) => void;
  /** A position from the player (ignored while the user drags). */
  setFromPlayer(v: number): void {
    if (this.dragging || this.locked) return;
    const r = Math.round(v);
    if (r === this.pos) return;
    this.pos = r;
    this.draw();
    dispatch(this, 'onpostedposition', [r]);
  }
  m_setposition(v: number) {
    this.pos = Math.round(v);
    this.draw();
    dispatch(this, 'onsetposition', [this.pos]);
    this.onUser?.(this.pos, true);
  }
  m_getposition() { return this.pos; }
  m_lock() { this.locked = true; }
  m_unlock() { this.locked = false; }
  m_onsetposition() {}
}

// ─────────────────────────────── the rest ───────────────────────────────

/** <status>: an image for playing / paused / stopped. */
export class Status extends GuiObj {
  static override makiClass = 'Status';
  override setXml(key: string, value: string): boolean {
    if (/^(play|pause|stop)bitmap$/.test(key)) {
      this.a[key] = value;
      this.draw();
      return true;
    }
    return super.setXml(key, value);
  }
  private cur(): string | undefined {
    const p = state()?.playState;
    return p === 'playing' || p === 'buffering' ? this.a.playbitmap : p === 'paused' ? this.a.pausebitmap : this.a.stopbitmap;
  }
  override naturalSize(): [number, number] {
    const b = bitmap(this.a.playbitmap ?? this.a.stopbitmap);
    return [b?.w ?? 0, b?.h ?? 0];
  }
  override draw(): void {
    paint(this.el, bitmap(this.cur()), this.W, this.H);
  }
}

/** <grid>: left / middle (tiled) / right, also top / middle / bottom. */
export class Grid extends GuiObj {
  static override makiClass = 'GuiObject';
  private parts: HTMLDivElement[] = [];
  override setXml(key: string, value: string): boolean {
    if (/^(left|middle|right|top|bottom|topleft|topright|bottomleft|bottomright)$/.test(key)) {
      this.a[key] = value;
      this.draw();
      return true;
    }
    return super.setXml(key, value);
  }
  override draw(): void {
    this.parts.forEach((p) => p.remove());
    this.parts = [];
    const a = this.a;
    const l = bitmap(a.left);
    const r = bitmap(a.right);
    const m = bitmap(a.middle);
    const add = (b: ReturnType<typeof bitmap>, x: number, w: number) => {
      if (!b || w <= 0) return;
      const d = document.createElement('div');
      Object.assign(d.style, { position: 'absolute', left: `${x}px`, top: '0', width: `${w}px`, height: `${this.H}px` });
      paint(d, b, w, this.H, b === m);
      this.el.appendChild(d);
      this.parts.push(d);
    };
    const lw = l?.w ?? 0;
    const rw = r?.w ?? 0;
    add(l, 0, lw);
    add(m, lw, this.W - lw - rw);
    add(r, this.W - rw, rw);
  }
}

/** <progressgrid>: a grid filled up to the song's position. */
export class ProgressGrid extends Grid {
  update(): void {
    const s = state();
    const f = s && s.duration ? s.position / s.duration : 0;
    this.el.style.clipPath = `inset(0 ${Math.round((1 - f) * 100)}% 0 0)`;
  }
}

/** <rect>: a filled rectangle. */
export class Rect extends GuiObj {
  override setXml(key: string, value: string): boolean {
    if (key === 'color' || key === 'filled') {
      this.a[key] = value;
      this.el.style.background = cssColor(this.a.color, '');
      return true;
    }
    return super.setXml(key, value);
  }
}

/** Objects the runtime doesn't draw (yet): kept so scripts can still find and move them. */
export class Placeholder extends Group {
  static override makiClass = 'GuiObject';
  m_getnumchildren() { return this.children.length; }
  m_enumchildren(i: number) { return this.children[i] ?? null; }
  m_getscroll() { return 0; }
  m_setscroll() {}
  m_getmaxheight() { return this.H; }
  m_getmaxwidth() { return this.W; }
}

/**
 * <menu>: a menu-bar title (File, Play…). Shows its parent's normal / hover / down objects as the
 * mouse moves over it; a click opens the player's menu (Winamp's own menus aren't the skin's).
 */
export class MenuObj extends GuiObj {
  static override makiClass = 'Menu';
  private state: 'normal' | 'hover' | 'down' = 'normal';
  constructor() {
    super();
    this.interactive = true;
    this.el.addEventListener('mouseenter', () => this.show('hover'));
    this.el.addEventListener('mouseleave', () => this.show('normal'));
  }
  override setXml(key: string, value: string): boolean {
    if (/^(menu|menugroup|next|prev|normal|hover|down)$/.test(key)) {
      this.a[key] = value;
      return true;
    }
    return super.setXml(key, value);
  }
  private show(s: 'normal' | 'hover' | 'down'): void {
    this.state = s;
    const p = this.parent;
    if (!p) return;
    for (const k of ['normal', 'hover', 'down'] as const) {
      const id = this.a[k];
      const o = id ? p.find(id) : null;
      o?.setVisible(k === s);
    }
  }
  protected override mouseDown(e: MouseEvent): void {
    e.preventDefault();
    this.open();
  }
  /** Winamp's menu named by menu="WA5:File"…, below this title (the player's menu otherwise). */
  open(): void {
    this.show('down');
    const r = this.el.getBoundingClientRect();
    const v = this.el.ownerDocument.defaultView ?? window;
    const at: [number, number] = [Math.round(v.screenX + r.left), Math.round(v.screenY + r.bottom)];
    if (!uiHooks.openMenu(this.a.menu ?? '', at, () => this.show(this.el.matches(':hover') ? 'hover' : 'normal'))) {
      sk.window.menu();
      this.show('normal');
    }
  }
  m_getmenuid() { return this.a.menu ?? ''; }
  m_setmenu(id: string) { this.a.menu = String(id); }
  m_getmenu() { return this.a.menu ?? ''; }
  m_spawnmenu() { this.open(); }
  m_cancelmenu() {}
  m_setnormalid(id: string) { this.a.normal = String(id); }
  m_sethoverid(id: string) { this.a.hover = String(id); }
  m_setdownid(id: string) { this.a.down = String(id); }
  m_nextmenu() {}
  m_previousmenu() {}
  m_getstate() { return this.state; }
}

export class WindowHolder extends Group {
  static override makiClass = 'WindowHolder';
  m_setregionfromwnd() {}
  m_getcomponentname() { return ''; }
  m_getguid() { return this.a.hold ?? this.a.component ?? ''; }
  m_setacceptwndtype() {}
}

/** <edit>: a text box. */
export class Edit extends GuiObj {
  static override makiClass = 'Edit';
  readonly input: HTMLInputElement;
  constructor() {
    super();
    this.interactive = true;
    this.input = document.createElement('input');
    Object.assign(this.input.style, { width: '100%', height: '100%', border: '0', padding: '0 2px', background: 'transparent', color: 'inherit', font: 'inherit', outline: 'none', boxSizing: 'border-box' });
    this.el.appendChild(this.input);
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') dispatch(this, 'onenter');
      else if (e.key === 'Escape') dispatch(this, 'onabort');
    });
    this.input.addEventListener('input', () => dispatch(this, 'onidleeditupdate'));
  }
  override setXml(key: string, value: string): boolean {
    if (key === 'text') {
      this.input.value = value;
      return true;
    }
    if (key === 'color' || key === 'fontsize' || key === 'font' || key === 'bgcolor') {
      this.a[key] = value;
      this.el.style.color = cssColor(this.a.color, '#fff');
      this.el.style.background = cssColor(this.a.bgcolor, '');
      this.el.style.fontSize = `${cssFontSize('Arial', num(this.a.fontsize, 12))}px`;
      return true;
    }
    return super.setXml(key, value);
  }
  m_settext(t: string) { this.input.value = String(t); }
  m_gettext() { return this.input.value; }
  m_selectall() { this.input.select(); }
  m_enter() { dispatch(this, 'onenter'); }
  m_setidleenabled() {}
  m_getidleenabled() { return false; }
}

export class LayoutStatus extends GuiObj {
  static override makiClass = 'LayoutStatus';
  m_callme(cmd: string) {
    if (String(cmd).toLowerCase() === '{system}' && !uiHooks.openMenu('WA5:Main', null)) sk.window.menu();
  }
}

// ───── hit testing by pixels ─────
// Winamp sends a click to the topmost object whose picture isn't transparent there. The page
// would send it to the topmost element, so clicks are re-aimed: a picture that is transparent
// at that point, or a group or layer without one, lets the click through to what is below.

const synthetic = new WeakSet<Event>();
const objOf = (n: EventTarget | null): GuiObj | null => {
  for (let el = n as HTMLElement | null; el; el = el.parentElement) {
    const o = (el as unknown as { walObj?: GuiObj }).walObj;
    if (o) return o;
  }
  return null;
};

function pick(d: Document, x: number, y: number): HTMLElement | null {
  for (const el of d.elementsFromPoint(x, y)) {
    const o = (el as unknown as { walObj?: GuiObj }).walObj;
    if (!o) continue;
    if (!o.inRegion(x, y)) continue;
    if (o.clicksWholeRect) return el as HTMLElement;
    const solid = opaqueAt(el as HTMLElement, x, y);
    if (solid === true) return el as HTMLElement;
    if (solid === false) continue;
    if ((o instanceof Group || o instanceof Layer) && !o.takesClicks) continue;
    return el as HTMLElement;
  }
  return null;
}

export function installHitTest(d: Document): void {
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'] as const) {
    d.addEventListener(
      type,
      (e) => {
        if (synthetic.has(e)) return;
        const from = objOf(e.target);
        if (!from) return;
        const to = pick(d, e.clientX, e.clientY);
        if (!to || to === from.el || to.contains(e.target as Node)) return;
        e.stopPropagation();
        e.preventDefault();
        const ev = new MouseEvent(type, e);
        synthetic.add(ev);
        to.dispatchEvent(ev);
      },
      true,
    );
  }
}
