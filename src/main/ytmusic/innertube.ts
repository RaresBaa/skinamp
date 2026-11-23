// A small client for YouTube Music's internal web API ("InnerTube"), the API its own web app
// uses, called the way ytmusicapi does. Signed in, requests carry the session's cookies plus
// the SAPISIDHASH authorization the web app sends. No password ever passes through here.
import { createHash } from 'node:crypto';
import type { YtAccount, YtItem, YtMore, YtPage, YtSearchFilter } from '../../shared/ytmusic';
import { likeStatus, parseAccount, parseMore, parsePage, parseQueue } from './parse';

export const YTM_ORIGIN = 'https://music.youtube.com';

/** How requests go out: Electron's session in the app, plain fetch in tests. */
export interface InnerTubeTransport {
  fetch(url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }): Promise<{ status: number; json(): Promise<unknown> }>;
  /** A cookie of music.youtube.com, or undefined. */
  cookie(name: string): Promise<string | undefined>;
}

const SEARCH_PARAMS: Record<Exclude<YtSearchFilter, 'all'>, string> = {
  songs: 'EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D',
  videos: 'EgWKAQIQAWoKEAkQChAFEAMQBA%3D%3D',
  albums: 'EgWKAQIYAWoKEAkQChAFEAMQBA%3D%3D',
  artists: 'EgWKAQIgAWoKEAkQChAFEAMQBA%3D%3D',
  playlists: 'EgeKAQQoAEABagoQAxAEEAoQCRAF',
};

/** Library pages of a signed-in account. */
export const LIBRARY_PAGES = {
  liked: 'VLLM',
  playlists: 'FEmusic_liked_playlists',
  albums: 'FEmusic_liked_albums',
  artists: 'FEmusic_library_corpus_track_artists',
  songs: 'FEmusic_liked_videos',
  history: 'FEmusic_history',
} as const;
export type LibraryPage = keyof typeof LIBRARY_PAGES;

/** The web client's version string: "1.YYYYMMDD.01.00" (any recent date is accepted). */
export function clientVersion(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `1.${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}.01.00`;
}

/** The Authorization header the web app sends when signed in. */
export function sapisidHash(sapisid: string, now = Date.now(), origin = YTM_ORIGIN): string {
  const ts = Math.floor(now / 1000);
  return `SAPISIDHASH ${ts}_${createHash('sha1').update(`${ts} ${sapisid} ${origin}`).digest('hex')}`;
}

/** Mixes ("radio" playlists) only exist as queues; ordinary playlists and albums are browse pages. */
const isMix = (playlistId: string) => /^RD/.test(playlistId) && !/^RDCLAK/.test(playlistId);

export class InnerTube {
  private visitorData = '';
  constructor(
    private readonly t: InnerTubeTransport,
    private readonly lang = 'en',
  ) {}

