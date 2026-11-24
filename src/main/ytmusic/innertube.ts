// A small client for YouTube Music's internal web API ("InnerTube"), the API its own web app
// uses, called the way ytmusicapi does. Signed in, requests carry the session's cookies plus
// the SAPISIDHASH authorization the web app sends. No password ever passes through here.
import { createHash } from 'node:crypto';
import type { YtAccount, YtItem, YtLyrics, YtMore, YtPage, YtPlaylistEdit, YtPlaylistTarget, YtSearchFilter } from '../../shared/ytmusic';
import { likeStatus, lyricsBrowseId, parseAccount, parseAddToPlaylist, parseMore, parsePage, parsePlainLyrics, parseQueue, parseTimedLyrics } from './parse';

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

/** YouTube Music's Android app, as ytmusicapi poses as it for timed lyrics. */
const ANDROID_CLIENT = { clientName: 'ANDROID_MUSIC', clientVersion: '7.21.50', androidSdkVersion: 30 };
const ANDROID_UA = 'com.google.android.apps.youtube.music/7.21.50 (Linux; U; Android 11) gzip';

/** A playlist id as the edit endpoints want it (browse ids carry a "VL" prefix). */
export const bareListId = (id: string) => (id.startsWith('VL') ? id.slice(2) : id);

/** Mixes ("radio" playlists) only exist as queues; ordinary playlists and albums are browse pages. */
const isMix = (playlistId: string) => /^RD/.test(playlistId) && !/^RDCLAK/.test(playlistId);

export class InnerTube {
  private visitorData = '';
  constructor(
    private readonly t: InnerTubeTransport,
    private readonly lang = 'en',
  ) {}

  /** `mobile`: as YouTube Music's Android app, which has the timed lyrics (sent without the account). */
  async call(endpoint: string, body: Record<string, unknown>, query = '', mobile = false): Promise<any> {
    const client = mobile ? ANDROID_CLIENT : { clientName: 'WEB_REMIX', clientVersion: clientVersion() };
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Origin: YTM_ORIGIN,
      'X-Origin': YTM_ORIGIN,
      'X-Youtube-Client-Name': mobile ? '21' : '67',
      'X-Youtube-Client-Version': client.clientVersion,
    };
    if (mobile) headers['User-Agent'] = ANDROID_UA;
    if (this.visitorData) headers['X-Goog-Visitor-Id'] = this.visitorData;
    const sapisid = mobile ? undefined : (await this.t.cookie('SAPISID')) ?? (await this.t.cookie('__Secure-3PAPISID'));
    if (sapisid) {
      headers.Authorization = sapisidHash(sapisid);
      headers['X-Goog-AuthUser'] = '0';
    }
    const res = await this.t.fetch(`${YTM_ORIGIN}/youtubei/v1/${endpoint}?prettyPrint=false${query}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ context: { client: { ...client, hl: this.lang }, user: {} }, ...body }),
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

  /** A song's lyrics, timed when YouTube Music has them so; null when it has none. */
  async lyrics(videoId: string): Promise<YtLyrics | null> {
    const id = lyricsBrowseId(await this.call('next', { videoId, isAudioOnly: true }));
    if (!id) return null;
    const plain = () => this.call('browse', { browseId: id }).then((j) => parsePlainLyrics(j, videoId));
    try {
      const timed = parseTimedLyrics(await this.call('browse', { browseId: id }, '', true), videoId);
      if (timed) {
        // The Android answer may not name the source: the web page does.
        if (!timed.source) timed.source = (await plain().catch(() => null))?.source;
        return timed;
      }
    } catch {
      // fall back to the plain lyrics
    }
    return plain();
  }

  /** The account's own playlists, and whether each already has these songs. */
  async playlistTargets(videoIds: string[]): Promise<YtPlaylistTarget[]> {
    return parseAddToPlaylist(await this.call('playlist/get_add_to_playlist', { videoIds }));
  }

  /** A new private playlist (with songs, or a copy of another playlist's); resolves to its id. */
  async createPlaylist(title: string, opts: { videoIds?: string[]; sourceId?: string; description?: string } = {}): Promise<string> {
    const body: Record<string, unknown> = { title, description: opts.description ?? '', privacyStatus: 'PRIVATE' };
    if (opts.videoIds?.length) body.videoIds = opts.videoIds;
    if (opts.sourceId) body.sourcePlaylistId = bareListId(opts.sourceId);
    const j = await this.call('playlist/create', body);
    if (typeof j.playlistId !== 'string') throw new Error('YouTube Music did not create the playlist');
    return j.playlistId;
  }

  async deletePlaylist(playlistId: string): Promise<void> {
    await this.call('playlist/delete', { playlistId: bareListId(playlistId) });
  }

  /** Changes one of the account's playlists (YouTube Music refuses others). */
  async editPlaylist(playlistId: string, edit: YtPlaylistEdit): Promise<void> {
    let actions: Record<string, unknown>[];
    switch (edit.type) {
      case 'add':
        actions = edit.videoIds.map((addedVideoId) => ({ action: 'ACTION_ADD_VIDEO', addedVideoId, dedupeOption: 'DEDUPE_OPTION_SKIP' }));
        break;
      case 'addPlaylist':
        actions = [{ action: 'ACTION_ADD_PLAYLIST', addedFullListId: bareListId(edit.sourceId) }];
        break;
      case 'remove':
        actions = edit.items.map((i) => ({ action: 'ACTION_REMOVE_VIDEO', setVideoId: i.setVideoId, removedVideoId: i.videoId }));
        break;
      case 'move':
        actions = [{ action: 'ACTION_MOVE_VIDEO_BEFORE', setVideoId: edit.setVideoId, ...(edit.before ? { movedSetVideoIdSuccessor: edit.before } : {}) }];
        break;
      case 'rename':
        actions = [{ action: 'ACTION_SET_PLAYLIST_NAME', playlistName: edit.title }];
        break;
    }
    if (!actions.length) return;
    const j = await this.call('browse/edit_playlist', { playlistId: bareListId(playlistId), actions });
    if (j.status && j.status !== 'STATUS_SUCCEEDED') throw new Error('YouTube Music did not change the playlist');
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
