// Hosts the hidden music.youtube.com pages that play YouTube Music tracks (see
// preload/ytPlayerPreload.ts) and relays between them and the player in the main window.
//
// Gapless: while a track plays in the active page, a second, muted page (the standby) loads
// the next track the player will play and holds it paused at the start. When the player moves
// on to that track, the pages swap roles: the standby page starts at once instead of a page
// load (about a second). Ads are never played in the background: one that turns up in the
// standby page waits, paused, and plays as usual once that page becomes the active one.
import { BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import type { YtPlayerCommand, YtPlayerStatus, YtVideoSignal } from '../../shared/ytmusic';
import { YTM_ORIGIN } from './innertube';
import { consentAnswered, YTM_PARTITION, ytSession } from './session';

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
  /** Every status the active page reports (it plays: about 5 a second). */
  onStatus?(s: YtPlayerStatus): void;
  /** Whether the next track may be preloaded in a second page (a setting). */
  gapless?(): boolean;
}

/** What a page's preload gets when it starts (ytp:init). */
export interface YtPageInit {
  videoId: string;
  autoplay: boolean;
  /** The standby page: muted, holds `videoId` paused at its start. */
  standby: boolean;
  volume: number;
  muted: boolean;
  eq: { enabled: boolean; gains: number[]; preamp: number; balance: number };
}

type PageCommand = YtPlayerCommand | { type: 'load'; videoId: string; autoplay: boolean } | { type: 'cue'; videoId: string } | { type: 'activate'; videoId: string; autoplay: boolean };

/** One hidden page. */
interface Slot {
  win: BrowserWindow | null;
  /** Its preload has started (and asked for its init). */
  ready: boolean;
  /** The standby slot: the track it holds ('' = none) and whether it's loaded and paused at its start. */
  videoId: string;
  cued: boolean;
}

const newSlot = (): Slot => ({ win: null, ready: false, videoId: '', cued: false });

