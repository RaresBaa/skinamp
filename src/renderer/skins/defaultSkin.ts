// The built-in skin: a round "disc" player with a radial visualizer.
import { formatTime, type PlayerCore } from '../core/player';
import { elementHitTest, setHitTest, startWindowDrag } from '../shell/windowShell';
import type { SkinInstance } from './skin';

const SIZE = 380;
/** The video panel slides out to the right of the disc. */
const PANEL_X = 352;
const PANEL_H = 228;
const PANEL_GAP = 14;
const RING_R = 144;
const RING_LEN = 2 * Math.PI * RING_R;

const icons = {
  prev: '<svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M12 3l7 8h-4v6H9v-6H5zM5 19h14v2H5z"/></svg>',
  fullscreen: '<svg viewBox="0 0 24 24"><path d="M3 3h6v2H5v4H3zM15 3h6v6h-2V5h-4zM3 15h2v4h4v2H3zM19 15h2v6h-6v-2h4z"/></svg>',
  fit: '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zm2 2v10h14V7z"/></svg>',
  cc: '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zm2 2v10h14V7zm2 2h4v2H8v2h3v2H7zm6 0h4v2h-3v2h3v2h-4z"/></svg>',
  hide: '<svg viewBox="0 0 24 24"><path d="M6 5l13 14-1.4 1.4L4.6 6.4zM17.6 5L19 6.4 6.4 19 5 17.6z"/></svg>',
  shuffle:
    '<svg viewBox="0 0 24 24"><path d="M17 3l4 4-4 4V8h-2.6l-3 4 3 4H17v-3l4 4-4 4v-3h-3.6l-3.4-4.5L6.6 18H3v-2h2.6l3-4-3-4H3V6h3.6l3.4 4.5L13.4 6H17z"/></svg>',
};

