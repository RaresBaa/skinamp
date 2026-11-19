// ffmpeg integration: probing files (streams, duration), streaming formats Chromium can't
// play as fragmented MP4, and extracting embedded text subtitles as WebVTT.
//
// ffmpeg is found, in order: $SKINAMP_FFMPEG, the bundled `ffmpeg-static` binary, then `ffmpeg`
// on PATH. Everything here degrades gracefully when none is available.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { Readable } from 'node:stream';
import type { MediaInfo, MediaStreamInfo } from '../shared/api';

let cached: string | null | undefined;

export function ffmpegPath(): string | null {
  if (cached !== undefined) return cached;
  const candidates: string[] = [];
  if (process.env.SKINAMP_FFMPEG) candidates.push(process.env.SKINAMP_FFMPEG);
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const p = require('ffmpeg-static') as string | null;
    // Inside a packaged app the binary has to live outside the asar archive.
    if (p) candidates.push(p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'));
  } catch {
    /* not installed */
  }
  for (const c of candidates) {
    if (existsSync(c)) return (cached = c);
  }
  const onPath = spawnSync('ffmpeg', ['-hide_banner', '-version'], { windowsHide: true, timeout: 5000 });
  return (cached = onPath.status === 0 ? 'ffmpeg' : null);
}

// ───── Probing ─────

/** Codecs Chromium (as shipped in Electron, with its proprietary codecs) decodes itself. */
const NATIVE_VIDEO = new Set(['h264', 'vp8', 'vp9', 'av1', 'theora', 'hevc']);
const NATIVE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
/** Containers Chromium demuxes (ffmpeg's demuxer names). */
const NATIVE_CONTAINER = /^(mov,mp4,m4a,3gp,3g2,mj2|matroska,webm|ogg|wav|flac|mp3|aac)$/;
/** Text subtitle codecs ffmpeg can turn into WebVTT; bitmap ones (PGS, VobSub) can't be. */
const TEXT_SUBS = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'microdvd', 'subviewer', 'sami']);

const probeCache = new Map<string, { mtime: number; info: MediaInfo }>();

/** Reads a file's streams by parsing `ffmpeg -i` output (ffmpeg-static ships no ffprobe). */
export async function probe(path: string): Promise<MediaInfo | null> {
  const bin = ffmpegPath();
  if (!bin) return null;
  let mtime = 0;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    return null;
  }
  const hit = probeCache.get(path);
  if (hit && hit.mtime === mtime) return hit.info;

  const text = await new Promise<string>((resolve) => {
    const p = spawn(bin, ['-hide_banner', '-i', path], { windowsHide: true });
    let out = '';
    p.stderr.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.on('error', () => resolve(''));
    p.on('close', () => resolve(out));
    setTimeout(() => p.kill(), 10000);
  });
  const info = parseProbe(text);
  if (info) probeCache.set(path, { mtime, info });
  return info;
}

export function parseProbe(text: string): MediaInfo | null {
  const container = /^Input #0, ([^,]+(?:,[^ ]+)*), from/m.exec(text)?.[1] ?? '';
  if (!container) return null;
  const dm = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
  const duration = dm ? Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3]) : 0;
  const streams: MediaStreamInfo[] = [];
  const lines = text.split(/\r?\n/);
  const counts = { video: 0, audio: 0, subtitle: 0 };
  for (let i = 0; i < lines.length; i++) {
    const m = /Stream #0:(\d+)(?:\[\w+\])?(?:\(([\w-]+)\))?: (Video|Audio|Subtitle): (\w+)(.*)$/.exec(lines[i]);
    if (!m) continue;
    const kind = m[3].toLowerCase() as MediaStreamInfo['kind'];
    const rest = m[5];
    // Cover art inside audio files shows up as a video stream: skip it.
    if (kind === 'video' && /attached pic/.test(rest)) continue;
    let title = '';
    for (let j = i + 1; j < lines.length && /^\s{4,}/.test(lines[j]) && !/Stream #/.test(lines[j]); j++) {
      const t = /^\s+title\s*:\s*(.*)$/.exec(lines[j]);
      if (t) title = t[1].trim();
    }
    const lang = m[2] && m[2] !== 'und' ? m[2] : '';
    const codec = m[4];
    streams.push({
      kind,
      index: counts[kind]++,
      codec,
      lang,
      title,
      channels: kind === 'audio' ? channelsOf(rest) : undefined,
      isDefault: /\(default\)/.test(rest),
      supported: kind === 'subtitle' ? TEXT_SUBS.has(codec) : true,
    });
  }
  const video = streams.filter((s) => s.kind === 'video');
  const audio = streams.filter((s) => s.kind === 'audio');
  const firstAudio = audio.find((s) => s.isDefault) ?? audio[0];
  const nativeVideo = video.every((s) => NATIVE_VIDEO.has(s.codec));
  const nativeAudio = !firstAudio || NATIVE_AUDIO.has(firstAudio.codec) || /^pcm_/.test(firstAudio.codec);
  return {
    duration,
    container,
    streams,
    needsTranscode: !NATIVE_CONTAINER.test(container) || !nativeVideo || !nativeAudio,
  };
}

