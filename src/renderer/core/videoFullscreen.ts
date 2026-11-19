// Fullscreen video, shared by every skin engine. The main window is resized to cover its
// display, and the player's single <video> is moved into a black overlay with auto-hiding
// controls. Exiting puts the window and the <video> back where they were.
import { getMainShell } from '../shell/windowShell';
import { formatTime, type PlayerCore } from './player';

const IDLE_MS = 2500;

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  exit: '<svg viewBox="0 0 24 24"><path d="M9 3v6H3V7h4V3zM15 3h2v4h4v2h-6zM3 15h6v6H7v-4H3zM15 15h6v2h-4v4h-2z"/></svg>',
  fit: '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zm2 2v10h14V7z"/></svg>',
  cc: '<svg viewBox="0 0 24 24"><path d="M3 5h18v14H3zm2 2v10h14V7zm2 2h4v2H8v2h3v2H7zm6 0h4v2h-3v2h3v2h-4z"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M12 3v10.5A4 4 0 1 0 14 17V7h4V3z"/></svg>',
};
const FIT_LABEL = { contain: 'Fit', cover: 'Fill', fill: 'Stretch' } as const;
const FIT_ORDER = ['contain', 'cover', 'fill'] as const;

export function installVideoFullscreen(core: PlayerCore): void {
  let overlay: HTMLDivElement | null = null;
  let cleanup: (() => void) | null = null;

  const enter = () => {
    if (overlay || !core.hasVideo) return;
    const media = core.media;
    const home = { parent: media.parentNode, next: media.nextSibling, css: media.style.cssText, cls: media.className };
    const release = getMainShell().capture();

    overlay = document.createElement('div');
    overlay.className = 'vfs';
    overlay.tabIndex = -1;
    overlay.innerHTML = `
      <div class="vfs-bar">
        <button class="vfs-btn" data-a="toggle"></button>
        <span class="vfs-time"></span>
        <div class="vfs-seek"><div class="vfs-fill"></div></div>
        <button class="vfs-btn vfs-audio" data-a="audio" title="Audio track (A)">${ICON.audio}<span></span></button>
        <button class="vfs-btn vfs-cc" data-a="cc" title="Subtitles (C)">${ICON.cc}<span></span></button>
        <button class="vfs-btn vfs-fit" data-a="fit" title="Picture: fit / fill / stretch">${ICON.fit}<span></span></button>
        <button class="vfs-btn" data-a="exit" title="Exit fullscreen (Esc)">${ICON.exit}</button>
      </div>`;
    media.className = 'core-media vfs-media';
    media.style.cssText = `object-fit: ${core.videoFit}`;
    overlay.prepend(media);
    document.body.appendChild(overlay);
    overlay.focus();

    const $ = <T extends Element>(s: string) => overlay!.querySelector(s) as T;
    const toggle = $<HTMLButtonElement>('[data-a="toggle"]');
    const time = $<HTMLSpanElement>('.vfs-time');
    const seek = $<HTMLDivElement>('.vfs-seek');
    const fill = $<HTMLDivElement>('.vfs-fill');
    const fitLabel = $<HTMLSpanElement>('.vfs-fit span');
    const audioBtn = $<HTMLButtonElement>('.vfs-audio');
    const ccBtn = $<HTMLButtonElement>('.vfs-cc');
    const short = (t: { label: string; lang: string } | undefined, i: number) =>
      t ? (t.lang ? t.lang.toUpperCase() : String(i + 1)) : 'Off';
    const renderTracks = () => {
      const a = core.audioTracks;
      audioBtn.hidden = a.length < 2;
      audioBtn.querySelector('span')!.textContent = short(a[core.audioTrack], core.audioTrack);
      audioBtn.title = `Audio: ${a[core.audioTrack]?.label ?? ''} (A)`;
      const s = core.subtitleTracks;
      ccBtn.hidden = !s.length;
      ccBtn.classList.toggle('on', core.subtitleTrack >= 0);
      ccBtn.querySelector('span')!.textContent = short(s[core.subtitleTrack], core.subtitleTrack);
      ccBtn.title = `Subtitles: ${s[core.subtitleTrack]?.label ?? 'off'} (C)`;
    };
    const nextAudio = () => core.setAudioTrack((core.audioTrack + 1) % Math.max(1, core.audioTracks.length));
    // Off → each track → off
    const nextSubs = () => {
      const n = core.subtitleTracks.length;
      if (n) void core.setSubtitleTrack(core.subtitleTrack + 1 >= n ? -1 : core.subtitleTrack + 1);
    };

    const render = () => {
      const playing = core.state === 'playing' || core.state === 'buffering';
      toggle.innerHTML = playing ? ICON.pause : ICON.play;
      time.textContent = `${formatTime(core.position)} / ${formatTime(core.duration)}`;
      fill.style.width = `${core.duration ? Math.min(100, (core.position / core.duration) * 100) : 0}%`;
      fitLabel.textContent = FIT_LABEL[core.videoFit];
      media.style.objectFit = core.videoFit;
    };
    const offs = [core.on('state', render), core.on('time', render), core.on('video', render), core.on('tracks', renderTracks)];
    render();
    renderTracks();

    // Controls and cursor hide after a moment without mouse movement.
    let idle = 0;
    const wake = () => {
      overlay?.classList.remove('idle');
      clearTimeout(idle);
      idle = window.setTimeout(() => overlay?.classList.add('idle'), IDLE_MS);
    };
    wake();
    overlay.addEventListener('mousemove', wake);

    overlay.addEventListener('click', (e) => {
      const a = (e.target as Element).closest<HTMLElement>('[data-a]')?.dataset.a;
      if (a === 'toggle') core.toggle();
      else if (a === 'exit') exit();
      else if (a === 'audio') nextAudio();
      else if (a === 'cc') nextSubs();
      else if (a === 'fit') core.videoFit = FIT_ORDER[(FIT_ORDER.indexOf(core.videoFit) + 1) % FIT_ORDER.length];
      else if (e.target === media) core.toggle();
    });
    overlay.addEventListener('dblclick', (e) => {
      if (e.target === media) exit();
    });
    seek.addEventListener('mousedown', (e) => {
      const at = (ev: MouseEvent) => {
        const r = seek.getBoundingClientRect();
        if (core.duration) core.seek(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * core.duration);
      };
      at(e);
      const up = () => {
        removeEventListener('mousemove', at);
        removeEventListener('mouseup', up);
      };
      addEventListener('mousemove', at);
      addEventListener('mouseup', up);
    });
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape' || e.key === 'f' || e.key === 'F') exit();
      else if (e.code === 'Space') core.toggle();
      else if (e.key === 'c' || e.key === 'C') nextSubs();
      else if (e.key === 'a' || e.key === 'A') nextAudio();
      else if (e.key === 'ArrowLeft') core.skipBy(-5);
      else if (e.key === 'ArrowRight') core.skipBy(5);
      else if (e.key === 'ArrowUp') core.setVolume(core.volume + 0.05);
      else if (e.key === 'ArrowDown') core.setVolume(core.volume - 0.05);
      else return;
      e.preventDefault();
    });
    overlay.addEventListener('wheel', (e) => core.setVolume(core.volume + (e.deltaY < 0 ? 0.05 : -0.05)));

    window.api.window.setFullscreen(true);
    core.setFullscreenFlag(true);

    cleanup = () => {
      clearTimeout(idle);
      offs.forEach((off) => off());
      media.className = home.cls;
      media.style.cssText = home.css;
      media.style.objectFit = core.videoFit;
      // Moving a playing media element within the document doesn't pause it.
      if (home.parent?.isConnected) home.parent.insertBefore(media, home.next?.parentNode === home.parent ? home.next : null);
      else document.body.appendChild(media);
      window.api.window.setFullscreen(false);
      release();
    };
  };

  const exit = () => {
    if (!overlay) return;
    cleanup?.();
    cleanup = null;
    overlay.remove();
    overlay = null;
    core.setFullscreenFlag(false);
  };

  core.fullscreenHandler = (on) => (on ? enter() : exit());
}