export function createDefaultSkin(stage: HTMLElement, player: PlayerCore): SkinInstance {
  window.api.window.setSize(SIZE, SIZE);

  const root = document.createElement('div');
  root.className = 'ds-root';
  root.innerHTML = `
    <canvas class="ds-viz" width="${SIZE * 2}" height="${SIZE * 2}"></canvas>
    <div class="ds-disc">
      <svg class="ds-ring" viewBox="0 0 300 300">
        <defs>
          <linearGradient id="ds-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stop-color="#5ad1ff"/><stop offset="1" stop-color="#b26bff"/>
          </linearGradient>
        </defs>
        <circle class="track" cx="150" cy="150" r="${RING_R}"/>
        <circle class="fill" cx="150" cy="150" r="${RING_R}" stroke-dasharray="${RING_LEN}" stroke-dashoffset="${RING_LEN}"/>
        <circle class="intro" cx="150" cy="150" r="${RING_R}"/>
        <circle class="hit" cx="150" cy="150" r="${RING_R}"/>
      </svg>
      <div class="ds-orbs">
        <button class="ds-orb menu" title="Menu"></button>
        <button class="ds-orb min" title="Minimize"></button>
        <button class="ds-orb close" title="Close"></button>
      </div>
      <div class="ds-time">0:00 / 0:00</div>
      <div class="ds-art"></div>
      <div class="ds-title"><span>Drop music or a .wmz skin here</span></div>
      <div class="ds-sub">right-click for the menu</div>
      <div class="ds-controls">
        <button class="ds-btn" data-a="shuffle" title="Shuffle">${icons.shuffle}</button>
        <button class="ds-btn" data-a="prev" title="Previous">${icons.prev}</button>
        <button class="ds-btn big" data-a="toggle" title="Play / Pause">${icons.play}</button>
        <button class="ds-btn" data-a="next" title="Next">${icons.next}</button>
        <button class="ds-btn" data-a="open" title="Open files">${icons.open}</button>
      </div>
      <div class="ds-vol"></div>
    </div>
    <div class="ds-video">
      <div class="ds-video-bar">
        <button class="ds-vbtn ds-cc" data-v="cc" title="Subtitles">${icons.cc}</button>
        <button class="ds-vbtn" data-v="fit" title="Picture: fit / fill / stretch">${icons.fit}</button>
        <button class="ds-vbtn" data-v="fullscreen" title="Fullscreen (double-click)">${icons.fullscreen}</button>
        <button class="ds-vbtn" data-v="hide" title="Hide video">${icons.hide}</button>
      </div>
    </div>`;
  stage.appendChild(root);

  const $ = <T extends Element>(sel: string) => root.querySelector(sel) as T;
  const disc = $<HTMLDivElement>('.ds-disc');
  const fill = $<SVGCircleElement>('.fill');
  const hit = $<SVGCircleElement>('.hit');
  const time = $<HTMLDivElement>('.ds-time');
  const art = $<HTMLDivElement>('.ds-art');
  const title = $<HTMLDivElement>('.ds-title');
  const sub = $<HTMLDivElement>('.ds-sub');
  const toggleBtn = $<HTMLButtonElement>('[data-a="toggle"]');
  const shuffleBtn = $<HTMLButtonElement>('[data-a="shuffle"]');
  const vol = $<HTMLDivElement>('.ds-vol');
  const viz = $<HTMLCanvasElement>('.ds-viz');
  const video = $<HTMLDivElement>('.ds-video');

  setHitTest(elementHitTest(root));

  disc.addEventListener('mousedown', (e) => {
    if (e.target === disc || (e.target as Element).closest('.ds-art, .ds-title, .ds-sub, .ds-time')) startWindowDrag(e);
  });

  root.querySelectorAll<HTMLButtonElement>('.ds-btn').forEach((b) =>
    b.addEventListener('click', () => {
      switch (b.dataset.a) {
        case 'toggle':
          player.toggle();
          break;
        case 'prev':
          player.previous();
          break;
        case 'next':
          player.next();
          break;
        case 'open':
          void window.api.openFiles().then((t) => player.add(t));
          break;
        case 'shuffle':
          player.shuffle = !player.shuffle;
          shuffleBtn.classList.toggle('on', player.shuffle);
          break;
      }
    }),
  );

  $<HTMLButtonElement>('.ds-orb.menu').addEventListener('click', () => window.api.showContextMenu());
  $<HTMLButtonElement>('.ds-orb.min').addEventListener('click', () => window.api.window.minimize());
  $<HTMLButtonElement>('.ds-orb.close').addEventListener('click', () => {
    root.classList.add('closing');
    setTimeout(() => window.api.window.close(), 450);
  });

  // Click anywhere on the ring to seek.
  hit.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    const r = disc.getBoundingClientRect();
    const angle = Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
    const frac = ((angle + Math.PI / 2 + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI);
    if (player.duration) player.seek(frac * player.duration);
  });

  // Mouse wheel = volume.
  let volTimer = 0;
  root.addEventListener('wheel', (e) => {
    player.setVolume(player.volume + (e.deltaY < 0 ? 0.05 : -0.05));
    vol.textContent = `volume ${Math.round(player.volume * 100)}%`;
    vol.classList.add('show');
    clearTimeout(volTimer);
    volTimer = window.setTimeout(() => vol.classList.remove('show'), 900);
  });

  const renderTrack = () => {
    const t = player.current;
    const text = t ? t.title : 'Drop music or a .wmz skin here';
    title.innerHTML = '';
    const span = document.createElement('span');
    span.textContent = text;
    title.appendChild(span);
    title.classList.remove('scroll');
    requestAnimationFrame(() => {
      if (span.scrollWidth > title.clientWidth) {
        title.style.setProperty('--ds-marquee-dur', `${Math.max(6, text.length / 4)}s`);
        title.classList.add('scroll');
      }
    });
    sub.textContent = t ? [t.artist, t.album].filter(Boolean).join(' — ') || t.fileName : 'right-click for the menu';
    art.style.backgroundImage = t?.cover ? `url("${t.cover}")` : '';
  };

  const renderState = () => {
    const playing = player.state === 'playing' || player.state === 'buffering';
    root.classList.toggle('playing', playing);
    toggleBtn.innerHTML = playing ? icons.pause : icons.play;
  };

  const renderTime = () => {
    const d = player.duration;
    const p = player.position;
    time.textContent = `${formatTime(p)} / ${formatTime(d)}`;
    fill.style.strokeDashoffset = String(RING_LEN * (1 - (d ? Math.min(1, p / d) : 0)));
  };

  // ── Video panel: the player's <video> is moved into it while the track has a picture ──
  let panelOpen = false;
  let dismissedFor = '';
  let hideTimer = 0;
  const panelWidth = () => {
    const aspect = player.videoWidth / Math.max(1, player.videoHeight);
    return Math.round(Math.max(PANEL_H, Math.min(PANEL_H * 2.3, PANEL_H * aspect)));
  };
  const renderVideo = () => {
    const want = player.hasVideo && dismissedFor !== player.current?.url;
    if (want) {
      clearTimeout(hideTimer);
      const w = panelWidth();
      window.api.window.setSize(PANEL_X + w + PANEL_GAP, SIZE);
      video.style.setProperty('--ds-video-w', `${w}px`);
      if (!player.fullscreen && player.media.parentNode !== video) video.prepend(player.media);
      root.classList.add('video');
      panelOpen = true;
    } else if (panelOpen) {
      panelOpen = false;
      root.classList.remove('video');
      // Let the panel slide back in before shrinking the window.
      hideTimer = window.setTimeout(() => {
        if (player.media.parentNode === video) document.body.appendChild(player.media);
        window.api.window.setSize(SIZE, SIZE);
      }, 320);
    }
  };
  video.addEventListener('mousedown', (e) => {
    if (!(e.target as Element).closest('button')) startWindowDrag(e);
  });
  video.addEventListener('dblclick', (e) => {
    if (!(e.target as Element).closest('button')) player.requestFullscreen(true);
  });
  video.querySelectorAll<HTMLButtonElement>('.ds-vbtn').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.v === 'fullscreen') player.requestFullscreen(true);
      if (b.dataset.v === 'cc') cycleSubtitles();
      if (b.dataset.v === 'fit') player.videoFit = player.videoFit === 'contain' ? 'cover' : player.videoFit === 'cover' ? 'fill' : 'contain';
      if (b.dataset.v === 'hide') {
        dismissedFor = player.current?.url ?? '';
        renderVideo();
      }
    }),
  );

  const ccBtn = video.querySelector<HTMLButtonElement>('.ds-cc')!;
  // Off → each subtitle track → off. With none yet, offer to load a file.
  const cycleSubtitles = async () => {
    const n = player.subtitleTracks.length;
    if (!n) {
      const file = await window.api.media.pickSubtitle();
      if (file) player.addSubtitleFile(file);
      return;
    }
    void player.setSubtitleTrack(player.subtitleTrack + 1 >= n ? -1 : player.subtitleTrack + 1);
  };
  const renderTracks = () => {
    const cur = player.subtitleTracks[player.subtitleTrack];
    ccBtn.classList.toggle('on', !!cur);
    ccBtn.title = player.subtitleTracks.length ? `Subtitles: ${cur?.label ?? 'off'}` : 'Load subtitles…';
  };
  renderTracks();

  const offs = [
    player.on('tracks', renderTracks),
    player.on('video', renderVideo),
    player.on('track', () => {
      dismissedFor = '';
    }),
    player.on('track', renderTrack),
    player.on('state', renderState),
    player.on('time', renderTime),
    player.on('error', () => (sub.textContent = player.lastError)),
  ];
  renderTrack();
  renderState();
  renderTime();
  renderVideo();

  // Radial spectrum around the disc.
  const ctx = viz.getContext('2d')!;
  const bins = new Uint8Array(player.analyserBins);
  const BARS = 96;
  const smooth = new Float32Array(BARS);
  let raf = 0;
  const draw = () => {
    raf = requestAnimationFrame(draw);
    const scale = 2;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    const has = player.frequencies(bins);
    const cx = SIZE / 2;
    const cy = SIZE / 2;
    const base = 152;
    for (let i = 0; i < BARS; i++) {
      // Mirror the spectrum around the circle: bass at the top, treble at the bottom.
      const half = i < BARS / 2 ? i : BARS - 1 - i;
      const bin = player.bandBin(half, BARS / 2);
      const v = has ? bins[bin] / 255 : 0;
      smooth[i] += (v - smooth[i]) * 0.35;
      const len = 2 + smooth[i] * 34;
      const a = (i / BARS) * Math.PI * 2 - Math.PI / 2;
      const hue = 195 + (i / BARS) * 90;
      ctx.strokeStyle = `hsla(${hue}, 90%, 65%, ${0.25 + smooth[i] * 0.75})`;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * base, cy + Math.sin(a) * base);
      ctx.lineTo(cx + Math.cos(a) * (base + len), cy + Math.sin(a) * (base + len));
      ctx.stroke();
    }
  };
  draw();

  return {
    // Right-click → Video window: hides the panel, or brings it back for this track.
    toggleVideo() {
      if (panelOpen) dismissedFor = player.current?.url ?? '';
      else if (player.hasVideo) dismissedFor = '';
      else return false;
      renderVideo();
    },
    destroy() {
      cancelAnimationFrame(raf);
      clearTimeout(hideTimer);
      offs.forEach((off) => off());
      if (player.media.parentNode === video) document.body.appendChild(player.media);
      root.remove();
    },
  };
}