  async call(endpoint: string, body: Record<string, unknown>, query = ''): Promise<any> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Origin: YTM_ORIGIN,
      'X-Origin': YTM_ORIGIN,
      'X-Youtube-Client-Name': '67',
      'X-Youtube-Client-Version': clientVersion(),
    };
    if (this.visitorData) headers['X-Goog-Visitor-Id'] = this.visitorData;
    const sapisid = (await this.t.cookie('SAPISID')) ?? (await this.t.cookie('__Secure-3PAPISID'));
    if (sapisid) {
      headers.Authorization = sapisidHash(sapisid);
      headers['X-Goog-AuthUser'] = '0';
    }
    const res = await this.t.fetch(`${YTM_ORIGIN}/youtubei/v1/${endpoint}?prettyPrint=false${query}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ context: { client: { clientName: 'WEB_REMIX', clientVersion: clientVersion(), hl: this.lang }, user: {} }, ...body }),
    });
    const j = (await res.json().catch(() => null)) as any;
    if (res.status !== 200 || !j) throw new Error(j?.error?.message ?? `YouTube Music answered ${res.status}`);
    if (j.responseContext?.visitorData) this.visitorData = j.responseContext.visitorData;
    return j;
  }

  /** Continuation tokens on pages are prefixed with the endpoint that serves them. */
  private tag(endpoint: string, page: YtPage | YtMore): void {
    if ('sections' in page) {
      for (const s of page.sections) if (s.continuation) s.continuation = `${endpoint}:${s.continuation}`;
    } else if (page.continuation) {
      page.continuation = `${endpoint}:${page.continuation}`;
    }
  }

  async search(query: string, filter: YtSearchFilter = 'all'): Promise<YtPage> {
    const body: Record<string, unknown> = { query };
    if (filter !== 'all') body.params = SEARCH_PARAMS[filter];
    const page = parsePage(await this.call('search', body));
    this.tag('search', page);
    return page;
  }

  async suggestions(input: string): Promise<string[]> {
    const j = await this.call('music/get_search_suggestions', { input });
    const out: string[] = [];
    (function walk(o: any) {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) return o.forEach(walk);
      if (o.searchSuggestionRenderer) {
        const q = o.searchSuggestionRenderer.navigationEndpoint?.searchEndpoint?.query;
        if (q) out.push(q);
        return;
      }
      for (const k of Object.keys(o)) walk(o[k]);
    })(j);
    return out.slice(0, 8);
  }

  async browse(browseId: string, params?: string): Promise<YtPage> {
    const page = parsePage(await this.call('browse', params ? { browseId, params } : { browseId }));
    this.tag('browse', page);
    return page;
  }

  home(): Promise<YtPage> {
    return this.browse('FEmusic_home');
  }

  library(which: LibraryPage): Promise<YtPage> {
    return this.browse(LIBRARY_PAGES[which]);
  }

  /** The next rows of a section or queue, from a tagged continuation token. */
  async more(token: string): Promise<YtMore> {
    const m = /^(\w+):([qbn]):(.+)$/s.exec(token);
    if (!m) throw new Error('bad continuation');
    const [, endpoint, style, raw] = m;
    let j: any;
    if (style === 'q') j = await this.call(endpoint, {}, `&ctoken=${encodeURIComponent(raw)}&continuation=${encodeURIComponent(raw)}&type=next`);
    else if (style === 'n') j = await this.call('next', { continuation: raw, enablePersistentPlaylistPanel: true, isAudioOnly: true });
    else j = await this.call(endpoint, { continuation: raw });
    const more = style === 'n' ? parseQueue(j) : parseMore(j);
    this.tag(style === 'n' ? 'next' : endpoint, more);
    return more;
  }

  /** A queue from the `next` endpoint: a song's radio, a mix, or a playlist. */
  async queue(opts: { videoId?: string; playlistId?: string; params?: string }): Promise<YtMore> {
    const body: Record<string, unknown> = { enablePersistentPlaylistPanel: true, isAudioOnly: true, tunerSettingValue: 'AUTOMIX_SETTING_NORMAL' };
    if (opts.videoId) body.videoId = opts.videoId;
    if (opts.playlistId) body.playlistId = opts.playlistId;
    if (opts.params) body.params = opts.params;
    const q = parseQueue(await this.call('next', body));
    this.tag('next', q);
    return q;
  }

  /** A song's radio ("Start radio"): the song itself, then similar ones. */
  radio(videoId: string): Promise<YtMore> {
    return this.queue({ videoId, playlistId: `RDAMVM${videoId}`, params: 'wAEB' });
  }

  /** Every playable track of a playlist or album (up to `limit`). */
  async playlistTracks(playlistId: string, limit = 500): Promise<YtItem[]> {
    if (isMix(playlistId)) {
      const q = await this.queue({ playlistId });
      return q.items.slice(0, limit);
    }
    const page = await this.browse(playlistId.startsWith('VL') ? playlistId : `VL${playlistId}`);
    const list = page.sections.find((s) => s.layout === 'list' && s.items.some((i) => i.videoId));
    if (!list) return [];
    const items = list.items.filter((i) => i.videoId);
    let token = list.continuation;
    while (token && items.length < limit) {
      const more = await this.more(token);
      items.push(...more.items.filter((i) => i.videoId));
      if (!more.items.length) break;
      token = more.continuation;
    }
    return items.slice(0, limit);
  }

  /** Whether the signed-in account likes a song (null when YouTube doesn't say, e.g. signed out). */
  async likeStatus(videoId: string): Promise<boolean | null> {
    const j = await this.call('next', { videoId, isAudioOnly: true });
    // The playing song's own like button; the queue's rows have theirs too.
    return likeStatus(j.playerOverlays) ?? null;
  }

  /** Likes a song, or takes it out of the liked songs (signed in only). */
  async setLike(videoId: string, liked: boolean): Promise<void> {
    await this.call(liked ? 'like/like' : 'like/removelike', { target: { videoId } });
  }

  async account(): Promise<YtAccount> {
    if (!(await this.t.cookie('SAPISID')) && !(await this.t.cookie('__Secure-3PAPISID'))) return { signedIn: false };
    try {
      return parseAccount(await this.call('account/account_menu', {}));
    } catch {
      return { signedIn: false };
    }
  }
}
