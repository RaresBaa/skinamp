// Serves local media to the renderer through `media://track/<id>`, and, for formats Chromium
// can't play, a live ffmpeg remux/transcode through `media://stream/<id>?t=<start>&a=<audio>`.
// Only files the user explicitly opened or dropped are registered, so skin
// scripts running in the renderer cannot read arbitrary files. Other hosts (serveMediaHost)
// proxy remote sources: `media://nd/<songId>` and `media://nd-art/<id>` (navidrome/index.ts).
import { protocol } from 'electron';
import { createReadStream, statSync } from 'node:fs';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { openStream, probe } from './ffmpeg';
import { loadSettings } from './settings';

export const MEDIA_SCHEME = 'media';

/** Formats Chromium plays itself. */
export const NATIVE_EXTENSIONS = [
  'mp3', 'flac', 'ogg', 'oga', 'opus', 'wav', 'm4a', 'aac', 'weba', 'webm', 'mp4', 'm4v', 'mkv', 'mov',
];

/** Formats that play through ffmpeg (see ffmpeg.ts). */
export const FFMPEG_EXTENSIONS = [
  'avi', 'wmv', 'asf', 'flv', 'f4v', 'mpg', 'mpeg', 'm2v', 'vob', 'ts', 'm2ts', 'mts', '3gp', '3g2', 'ogv',
  'divx', 'xvid', 'rm', 'rmvb', 'mxf', 'wtv', 'dv',
  'wma', 'ape', 'wv', 'mka', 'ac3', 'eac3', 'dts', 'mpc', 'tta', 'aif', 'aiff', 'aifc', 'amr', 'au', 'caf', 'dsf', 'mp2', 'spx', 'alac',
];

export const MEDIA_EXTENSIONS = [...NATIVE_EXTENSIONS, ...FFMPEG_EXTENSIONS];

const MIME: Record<string, string> = {
  mp3: 'audio/mpeg', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
  wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', weba: 'audio/webm', webm: 'video/webm',
  mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', mov: 'video/quicktime',
};

const registered = new Map<string, string>(); // id -> absolute path
const byPath = new Map<string, string>(); // path -> id

export function isMediaPath(path: string): boolean {
  return MEDIA_EXTENSIONS.includes(extname(path).slice(1).toLowerCase());
}

/** Registers a file and returns the URL the renderer may use for it. */
export function registerMedia(path: string): string {
  let id = byPath.get(path);
  if (!id) {
    id = randomUUID();
    registered.set(id, path);
    byPath.set(path, id);
  }
  return `${MEDIA_SCHEME}://track/${id}`;
}

/** The file behind a media://track/… URL, if it was registered. */
export function pathForUrl(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined;
  const m = /^media:\/\/(?:track|stream)\/([\w-]+)/.exec(url);
  return m ? registered.get(m[1]) : undefined;
}

/** Privileges for the media scheme (registered together with the others in main.ts). */
export function mediaScheme(): Electron.CustomScheme {
  return { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } };
}

/** Other hosts of the scheme, served elsewhere (media://nd/… streams from Navidrome). */
const remoteHosts = new Map<string, (request: Request, url: URL) => Promise<Response>>();
export function serveMediaHost(host: string, fn: (request: Request, url: URL) => Promise<Response>): void {
  remoteHosts.set(host, fn);
}

export function handleMediaProtocol(): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const url = new URL(request.url);
    const remote = remoteHosts.get(url.hostname);
    if (remote) return remote(request, url);
    const id = url.pathname.replace(/^\//, '');
    if (url.hostname === 'stream') {
      const path = registered.get(id);
      if (!path) return new Response('not found', { status: 404 });
      const info = await probe(path);
      if (!info) return new Response('cannot read this file', { status: 415 });
      const start = Number(url.searchParams.get('t')) || 0;
      const audio = Number(url.searchParams.get('a')) || 0;
      return openStream(path, info, {
        start: Math.max(0, start),
        audio: Math.max(0, Math.floor(audio)),
        exact: url.searchParams.has('x'),
        hardware: loadSettings().hwEncode !== false,
      });
    }
    const path = url.hostname === 'track' ? registered.get(id) : undefined;
    if (!path) return new Response('not found', { status: 404 });

    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return new Response('not found', { status: 404 });
    }
    const type = MIME[extname(path).slice(1).toLowerCase()] ?? 'application/octet-stream';

    // Range support is required for seeking in <audio>/<video>.
    const range = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') ?? '');
    if (range && (range[1] || range[2])) {
      let start: number;
      let end: number;
      if (range[1]) {
        start = Number(range[1]);
        end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      } else {
        // Suffix range: last N bytes.
        start = Math.max(0, size - Number(range[2]));
        end = size - 1;
      }
      if (start > end || start >= size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      const stream = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream;
      return new Response(stream, {
        status: 206,
        headers: {
          'Content-Type': type,
          'Content-Length': String(end - start + 1),
          'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    const stream = Readable.toWeb(createReadStream(path)) as ReadableStream;
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' },
    });
  });
}
