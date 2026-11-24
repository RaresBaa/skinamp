// Regions (MAKI's Region class, a layer's region="…", GuiObject.setRegion): a shape made of
// pixels. An object with a region shows only inside it (a CSS mask) and takes clicks only there.
import { bitmap, pixels } from './ctx';

export class Region {
  /** Where the mask's top-left pixel is, in the owner's coordinates. */
  ox = 0;
  oy = 0;
  w = 0;
  h = 0;
  /** 1 = inside, row by row. */
  m: Uint8Array = new Uint8Array(0);
  private url = '';

  set(ox: number, oy: number, w: number, h: number, m: Uint8Array): void {
    this.ox = Math.round(ox);
    this.oy = Math.round(oy);
    this.w = Math.max(0, Math.round(w));
    this.h = Math.max(0, Math.round(h));
    this.m = m;
    this.url = '';
  }

  copy(): Region {
    const r = new Region();
    r.set(this.ox, this.oy, this.w, this.h, this.m.slice());
    return r;
  }

  contains(x: number, y: number): boolean {
    const ix = Math.floor(x - this.ox);
    const iy = Math.floor(y - this.oy);
    return ix >= 0 && iy >= 0 && ix < this.w && iy < this.h && this.m[iy * this.w + ix] === 1;
  }

  /** The pixels of a bitmap that aren't transparent. */
  fromBitmap(id: string): this {
    const b = bitmap(id);
    const d = b ? pixels(b) : null;
    if (!d) {
      this.set(0, 0, 0, 0, new Uint8Array(0));
      return this;
    }
    const m = new Uint8Array(d.width * d.height);
    for (let i = 0; i < m.length; i++) m[i] = d.data[i * 4 + 3] > 0 ? 1 : 0;
    this.set(0, 0, d.width, d.height, m);
    return this;
  }

  /** Pixels of an image brighter than `threshold` (darker, reversed). */
  fromValues(d: ImageData | null, threshold: number, reversed: boolean): this {
    if (!d) {
      this.set(0, 0, 0, 0, new Uint8Array(0));
      return this;
    }
    const m = new Uint8Array(d.width * d.height);
    for (let i = 0; i < m.length; i++) {
      const p = i * 4;
      const v = d.data[p + 3] ? Math.max(d.data[p], d.data[p + 1], d.data[p + 2]) : 0;
      m[i] = v > threshold !== reversed ? 1 : 0;
    }
    this.set(0, 0, d.width, d.height, m);
    return this;
  }

  /** Combines with another region (or a rectangle) over the extent of both. */
  private merge(other: Region, fn: (a: number, b: number) => number): void {
    const l = Math.min(this.ox, other.ox);
    const t = Math.min(this.oy, other.oy);
    const r = Math.max(this.ox + this.w, other.ox + other.w);
    const b = Math.max(this.oy + this.h, other.oy + other.h);
    const w = r - l;
    const h = b - t;
    const m = new Uint8Array(Math.max(0, w * h));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) m[y * w + x] = fn(this.contains(l + x, t + y) ? 1 : 0, other.contains(l + x, t + y) ? 1 : 0);
    }
    this.set(l, t, w, h, m);
  }

  // ───── MAKI ─────
  m_loadfrombitmap(id: string) { this.fromBitmap(String(id)); }
  m_loadfrommap(map: { pixelData?: () => ImageData | null } | null, threshold: number, reversed: boolean) {
    this.fromValues(map?.pixelData?.() ?? null, Number(threshold) || 0, !!reversed);
  }
  m_offset(dx: number, dy: number) {
    this.ox += Math.round(dx);
    this.oy += Math.round(dy);
    this.url = '';
  }
  m_stretch(r: number) {
    const f = Number(r);
    if (!(f > 0) || f === 1) return;
    const w = Math.round(this.w * f);
    const h = Math.round(this.h * f);
    const m = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = this.m[Math.min(this.h - 1, Math.floor(y / f)) * this.w + Math.min(this.w - 1, Math.floor(x / f))];
    this.set(this.ox * f, this.oy * f, w, h, m);
  }
  m_add(o: Region | null) { if (o instanceof Region) this.merge(o, (a, b) => a | b); }
  m_sub(o: Region | null) { if (o instanceof Region) this.merge(o, (a, b) => a & (b ^ 1)); }
  m_addrect(l: number, t: number, r: number, b: number) { this.merge(rect(l, t, r, b), (a, c) => a | c); }
  m_subrect(l: number, t: number, r: number, b: number) { this.merge(rect(l, t, r, b), (a, c) => a & (c ^ 1)); }
  private box(): [number, number, number, number] {
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (!this.m[y * this.w + x]) continue;
        l = Math.min(l, x);
        r = Math.max(r, x + 1);
        t = Math.min(t, y);
        b = Math.max(b, y + 1);
      }
    }
    return l === Infinity ? [0, 0, 0, 0] : [this.ox + l, this.oy + t, r - l, b - t];
  }
  m_getboundingboxx() { return this.box()[0]; }
  m_getboundingboxy() { return this.box()[1]; }
  m_getboundingboxw() { return this.box()[2]; }
  m_getboundingboxh() { return this.box()[3]; }
  m_getclassname() { return 'Region'; }

  /** Applies the region to an element as a mask (null region: no mask). */
  static apply(el: HTMLElement, r: Region | null): void {
    const s = el.style;
    if (!r) {
      s.maskImage = '';
      return;
    }
    if (!r.url) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, r.w);
      c.height = Math.max(1, r.h);
      const g = c.getContext('2d')!;
      const img = g.createImageData(c.width, c.height);
      for (let i = 0; i < r.m.length; i++) img.data[i * 4 + 3] = r.m[i] ? 255 : 0;
      g.putImageData(img, 0, 0);
      r.url = c.toDataURL();
    }
    s.maskImage = `url("${r.url}")`;
    s.maskRepeat = 'no-repeat';
    s.maskPosition = `${r.ox}px ${r.oy}px`;
    s.maskSize = `${Math.max(1, r.w)}px ${Math.max(1, r.h)}px`;
  }
}

function rect(l: number, t: number, r: number, b: number): Region {
  const g = new Region();
  const w = Math.max(0, Math.round(r - l));
  const h = Math.max(0, Math.round(b - t));
  g.set(l, t, w, h, new Uint8Array(w * h).fill(1));
  return g;
}
