// ffmpeg integration: probing files (streams, duration), streaming formats Chromium can't
// play as fragmented MP4, and extracting embedded text subtitles as WebVTT.
//
// ffmpeg is found, in order: $SKINAMP_FFMPEG, the bundled `ffmpeg-static` binary, then `ffmpeg`
// on PATH. Everything here degrades gracefully when none is available.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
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

// ───── Video encoder: a hardware H.264 encoder when one works, else libx264 ─────

/** Hardware encoders to try, best first, per platform. */
const HW_CANDIDATES: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: ['h264_nvenc', 'h264_qsv', 'h264_amf'],
  linux: ['h264_vaapi', 'h264_nvenc', 'h264_qsv'],
  darwin: ['h264_videotoolbox'],
};
const VAAPI_DEVICE = '/dev/dri/renderD128';

/**
 * ffmpeg arguments for one encoder: `input` goes before `-i` (device set-up), `output` after
 * the video map. Each makes 4:2:0 High-profile H.264 (what Chromium plays) with a keyframe
 * every 250 frames, like libx264's default.
 */
export function encoderArgs(enc: string): { input: string[]; output: string[] } {
  const gop = ['-g', '250'];
  switch (enc) {
    case 'h264_nvenc':
      return { input: [], output: ['-c:v', enc, '-preset', 'p4', '-tune', 'll', '-rc', 'vbr', '-cq', '21', '-b:v', '0', '-profile:v', 'high', '-pix_fmt', 'yuv420p', ...gop] };
    case 'h264_qsv':
      return { input: [], output: ['-c:v', enc, '-preset', 'veryfast', '-global_quality', '21', '-look_ahead', '0', '-profile:v', 'high', '-pix_fmt', 'nv12', ...gop] };
    case 'h264_amf':
      return { input: [], output: ['-c:v', enc, '-usage', 'transcoding', '-quality', 'speed', '-rc', 'cqp', '-qp_i', '20', '-qp_p', '22', '-profile:v', 'high', '-pix_fmt', 'nv12', ...gop] };
    case 'h264_vaapi':
      return { input: ['-vaapi_device', VAAPI_DEVICE], output: ['-vf', 'format=nv12,hwupload', '-c:v', enc, '-qp', '21', '-profile:v', 'high', ...gop] };
    case 'h264_videotoolbox':
      return { input: [], output: ['-c:v', enc, '-realtime', '1', '-b:v', '8M', '-profile:v', 'high', '-pix_fmt', 'nv12', ...gop] };
    default:
      return { input: [], output: ['-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'film', '-crf', '20', '-pix_fmt', 'yuv420p'] };
  }
}

/** Encoders that failed during this run (not tried again). */
const badEncoders = new Set<string>();
let hwProbe: Promise<string | null> | null = null;

function runQuiet(bin: string, args: string[], timeout: number): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const p = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
    p.stderr.setEncoding('utf8').on('data', (d: string) => (out = (out + d).slice(-20000)));
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.on('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, out });
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

/**
 * The hardware encoder to use, or null: the first candidate ffmpeg lists that also encodes a
 * short test clip (a listed encoder can still lack the GPU or the driver). Probed once per run,
 * the first time a re-encode is needed, so startup isn't slowed.
 */
function hardwareEncoder(bin: string): Promise<string | null> {
  hwProbe ??= (async () => {
    const candidates = process.env.SKINAMP_HW_ENCODERS?.split(',').filter(Boolean) ?? HW_CANDIDATES[process.platform] ?? [];
    const list = (await runQuiet(bin, ['-hide_banner', '-encoders'], 10000)).out;
    for (const enc of candidates) {
      if (!/^[\w]+$/.test(enc) || !list.split(/\s+/).includes(enc)) continue;
      if (enc === 'h264_vaapi' && !existsSync(VAAPI_DEVICE)) continue;
      const { input, output } = encoderArgs(enc);
      const r = await runQuiet(
        bin,
        ['-hide_banner', '-loglevel', 'error', '-nostdin', ...input, '-f', 'lavfi', '-i', 'color=size=256x144:rate=30', '-frames:v', '30', ...output, '-f', 'null', '-'],
        15000,
      );
      if (r.code === 0) {
        console.log(`[ffmpeg] video encoder: ${enc} (hardware)`);
        return enc;
      }
    }
    console.log('[ffmpeg] video encoder: libx264 (no working hardware encoder)');
    return null;
  })();
  return hwProbe;
}

/** The encoder for a re-encode now: hardware when allowed and working, else libx264. */
async function videoEncoder(bin: string, hardware: boolean): Promise<string> {
  if (!hardware) return 'libx264';
  const hw = await hardwareEncoder(bin);
  return hw && !badEncoders.has(hw) ? hw : 'libx264';
}

// ───── Streaming transcode ─────

export interface StreamOptions {
  /** Seconds into the file to start from. */
  start: number;
  /** Index among the file's audio streams. */
  audio: number;
  /** Re-encode the video even if it could be copied, so it can start between keyframes. */
  exact?: boolean;
  /** Use a hardware video encoder when one works (right-click → Settings). */
  hardware?: boolean;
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
/** Bumped by every new stream and by stopStream: a replaced stream doesn't retry or close. */
let streamGen = 0;

/** Stops the running transcode (only one plays at a time). */
export function stopStream(): void {
  streamGen++;
  if (active && active.exitCode === null) active.kill('SIGKILL');
  active = null;
}

/** The ffmpeg command line for a stream; `encoder` is used when the video is re-encoded. */
export function streamArgs(path: string, info: MediaInfo, opts: StreamOptions, encoder = 'libx264'): { args: string[]; reencodes: boolean } {
  const video = info.streams.find((s) => s.kind === 'video');
  const audios = info.streams.filter((s) => s.kind === 'audio');
  const audio = audios[opts.audio] ?? audios[0];
  const reencodes = !!video && !(COPY_VIDEO.has(video.codec) && !opts.exact);
  const enc = encoderArgs(reencodes ? encoder : 'libx264');
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (reencodes) args.push(...enc.input);
  if (opts.start > 0) args.push('-ss', opts.start.toFixed(3));
  args.push('-i', path);
  if (video) {
    args.push('-map', `0:V:0`);
    if (reencodes) args.push(...enc.output);
    else args.push('-c:v', 'copy');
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
  return { args, reencodes };
}

/**
 * Streams `path` from `start` as fragmented MP4. Streams Chromium can decode are copied,
 * others are re-encoded (H.264 / AAC), so remuxing an MKV with AC3 audio costs almost nothing.
 * Re-encoded video uses a hardware encoder when one works; if it fails before sending
 * anything, the stream starts over with libx264 and that encoder isn't used again this run.
 */
export function openStream(path: string, info: MediaInfo, opts: StreamOptions): Response {
  const bin = ffmpegPath();
  if (!bin) return new Response('ffmpeg not available', { status: 503 });
  stopStream();
  const gen = streamGen;
  const hasVideo = info.streams.some((s) => s.kind === 'video');
  let proc: ChildProcess | null = null;

  const body = new ReadableStream<Uint8Array>({
    start: async (ctl) => {
      const finish = () => {
        try {
          ctl.close();
        } catch {
          /* cancelled already */
        }
      };
      const run = (encoder: string) => {
        const { args, reencodes } = streamArgs(path, info, opts, encoder);
        const p = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        proc = active = p;
        let err = '';
        let sent = false;
        p.stderr!.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)));
        // Chromium cancelling the request (seek, new track) cancels the body, which ends ffmpeg.
        p.stdout!.on('error', () => {});
        p.stdout!.on('data', (d: Buffer) => {
          sent = true;
          try {
            ctl.enqueue(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
          } catch {
            p.kill('SIGKILL');
          }
        });
        p.on('error', (e) => {
          if (active === p) active = null;
          console.warn('[ffmpeg] could not start:', e.message);
          finish();
        });
        p.on('close', (code) => {
          if (active === p) active = null;
          if (gen !== streamGen) return finish(); // replaced or stopped
          const failed = !!code && code !== 255;
          if (failed && !sent && reencodes && encoder !== 'libx264') {
            badEncoders.add(encoder);
            console.warn(`[ffmpeg] ${encoder} failed, using libx264 from now on:`, err.trim());
            return run('libx264');
          }
          if (failed && err) console.warn('[ffmpeg] transcode failed:', err.trim());
          finish();
        });
      };
      const encoder = streamArgs(path, info, opts).reencodes ? await videoEncoder(bin, opts.hardware !== false) : 'libx264';
      if (gen !== streamGen) return finish();
      run(encoder);
    },
    cancel: () => {
      const p = proc as ChildProcess | null;
      if (p && p.exitCode === null) p.kill('SIGKILL');
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': hasVideo ? 'video/mp4' : 'audio/mp4', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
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
