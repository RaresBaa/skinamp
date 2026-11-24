// Stand-ins for the frame and button bitmaps Winamp supplied itself (wasabi.frame.*,
// wasabi.titlebar.*, wasabi.button.*). Skins written against Winamp's own Wasabi files use these
// ids without defining them; their pictures belong to Winamp, so plain ones are drawn here
// instead: a dark frame, a title streak, and buttons with simple glyphs.
import type { WalBitmap } from './config';

const FRAME = '#3b4048';
const EDGE = '#5a606b';
const TITLE = '#2a2e35';
const GLYPH = '#d8dbe0';

function make(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): WalBitmap {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  draw(g);
  return { url: c.toDataURL(), x: 0, y: 0, w, h, iw: w, ih: h };
}

const fill = (color: string) => (g: CanvasRenderingContext2D) => {
  g.fillStyle = color;
  g.fillRect(0, 0, g.canvas.width, g.canvas.height);
};

/** A small button face with a glyph; `pressed` darker. */
function button(glyph: (g: CanvasRenderingContext2D) => void, pressed: boolean): WalBitmap {
  return make(9, 9, (g) => {
    g.fillStyle = pressed ? '#22252a' : '#4a4f58';
    g.fillRect(0, 0, 9, 9);
    g.strokeStyle = '#1b1d21';
    g.strokeRect(0.5, 0.5, 8, 8);
    g.strokeStyle = GLYPH;
    g.fillStyle = GLYPH;
    g.lineWidth = 1;
    glyph(g);
  });
}

const line = (g: CanvasRenderingContext2D, pts: number[]) => {
  g.beginPath();
  g.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
  g.stroke();
};

const GLYPHS: Record<string, (g: CanvasRenderingContext2D) => void> = {
  close: (g) => (line(g, [2.5, 2.5, 6.5, 6.5]), line(g, [6.5, 2.5, 2.5, 6.5])),
  exit: (g) => (line(g, [2.5, 2.5, 6.5, 6.5]), line(g, [6.5, 2.5, 2.5, 6.5])),
  minimize: (g) => g.fillRect(2, 6, 5, 1),
  winshade: (g) => g.fillRect(2, 2, 5, 2),
  sysmenu: (g) => (g.fillRect(2, 2, 5, 1), g.fillRect(2, 4, 5, 1), g.fillRect(2, 6, 5, 1)),
  appmenu: (g) => (g.fillRect(2, 2, 5, 1), g.fillRect(2, 4, 5, 1), g.fillRect(2, 6, 5, 1)),
  more: (g) => (g.fillRect(2, 4, 5, 1), g.fillRect(4, 2, 1, 5)),
  less: (g) => g.fillRect(2, 4, 5, 1),
};

export function fallbackBitmap(id: string): WalBitmap | undefined {
  let m: RegExpExecArray | null;
  if ((m = /^wasabi\.button\.([a-z]+)(\.pressed)?$/.exec(id)) && GLYPHS[m[1]]) return button(GLYPHS[m[1]], !!m[2]);
  if ((m = /^wasabi\.button\.label\.arrow\.(left|right)$/.exec(id))) {
    const left = m[1] === 'left';
    return make(5, 9, (g) => {
      g.fillStyle = GLYPH;
      g.beginPath();
      if (left) (g.moveTo(4, 1), g.lineTo(0, 4.5), g.lineTo(4, 8));
      else (g.moveTo(1, 1), g.lineTo(5, 4.5), g.lineTo(1, 8));
      g.fill();
    });
  }
  if (id === 'wasabi.frame.basetexture') return make(16, 16, fill(FRAME));
  if (id === 'wasabi.frame.resizer') {
    return make(12, 12, (g) => {
      g.strokeStyle = EDGE;
      for (const k of [4, 7, 10]) line(g, [k + 0.5, 11.5, 11.5, k + 0.5]);
    });
  }
  if ((m = /^wasabi\.frame\.(top|bottom|left|right)((\.[a-z]+)*)$/.exec(id))) {
    const side = m[1];
    const rest = m[2];
    const corner = /(left|right)/.test(rest) || (side === 'bottom' && /\.(top|bottom)$/.test(rest) && rest.split('.').length > 2);
    // Corners 15 × 15; edges stretch along the frame (15 high across, 5 wide down the sides).
    const w = side === 'left' || side === 'right' ? 5 : corner ? 15 : 1;
    const h = side === 'top' || side === 'bottom' ? 15 : rest ? 15 : 1;
    return make(w, h, (g) => {
      g.fillStyle = side === 'top' ? TITLE : FRAME;
      g.fillRect(0, 0, w, h);
      g.fillStyle = EDGE;
      if (side === 'top' || rest.includes('top')) g.fillRect(0, 0, w, 1);
      if (side === 'bottom' && !rest.includes('top')) g.fillRect(0, h - 1, w, 1);
      if (side === 'left' || rest.includes('left')) g.fillRect(0, 0, 1, h);
      if (side === 'right' || rest.includes('right')) g.fillRect(w - 1, 0, 1, h);
    });
  }
  if ((m = /^wasabi\.titlebar\.(left|center|right)\.(active|inactive)$/.exec(id))) {
    const active = m[2] === 'active';
    return make(m[1] === 'center' ? 1 : 3, 9, (g) => {
      g.fillStyle = active ? '#6f7784' : '#50565f';
      g.fillRect(0, 3, g.canvas.width, 3);
    });
  }
  return undefined;
}
