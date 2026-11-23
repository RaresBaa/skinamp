// Hosts the hidden music.youtube.com page that plays YouTube Music tracks (see
// preload/ytPlayerPreload.ts) and relays between it and the player in the main window.
import { BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import type { YtPlayerCommand, YtPlayerStatus, YtVideoSignal } from '../../shared/ytmusic';
import { YTM_ORIGIN } from './innertube';
import { YTM_PARTITION, ytSession } from './session';

const watchUrl = (videoId: string) => `${YTM_ORIGIN}/watch?v=${encodeURIComponent(videoId)}`;

export interface YtPlayerHostOptions {
  /** Where status and visualizer frames go (the main window's renderer). */
  target(): Electron.WebContents | null;
  /** The page hit YouTube's cookie-consent wall: let the user deal with it. */
  onConsent(): void;
  /** An ad started or ended, or became skippable. */
  onAd(ad: boolean, skippable: boolean): void;
  /** The track the hidden page plays changed ('' = none). */
  onNowPlaying(videoId: string): void;
}

export class YtPlayerHost {
  private win: BrowserWindow | null = null;
  /** What a (re)loaded page should do: handed to its preload when it starts. */
  private desired = {
    videoId: '',
    autoplay: false,
    volume: 0.8,
    muted: false,
    eq: { enabled: true, gains: Array<number>(10).fill(0), preamp: 0, balance: 0 },
  };
  private ready = false;
  private lastAd = { ad: false, skippable: false };
  private loadTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: YtPlayerHostOptions) {
    const fromPage = (e: Electron.IpcMainEvent) => !!this.win && !this.win.isDestroyed() && e.sender === this.win.webContents;
    ipcMain.on('ytp:init', (e) => {
      if (!fromPage(e)) return void (e.returnValue = null);
      this.ready = true;
      e.returnValue = this.desired;
    });
    ipcMain.on('ytp:status', (e, s: YtPlayerStatus) => {
      if (!fromPage(e) || !s || typeof s !== 'object') return;
      if (s.state === 'playing' || s.state === 'error') this.clearLoadTimer();
      if (s.error === 'consent') this.opts.onConsent();
      this.opts.target()?.send('ytm:status', s);
      if (s.ad !== this.lastAd.ad || !!s.adSkippable !== this.lastAd.skippable) {
        this.lastAd = { ad: s.ad, skippable: !!s.adSkippable };
        this.opts.onAd(this.lastAd.ad, this.lastAd.skippable);
      }
    });
    ipcMain.on('ytp:frame', (e, freq: Uint8Array, wave: Uint8Array) => {
      if (fromPage(e)) this.opts.target()?.send('ytm:frame', freq, wave);
    });
    // The video connection's set-up: page → player (see videoSignal for the way back).
    ipcMain.on('ytp:video-signal', (e, m: YtVideoSignal) => {
      if (fromPage(e) && m && typeof m === 'object') this.opts.target()?.send('ytm:video-signal', m);
    });
    // A real click on a button of YouTube's player (it ignores clicks made by scripts).
    ipcMain.on('ytp:press', (e, x: unknown, y: unknown) => {
      if (!fromPage(e) || typeof x !== 'number' || typeof y !== 'number') return;
      const [w, h] = this.win!.getContentSize();
      if (!(x >= 0 && y >= 0 && x < w && y < h)) return;
      const wc = this.win!.webContents;
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    });
    ipcMain.on('ytp:navigate', (e, videoId: unknown) => {
      if (fromPage(e) && typeof videoId === 'string' && videoId === this.desired.videoId) this.navigate();
    });
  }

  private ensureWindow(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    ytSession();
    const show = process.env.SKINAMP_YTM_SHOW === '1';
    const win = new BrowserWindow({
      show,
      width: 1100,
      height: 760,
      title: 'YouTube Music (player)',
      skipTaskbar: !show,
      webPreferences: {
        partition: YTM_PARTITION,
        preload: join(__dirname, '../preload/ytPlayerPreload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    win.setMenu(null);
    // Popups (share dialogs, help links) have no place in a hidden page.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => {
      if (!/^https:\/\/(music|consent)\.youtube\.com\//.test(url) && !/^https:\/\/accounts\.(google|youtube)\.com\//.test(url)) e.preventDefault();
    });
    win.webContents.on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) this.ready = false;
    });
    win.webContents.on('render-process-gone', () => {
      this.ready = false;
      this.win?.destroy();
      this.win = null;
      this.report({ state: 'error', error: 'The YouTube Music page crashed' });
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
      this.ready = false;
    });
    this.win = win;
    return win;
  }

  private navigate(): void {
    const win = this.ensureWindow();
    this.ready = false;
    void win.loadURL(watchUrl(this.desired.videoId)).catch((err) => this.report({ state: 'error', error: `Could not open YouTube Music: ${err.message ?? err}` }));
  }

  private send(cmd: YtPlayerCommand | { type: 'load'; videoId: string; autoplay: boolean }): void {
    if (this.ready && this.win && !this.win.isDestroyed()) this.win.webContents.send('ytp:cmd', cmd);
  }

  private report(partial: Partial<YtPlayerStatus>): void {
    this.opts.target()?.send('ytm:status', { videoId: this.desired.videoId, state: 'idle', position: 0, duration: 0, ad: false, ...partial });
  }

  private clearLoadTimer(): void {
    if (this.loadTimer) clearTimeout(this.loadTimer);
    this.loadTimer = null;
  }

  load(videoId: string, autoplay: boolean): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.desired.videoId = videoId;
    this.desired.autoplay = autoplay;
    this.opts.onNowPlaying(videoId);
    const onSite = this.win && !this.win.isDestroyed() && this.win.webContents.getURL().startsWith(YTM_ORIGIN);
    if (this.ready && onSite) this.send({ type: 'load', videoId, autoplay });
    else this.navigate();
    // Nothing after a while (unavailable video, network trouble): say so instead of hanging.
    this.clearLoadTimer();
    if (autoplay) {
      this.loadTimer = setTimeout(() => {
        if (this.desired.videoId === videoId) this.report({ state: 'error', error: 'YouTube Music did not start this track' });
      }, 25000);
    }
  }

  command(cmd: YtPlayerCommand): void {
    switch (cmd.type) {
      case 'volume':
        this.desired.volume = cmd.volume;
        this.desired.muted = cmd.muted;
        break;
      case 'eq':
        this.desired.eq = { enabled: cmd.enabled, gains: cmd.gains.slice(0, 10), preamp: cmd.preamp, balance: cmd.balance };
        break;
      case 'play':
        this.desired.autoplay = true;
        // The page went away (crash, closed): bring it back on the same track.
        if (!this.win && this.desired.videoId) return this.load(this.desired.videoId, true);
        break;
      case 'pause':
        this.desired.autoplay = false;
        break;
      case 'stop':
        this.desired.autoplay = false;
        this.clearLoadTimer();
        this.opts.onNowPlaying('');
        // A local file plays now: free the page (it's a whole browser tab) after a while.
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.dispose(), 10 * 60 * 1000);
        break;
    }
    this.send(cmd);
  }

  /** The player's answer or hello, for the page's video connection (a page that isn't there yet offers by itself). */
  videoSignal(m: YtVideoSignal): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send('ytp:video-signal', m);
  }

  dispose(): void {
    this.clearLoadTimer();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.ready = false;
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
