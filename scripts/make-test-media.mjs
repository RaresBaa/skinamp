// Dev helper: generates sample files for the ffmpeg, track-selection and subtitle features,
// using the bundled ffmpeg (ffmpeg-static).
//   samples/test-multi.mkv   H.264 + two audio tracks (AAC 440 Hz "eng", AC3 880 Hz "jpn") + an embedded SRT
//   samples/test-old.avi     MPEG-4 Part 2 + MP3 (Chromium can't play it: goes through ffmpeg)
//   samples/test-audio.wma   WMA audio (ditto)
//   samples/test-subs.srt    a subtitle file to drop on the player
//   samples/test-video.en.srt  sidecar for test-video.webm (npm run test-video), loaded automatically
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static');
if (!ffmpeg) throw new Error('ffmpeg-static has no binary for this platform');
mkdirSync('samples', { recursive: true });

const srt = `1
00:00:00,500 --> 00:00:02,500
Hello from an <i>SRT</i> file

2
00:00:03,000 --> 00:00:05,500
Second line
with a break
`;
writeFileSync('samples/test-subs.srt', srt);
writeFileSync('samples/test-video.en.srt', srt);

const run = (args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });

run([
  '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=8',
  '-f', 'lavfi', '-i', 'sine=f=440:d=8',
  '-f', 'lavfi', '-i', 'sine=f=880:d=8',
  '-i', 'samples/test-subs.srt',
  '-map', '0', '-map', '1', '-map', '2', '-map', '3',
  '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '50',
  '-c:a:0', 'aac', '-c:a:1', 'ac3', '-c:s', 'srt',
  '-metadata:s:a:0', 'language=eng', '-metadata:s:a:0', 'title=English 440Hz',
  '-metadata:s:a:1', 'language=jpn', '-metadata:s:a:1', 'title=Japanese 880Hz',
  '-metadata:s:s:0', 'language=eng',
  'samples/test-multi.mkv',
]);
run(['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=6', '-f', 'lavfi', '-i', 'sine=f=330:d=6', '-c:v', 'mpeg4', '-c:a', 'libmp3lame', 'samples/test-old.avi']);
run(['-f', 'lavfi', '-i', 'sine=f=550:d=6', '-c:a', 'wmav2', 'samples/test-audio.wma']);
console.log('wrote samples/test-multi.mkv, test-old.avi, test-audio.wma, test-subs.srt, test-video.en.srt');
