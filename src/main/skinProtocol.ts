// Serves native ("html" engine) skins from mounted .skinamp packages at skin://<id>/<path>.
//
// Each mounted package gets its own random host, i.e. its own origin, distinct from the app
// (file://). The renderer embeds it in a sandboxed iframe; every response carries a strict
// CSP with no network access. The skin SDK is injected into the entry document.
import { protocol } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { readSkinPackage } from '../shared/skinPackage';

export const SKIN_SCHEME = 'skin';
const SDK_PATH = '/__skinamp/sdk.js';

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', ico: 'image/x-icon', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', webm: 'video/webm', mp4: 'video/mp4',
};

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

interface Mounted {
  files: Map<string, Uint8Array>;
  entry: string;
}
const mounts = new Map<string, Mounted>();

export function registerSkinScheme(): { scheme: string; privileges: Electron.Privileges } {
  return { scheme: SKIN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } };
}

/** Mounts an html-engine package; returns the URL of its entry document. */
export function mountSkin(bytes: Uint8Array): string {
  const pkg = readSkinPackage(bytes);
  if (pkg.manifest.engine !== 'html') throw new Error(`engine "${pkg.manifest.engine}" is not served over ${SKIN_SCHEME}://`);
  const id = randomUUID();
  mounts.set(id, { files: pkg.files, entry: pkg.manifest.entry });
  return `${SKIN_SCHEME}://${id}/${pkg.manifest.entry}`;
}

export function unmountSkin(url: string): void {
  try {
    mounts.delete(new URL(url).hostname);
  } catch {
    /* ignore */
  }
}

let sdkSource: string | undefined;
const sdk = () => (sdkSource ??= readFileSync(join(__dirname, '../skin-sdk/skinamp.js'), 'utf8'));

export function handleSkinProtocol(): void {
  protocol.handle(SKIN_SCHEME, (request) => {
    const url = new URL(request.url);
    const mount = mounts.get(url.hostname);
    if (!mount) return new Response('not found', { status: 404 });
    const headers = { 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };

    if (url.pathname === SDK_PATH) {
      return new Response(sdk(), { headers: { ...headers, 'Content-Type': MIME.js } });
    }
    const path = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const data = mount.files.get(path);
    if (!data) return new Response('not found', { status: 404, headers });
    const type = MIME[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';

    if (path === mount.entry) {
      // Inject the SDK first thing in <head> so skin scripts can use window.skinamp right away.
      const html = new TextDecoder().decode(data);
      const tag = `<script src="${SDK_PATH}"></script>`;
      const injected = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + tag) : tag + html;
      return new Response(injected, { headers: { ...headers, 'Content-Type': type } });
    }
    return new Response(data as Uint8Array<ArrayBuffer>, { headers: { ...headers, 'Content-Type': type } });
  });
}
