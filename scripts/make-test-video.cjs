// Dev helper: records a short animated test video (WebM, VP8 + a tone) with Electron's own
// MediaRecorder, so video features can be tried without ffmpeg or downloads.
// Usage: npx electron scripts/make-test-video.cjs [out.webm] [seconds] [width] [height]
const { app, BrowserWindow } = require('electron');
const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

const args = process.argv.slice(2).filter((a) => !a.startsWith('-') && !a.endsWith('.cjs'));
const out = resolve(args[0] || 'samples/test-video.webm');
const seconds = Number(args[1]) || 6;
const width = Number(args[2]) || 640;
const height = Number(args[3]) || 360;

const page = `<!doctype html><canvas width="${width}" height="${height}"></canvas><script>
async function record() {
  const c = document.querySelector('canvas');
  const g = c.getContext('2d');
  const actx = new AudioContext();
  const osc = actx.createOscillator();
  const gain = actx.createGain();
  gain.gain.value = 0.15;
  const dest = actx.createMediaStreamDestination();
  osc.connect(gain).connect(dest);
  osc.start();
  const stream = new MediaStream([...c.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 2e6 });
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  const t0 = performance.now();
  const timer = setInterval(() => {
    const t = (performance.now() - t0) / 1000;
    osc.frequency.value = 220 + 220 * ((t * 2) % 1);
    const grad = g.createLinearGradient(0, 0, ${width}, ${height});
    grad.addColorStop(0, 'hsl(' + ((t * 60) % 360) + ',70%,35%)');
    grad.addColorStop(1, 'hsl(' + ((t * 60 + 120) % 360) + ',70%,20%)');
    g.fillStyle = grad;
    g.fillRect(0, 0, ${width}, ${height});
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(${width} / 2 + Math.cos(t * 2) * ${width} / 3, ${height} / 2 + Math.sin(t * 3) * ${height} / 4, ${height} / 8, 0, Math.PI * 2);
    g.fill();
    g.font = 'bold ${Math.round(height / 6)}px sans-serif';
    g.textAlign = 'center';
    g.fillText('Skinamp ' + t.toFixed(1) + 's', ${width} / 2, ${height} - ${Math.round(height / 10)});
    g.strokeStyle = '#ff0';
    g.lineWidth = 6;
    g.strokeRect(3, 3, ${width} - 6, ${height} - 6);
  }, 1000 / 30);
  rec.start(250);
  await new Promise((r) => setTimeout(r, ${seconds * 1000}));
  rec.stop();
  await new Promise((r) => (rec.onstop = r));
  clearInterval(timer);
  const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}
</script>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  await win.loadURL(`data:text/html;base64,${Buffer.from(page).toString('base64')}`);
  const b64 = await win.webContents.executeJavaScript('record()');
  writeFileSync(out, Buffer.from(b64, 'base64'));
  console.log(`wrote ${out} (${seconds}s, ${width}x${height})`);
  app.quit();
});
