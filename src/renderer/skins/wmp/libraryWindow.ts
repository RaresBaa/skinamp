// YouTube Music inside a WMP skin (Ctrl+B): a window of the skin's, coloured like its PLAYLIST
// element (its colours, selection colours and font), or, when it has none, with a palette
// taken from the skin's own images. WMP skins have no library view of their own to borrow.
import { mountLibraryPanel, type LibraryPanel, type LibraryTheme } from '../../../skin-sdk/libraryPanel';
import { paletteOfDocument } from '../../../skin-sdk/palette';
import type { PlayerCore } from '../../core/player';
import { rendererLibrarySource } from '../../core/ytLibrary';
import { onServices } from '../../core/services';
import { livePlaylists } from './elements';
import { ViewHost } from './viewHost';

/** The skin's colours for the panel: its (first visible) PLAYLIST element, else its images' palette. */
export function wmpLibraryTheme(docs: Document[]): LibraryTheme {
  const palette = paletteOfDocument(...(docs.length ? docs : [document]));
  const pl = [...livePlaylists].find((p) => p.dom.isConnected && p.dom.getClientRects().length) ?? [...livePlaylists][0];
  if (!pl) return palette;
  const t = pl.libraryTheme();
  // A playlist painted transparent over the skin's art: keep the art's colour behind the text.
  const bg = t.bg === 'transparent' ? palette.bg : t.bg;
  return { ...palette, ...t, bg, muted: `color-mix(in srgb, ${t.fg} 60%, ${bg})`, line: `color-mix(in srgb, ${t.fg} 25%, ${bg})` };
}

export class WmpLibraryWindow {
  private host: ViewHost | null = null;
  private panel: LibraryPanel | null = null;
  private opening = false;
  private offServices: (() => void) | null = null;

  constructor(private readonly core: PlayerCore, private readonly title: string, private readonly docs: () => Document[]) {}

  get isOpen(): boolean {
    return !!this.host;
  }

  async toggle(): Promise<void> {
    if (this.host) return this.close();
    if (this.opening) return;
    this.opening = true;
    try {
      await this.open();
    } finally {
      this.opening = false;
    }
  }

  private async open(): Promise<void> {
    const theme = wmpLibraryTheme(this.docs());
    const host = await ViewHost.open(`${this.title} - YouTube Music`);
    if (!host) return;
    this.host = host;
    host.onClosedExternally = () => this.forget();
    const d = host.doc;
    const frame = d.createElement('div');
    frame.style.cssText = `position:fixed;inset:0;display:flex;flex-direction:column;border:1px solid ${theme.line};background:${theme.bg};color:${theme.fg};font:${theme.font ?? '12px sans-serif'}`;
    const bar = d.createElement('div');
    bar.style.cssText = `flex:none;display:flex;align-items:center;padding:2px 6px;background:${theme.selBg};color:${theme.selFg};user-select:none;cursor:default`;
    const label = d.createElement('span');
    label.textContent = 'YouTube Music';
    label.style.flex = '1';
    const close = d.createElement('button');
    close.textContent = '×';
    close.title = 'Close';
    close.style.cssText = 'font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0 4px';
    close.onclick = () => this.close();
    bar.append(label, close);
    bar.addEventListener('mousedown', (e) => {
      if (e.target !== close) host.shell.startDrag(e);
    });
    const holder = d.createElement('div');
    holder.style.cssText = 'flex:1;min-height:0';
    frame.append(bar, holder);
    host.stage.replaceChildren(frame);
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.close();
    });
    host.shell.setHitTest(() => true);
    this.panel = mountLibraryPanel(holder, rendererLibrarySource(this.core), theme);
    // YouTube Music turned on or off meanwhile (or its state only just arrived): show that.
    let first = true;
    this.offServices = onServices(() => {
      if (!first) this.panel?.refresh();
      first = false;
    });
    // Beside the main window, like a docked WMP view.
    const [x, y] = await window.api.window.getPosition();
    host.setSize(400, 460);
    host.setPosition(x + Math.max(200, window.innerWidth) + 8, y);
    host.show();
    setTimeout(() => this.panel?.focusSearch(), 50);
  }

  private forget(): void {
    this.offServices?.();
    this.offServices = null;
    this.panel?.destroy();
    this.panel = null;
    this.host = null;
  }

  close(): void {
    const h = this.host;
    this.forget();
    h?.dispose();
  }
}