function channelsOf(rest: string): number | undefined {
  if (/\bmono\b/.test(rest)) return 1;
  if (/\bstereo\b/.test(rest)) return 2;
  const m = /\b(\d)\.(\d)(?:\(\w+\))?\b/.exec(rest);
  return m ? Number(m[1]) + Number(m[2]) : undefined;
}

// ───── Streaming transcode ─────

export interface StreamOptions {
  /** Seconds into the file to start from. */
  start: number;
  /** Index among the file's audio streams. */
  audio: number;
  /** Re-encode the video even if it could be copied, so it can start between keyframes. */
  exact?: boolean;
}

/** Video codecs the stream copies instead of re-encoding. */
const COPY_VIDEO = new Set(['h264', 'vp9', 'av1']);

function copiesVideo(info: MediaInfo): boolean {
  const v = info.streams.find((s) => s.kind === 'video');
  return !!v && COPY_VIDEO.has(v.codec);
}

/**
 * Where a stream asked to start at `t` really starts. Copied video can only start on a
 * keyframe, so the stream begins at the keyframe before `t` (audio is cut to match, keeping
 * them in sync); the player needs that time to show the right position.
 */
export async function streamStart(path: string, info: MediaInfo, t: number): Promise<number> {
  const bin = ffmpegPath();
  if (!bin || t <= 0 || !copiesVideo(info)) return Math.max(0, t);
  const out = await new Promise<string>((resolve) => {
    const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', t.toFixed(3), '-i', path,
      '-map', '0:V:0', '-c', 'copy', '-copyts', '-frames:v', '1', '-f', 'framemd5', 'pipe:1'], { windowsHide: true });
    let s = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (s += d));
    p.on('error', () => resolve(''));
    p.on('close', () => resolve(s));
    setTimeout(() => p.kill(), 5000);
  });
  const tb = /#tb 0: (\d+)\/(\d+)/.exec(out);
  const row = /^0,\s*-?\d+,\s*(-?\d+),/m.exec(out);
  if (!tb || !row) return t;
  const k = (Number(row[1]) * Number(tb[1])) / Number(tb[2]);
  return Number.isFinite(k) && k >= 0 && k <= t ? k : t;
}

let active: ChildProcess | null = null;

/** Stops the running transcode (only one plays at a time). */
export function stopStream(): void {
  if (active && active.exitCode === null) active.kill('SIGKILL');
  active = null;
}

/**
 * Streams `path` from `start` as fragmented MP4. Streams Chromium can decode are copied,
 * others are re-encoded (H.264 / AAC), so remuxing an MKV with AC3 audio costs almost nothing.
 */
export function openStream(path: string, info: MediaInfo, opts: StreamOptions): Response {
  const bin = ffmpegPath();
  if (!bin) return new Response('ffmpeg not available', { status: 503 });
  stopStream();

  const video = info.streams.find((s) => s.kind === 'video');
  const audios = info.streams.filter((s) => s.kind === 'audio');
  const audio = audios[opts.audio] ?? audios[0];
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (opts.start > 0) args.push('-ss', opts.start.toFixed(3));
  args.push('-i', path);
  if (video) {
    args.push('-map', `0:V:0`);
    if (COPY_VIDEO.has(video.codec) && !opts.exact) args.push('-c:v', 'copy');
    else args.push('-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'film', '-crf', '20', '-pix_fmt', 'yuv420p');
  }
  if (audio) {
    args.push('-map', `0:a:${audio.index}`);
    if (['aac', 'mp3', 'opus', 'flac'].includes(audio.codec)) args.push('-c:a', 'copy');
    else if (video) args.push('-c:a', 'aac', '-b:a', '256k');
    // Audio-only files (WMA, APE, …) stay lossless.
    else args.push('-c:a', 'flac');
  }
  args.push('-sn', '-dn', '-map_metadata', '-1');
  args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '500000', '-f', 'mp4', 'pipe:1');

  const proc = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  active = proc;
  let err = '';
  proc.stderr!.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)));
  proc.on('close', (code) => {
    if (code && code !== 255 && err && active === proc) console.warn('[ffmpeg] transcode failed:', err.trim());
    if (active === proc) active = null;
  });
  // Chromium cancelling the request (seek, new track) closes the pipe and ends ffmpeg.
  proc.stdout!.on('error', () => {});
  const body = Readable.toWeb(proc.stdout!) as ReadableStream;
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': video ? 'video/mp4' : 'audio/mp4', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
  });
}

// ───── Subtitles ─────

/** Converts an embedded text subtitle stream (index among subtitle streams) to WebVTT. */
export function extractSubtitle(path: string, index: number): Promise<string | null> {
  const bin = ffmpegPath();
  if (!bin) return Promise.resolve(null);
  return new Promise((resolve) => {
    const p = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', path, '-map', `0:s:${index}`, '-f', 'webvtt', 'pipe:1'], {
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.on('error', () => resolve(null));
    p.on('close', (code) => resolve(code === 0 ? Buffer.concat(chunks).toString('utf8') : null));
    setTimeout(() => p.kill(), 60000);
  });
}