export class YtPlayerHost {
  private active: Slot = newSlot();
  private standby: Slot = newSlot();
  /** What a (re)loaded active page should do: handed to its preload when it starts. */
  private desired = {
    videoId: '',
    autoplay: false,
    volume: 0.8,
    muted: false,
    eq: { enabled: true, gains: Array<number>(10).fill(0), preamp: 0, balance: 0 },
  };
  private lastAd = { ad: false, skippable: false };
  private loadTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: YtPlayerHostOptions) {
    const slotOf = (e: Electron.IpcMainEvent): Slot | null => {
      for (const s of [this.active, this.standby]) if (s.win && !s.win.isDestroyed() && e.sender === s.win.webContents) return s;
      return null;
    };
    const fromActive = (e: Electron.IpcMainEvent) => slotOf(e) === this.active;
    ipcMain.on('ytp:init', (e) => {
      const slot = slotOf(e);
      if (!slot) return void (e.returnValue = null);
      slot.ready = true;
      const standby = slot === this.standby;
      const init: YtPageInit = {
        ...this.desired,
        videoId: standby ? slot.videoId : this.desired.videoId,
        autoplay: standby ? false : this.desired.autoplay,
        standby,
      };
      e.returnValue = init;
    });
    ipcMain.on('ytp:status', (e, s: YtPlayerStatus) => {
      if (!fromActive(e) || !s || typeof s !== 'object') return;
      if (s.state === 'playing' || s.state === 'error') this.clearLoadTimer();
      if (s.error === 'consent') this.opts.onConsent();
      this.opts.target()?.send('ytm:status', s);
      this.opts.onStatus?.(s);
      if (s.ad !== this.lastAd.ad || !!s.adSkippable !== this.lastAd.skippable) {
        this.lastAd = { ad: s.ad, skippable: !!s.adSkippable };
        this.opts.onAd(this.lastAd.ad, this.lastAd.skippable);
      }
    });
    // The standby page has its track loaded and paused at the start.
    ipcMain.on('ytp:cued', (e, videoId: unknown) => {
      if (slotOf(e) === this.standby && videoId === this.standby.videoId) this.standby.cued = true;
    });
    ipcMain.on('ytp:frame', (e, freq: Uint8Array, wave: Uint8Array) => {
      if (fromActive(e)) this.opts.target()?.send('ytm:frame', freq, wave);
    });
    // The video connection's set-up: page → player (see videoSignal for the way back).
    ipcMain.on('ytp:video-signal', (e, m: YtVideoSignal) => {
      if (fromActive(e) && m && typeof m === 'object') this.opts.target()?.send('ytm:video-signal', m);
    });
    // A real click on a button of YouTube's player (it ignores clicks made by scripts).
    ipcMain.on('ytp:press', (e, x: unknown, y: unknown) => {
      const win = fromActive(e) ? this.active.win : null;
      if (!win || typeof x !== 'number' || typeof y !== 'number') return;
      const [w, h] = win.getContentSize();
      if (!(x >= 0 && y >= 0 && x < w && y < h)) return;
      const wc = win.webContents;
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    });
    ipcMain.on('ytp:navigate', (e, videoId: unknown) => {
      const slot = slotOf(e);
      if (slot === this.active && videoId === this.desired.videoId) this.navigate(this.active, this.desired.videoId);
      else if (slot === this.standby && videoId === this.standby.videoId) this.navigate(this.standby, this.standby.videoId);
    });
  }

  private ensureWindow(slot: Slot): BrowserWindow {
    if (slot.win && !slot.win.isDestroyed()) return slot.win;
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
    win.webContents.setAudioMuted(slot === this.standby);
    // Popups (share dialogs, help links) have no place in a hidden page.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e, url) => {
      if (!/^https:\/\/(music|consent)\.youtube\.com\//.test(url) && !/^https:\/\/accounts\.(google|youtube)\.com\//.test(url)) e.preventDefault();
    });
    win.webContents.on('did-start-navigation', (_e, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        slot.ready = false;
        slot.cued = false;
      }
    });
    win.webContents.on('render-process-gone', () => {
      const wasActive = this.active.win === win;
      win.destroy();
      for (const s of [this.active, this.standby]) {
        if (s.win !== win) continue;
        s.win = null;
        s.ready = s.cued = false;
        s.videoId = '';
      }
      if (wasActive) this.report({ state: 'error', error: 'The YouTube Music page crashed' });
    });
    win.on('closed', () => {
      for (const s of [this.active, this.standby]) {
        if (s.win !== win) continue;
        s.win = null;
        s.ready = s.cued = false;
      }
    });
    slot.win = win;
    return win;
  }

  private navigate(slot: Slot, videoId: string): void {
    const win = this.ensureWindow(slot);
    slot.ready = slot.cued = false;
    void consentAnswered()
      .then(() => (win.isDestroyed() ? undefined : win.loadURL(watchUrl(videoId))))
      .catch((err) => {
        if (slot === this.active) this.report({ state: 'error', error: `Could not open YouTube Music: ${err.message ?? err}` });
        else slot.videoId = '';
      });
  }

  private onSite(slot: Slot): boolean {
    return !!slot.win && !slot.win.isDestroyed() && slot.ready && slot.win.webContents.getURL().startsWith(YTM_ORIGIN);
  }

  private send(slot: Slot, cmd: PageCommand): void {
    if (slot.ready && slot.win && !slot.win.isDestroyed()) slot.win.webContents.send('ytp:cmd', cmd);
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
    if (autoplay && this.standby.videoId === videoId && this.onSite(this.standby)) {
      this.swap(videoId);
    } else if (this.onSite(this.active)) {
      this.send(this.active, { type: 'load', videoId, autoplay });
    } else {
      this.navigate(this.active, videoId);
    }
    // Nothing after a while (unavailable video, network trouble): say so instead of hanging.
    this.clearLoadTimer();
    if (autoplay) {
      this.loadTimer = setTimeout(() => {
        if (this.desired.videoId === videoId) this.report({ state: 'error', error: 'YouTube Music did not start this track' });
      }, 25000);
    }
  }

  /** The standby page holds the track the player moves on to: it becomes the active one. */
  private swap(videoId: string): void {
    const prev = this.active;
    this.active = this.standby;
    this.standby = prev;
    this.standby.videoId = '';
    this.standby.cued = false;
    this.active.videoId = '';
    this.active.win?.webContents.setAudioMuted(false);
    this.standby.win?.webContents.setAudioMuted(true);
    this.send(this.standby, { type: 'stop' });
    this.send(this.active, { type: 'activate', videoId, autoplay: true });
    // The picture comes from the other page now: it offers a new connection.
    this.active.win?.webContents.send('ytp:video-signal', { type: 'hello' } satisfies YtVideoSignal);
  }

  /** Loads the track the player will play next into the standby page (when gapless is on). */
  preload(videoId: string): void {
    if (this.opts.gapless && !this.opts.gapless()) return this.disposeStandby();
    if (!videoId || videoId === this.desired.videoId || videoId === this.standby.videoId) return;
    // Only alongside a page that plays: a stopped player doesn't need two.
    if (!this.active.win) return;
    this.standby.videoId = videoId;
    this.standby.cued = false;
    if (this.onSite(this.standby)) this.send(this.standby, { type: 'cue', videoId });
    else this.navigate(this.standby, videoId);
  }

  command(cmd: YtPlayerCommand): void {
    switch (cmd.type) {
      case 'volume':
        this.desired.volume = cmd.volume;
        this.desired.muted = cmd.muted;
        // The standby page is muted as a tab, but has to sound right the moment it plays.
        this.send(this.standby, cmd);
        break;
      case 'eq':
        this.desired.eq = { enabled: cmd.enabled, gains: cmd.gains.slice(0, 10), preamp: cmd.preamp, balance: cmd.balance };
        this.send(this.standby, cmd);
        break;
      case 'play':
        this.desired.autoplay = true;
        // The page went away (crash, closed): bring it back on the same track.
        if (!this.active.win && this.desired.videoId) return this.load(this.desired.videoId, true);
        break;
      case 'pause':
        this.desired.autoplay = false;
        break;
      case 'stop':
        this.desired.autoplay = false;
        this.clearLoadTimer();
        this.opts.onNowPlaying('');
        // A local file plays now: free the pages (each is a whole browser tab) after a while.
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => this.dispose(), 10 * 60 * 1000);
        break;
    }
    this.send(this.active, cmd);
  }

  /** The player's answer or hello, for the active page's video connection (a page that isn't there yet offers by itself). */
  videoSignal(m: YtVideoSignal): void {
    const win = this.active.win;
    if (win && !win.isDestroyed()) win.webContents.send('ytp:video-signal', m);
  }

  private disposeStandby(): void {
    const s = this.standby;
    if (s.win && !s.win.isDestroyed()) s.win.destroy();
    Object.assign(s, newSlot());
  }

  dispose(): void {
    this.clearLoadTimer();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const s of [this.active, this.standby]) {
      if (s.win && !s.win.isDestroyed()) s.win.destroy();
      Object.assign(s, newSlot());
    }
  }
}
