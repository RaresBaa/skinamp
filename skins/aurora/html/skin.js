// Aurora — reference native skin. Everything here goes through window.skinamp (the SDK).
const $ = (id) => document.getElementById(id);
const { player, formatTime } = skinamp;

// ── track info ──
skinamp.on('track', (s) => {
  const t = s.track;
  const title = $('title');
  title.textContent = t ? t.title : 'Drop music on me';
  $('meta').textContent = t ? [t.artist, t.album].filter(Boolean).join(' — ') || ' ' : 'right-click for the menu';
  $('cover').style.backgroundImage = t && t.cover ? `url("${t.cover}")` : '';
  const box = title.parentElement;
  box.classList.remove('scroll');
  requestAnimationFrame(() => {
    if (title.scrollWidth > box.clientWidth) {
      box.style.setProperty('--dur', `${Math.max(8, title.textContent.length / 3)}s`);
      box.classList.add('scroll');
    }
  });
});

// ── play state ──
const PLAY = 'M7 4v16l13-8z';
const PAUSE = 'M6 4h4v16H6zM14 4h4v16h-4z';
skinamp.on('playstate', (s) => {
  const playing = s.playState === 'playing' || s.playState === 'buffering';
  document.body.classList.toggle('playing', playing);
  $('playIcon').setAttribute('d', playing ? PAUSE : PLAY);
});

// ── time + seek bar ──
let seeking = false;
skinamp.on('time', (s) => {
  $('time').textContent = `${formatTime(s.position)} / ${formatTime(s.duration)}`;
  if (!seeking) setSeek(s.duration ? s.position / s.duration : 0);
});
function setSeek(f) {
  const pct = `${Math.max(0, Math.min(1, f)) * 100}%`;
  $('fill').style.width = pct;
  $('knob').style.left = pct;
}
const seekFrac = (e) => {
  const r = $('seek').getBoundingClientRect();
  return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
};
$('seek').addEventListener('mousedown', (e) => {
  seeking = true;
  setSeek(seekFrac(e));
  const move = (ev) => setSeek(seekFrac(ev));
  const up = (ev) => {
    seeking = false;
    const s = skinamp.state;
    if (s && s.duration) player.seek(seekFrac(ev) * s.duration);
    removeEventListener('mousemove', move);
    removeEventListener('mouseup', up);
  };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
});

// ── buttons ──
$('play').onclick = () => player.toggle();
$('prev').onclick = () => player.previous();
$('next').onclick = () => player.next();
$('open').onclick = () => player.openFiles();
$('min').onclick = () => skinamp.window.minimize();
$('close').onclick = () => {
  document.body.classList.add('closing');
  setTimeout(() => skinamp.window.close(), 450);
};
// Mouse wheel anywhere = volume.
addEventListener('wheel', (e) => {
  const s = skinamp.state;
  if (s) player.setVolume(Math.max(0, Math.min(1, s.volume + (e.deltaY < 0 ? 0.05 : -0.05))));
});
addEventListener('keydown', (e) => {
  if (e.code === 'Space') player.toggle();
});

// ── video: grow the window and reveal the screen while the track has a picture ──
const FITS = ['contain', 'cover', 'fill'];
const FIT_NAMES = { contain: 'Fit', cover: 'Fill', fill: 'Stretch' };
skinamp.on('videosize', (s) => {
  const on = !!s.video;
  if (on === document.body.classList.contains('video')) return void ($('fit').textContent = FIT_NAMES[s.videoFit]);
  document.body.classList.toggle('video', on);
  skinamp.window.setSize(400, on ? 340 : 160);
  $('fit').textContent = FIT_NAMES[s.videoFit];
});
$('fs').onclick = () => skinamp.video.setFullscreen(true);
$('fit').onclick = () => {
  const s = skinamp.state;
  skinamp.video.setFit(FITS[(FITS.indexOf(s ? s.videoFit : 'contain') + 1) % FITS.length]);
};
$('screen').addEventListener('dblclick', (e) => {
  if (!e.target.closest('button')) skinamp.video.toggleFullscreen();
});

// ── aurora visualizer: soft ribbons driven by the spectrum ──
const canvas = document.querySelector('.aurora');
const g = canvas.getContext('2d');
const BANDS = 24;
let bands = new Array(BANDS).fill(0);
const smooth = new Array(BANDS).fill(0);
skinamp.spectrum(BANDS, (b) => (bands = b));
let t0 = performance.now();
function draw(now) {
  requestAnimationFrame(draw);
  const w = (canvas.width = canvas.clientWidth);
  const h = (canvas.height = canvas.clientHeight);
  const t = (now - t0) / 1000;
  g.clearRect(0, 0, w, h);
  for (let i = 0; i < BANDS; i++) smooth[i] += (bands[i] - smooth[i]) * 0.2;
  const colors = ['#47f5c3', '#6c8cff', '#d86bff'];
  for (let k = 0; k < 3; k++) {
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += 6) {
      const band = smooth[Math.min(BANDS - 1, Math.floor((x / w) * BANDS))] || 0;
      const wave = Math.sin(x / 40 + t * (0.6 + k * 0.3) + k * 2) * 6;
      const y = h - 8 - band * h * (0.9 - k * 0.2) - wave - 6 * k;
      g.lineTo(x, y);
    }
    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = colors[k] + '55';
    g.fill();
  }
}
requestAnimationFrame(draw);
