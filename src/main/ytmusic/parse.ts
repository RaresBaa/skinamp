// Turns YouTube Music InnerTube responses into the plain model in shared/ytmusic.ts.
// The responses are deep, undocumented and change shape over time, so the parser walks the
// tree looking for the renderers it knows (shelves, rows, cards, headers) wherever they sit,
// instead of following fixed paths.
import type { YtAccount, YtItem, YtItemKind, YtLyrics, YtMore, YtPage, YtPlaylistTarget, YtRef, YtSection } from '../../shared/ytmusic';

type J = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Text of a {runs:[…]} or {simpleText} object. */
export function text(t: J): string {
  if (!t) return '';
  if (typeof t === 'string') return t;
  if (typeof t.simpleText === 'string') return t.simpleText;
  if (Array.isArray(t.runs)) return t.runs.map((r: J) => r?.text ?? '').join('');
  return '';
}

/** "5:38" / "1:02:03" → seconds; 0 if it isn't a duration. */
export function parseDuration(s: string): number {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return 0;
  return (Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3]);
}

/** The first `thumbnails` array under `o`: the smallest image at least `min` px wide (or the largest). */
export function thumbnail(o: J, min = 120): string | undefined {
  const list = findFirst(o, 'thumbnails');
  if (!Array.isArray(list) || !list.length) return undefined;
  const sorted = [...list].filter((t) => t?.url).sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  const pick = sorted.find((t) => (t.width ?? 0) >= min) ?? sorted[sorted.length - 1];
  return pick ? fixUrl(pick.url) : undefined;
}

const fixUrl = (u: string) => (u.startsWith('//') ? `https:${u}` : u);

/** Depth-first search for the first value under `key`. */
export function findFirst(o: J, key: string): J {
  if (!o || typeof o !== 'object') return undefined;
  if (Array.isArray(o)) {
    for (const x of o) {
      const r = findFirst(x, key);
      if (r !== undefined) return r;
    }
    return undefined;
  }
  if (key in o) return o[key];
  for (const k of Object.keys(o)) {
    const r = findFirst(o[k], key);
    if (r !== undefined) return r;
  }
  return undefined;
}

const pageTypeKind: Record<string, YtItemKind> = {
  MUSIC_PAGE_TYPE_ALBUM: 'album',
  MUSIC_PAGE_TYPE_AUDIOBOOK: 'album',
  MUSIC_PAGE_TYPE_ARTIST: 'artist',
  MUSIC_PAGE_TYPE_USER_CHANNEL: 'artist',
  MUSIC_PAGE_TYPE_LIBRARY_ARTIST: 'artist',
  MUSIC_PAGE_TYPE_PLAYLIST: 'playlist',
};

const pageType = (ep: J): string => ep?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType ?? '';

/** Words YouTube Music puts first in a subtitle to say what the item is. */
const TYPE_WORDS = /^(song|video|album|single|ep|artist|playlist|episode|podcast|profile|station|audiobook)$/i;
const SEPARATOR = /^\s*([•·,&]|and)\s*$/;

/** Artists and album linked from subtitle runs. */
function refsFromRuns(runs: J[]): { artists: YtRef[]; album?: YtRef } {
  const artists: YtRef[] = [];
  let album: YtRef | undefined;
  for (const r of runs ?? []) {
    const ep = r?.navigationEndpoint?.browseEndpoint;
    const kind = pageTypeKind[pageType(ep)];
    if (kind === 'artist') artists.push({ name: r.text, id: ep.browseId });
    else if (kind === 'album') album = { name: r.text, id: ep.browseId };
  }
  return { artists, album };
}

/** Unlinked artist names: the first subtitle segment that isn't a type word, a count or a duration. */
function plainArtists(runs: J[]): YtRef[] {
  const segs = (runs ?? []).map((r: J) => String(r?.text ?? '')).join('').split(' • ');
  for (const s of segs) {
    const t = s.trim();
    if (!t || TYPE_WORDS.test(t) || parseDuration(t) || /\d[\d.,]*\s*[KMB]?\s+(views|plays|subscribers|songs|tracks|monthly)/i.test(t) || /^\d{4}$/.test(t)) continue;
    return [{ name: t }];
  }
  return [];
}

function videoKind(watch: J): YtItemKind {
  const t = watch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType ?? '';
  // ATV = audio track, OMV = official music video of a song: both are songs. UGC = an upload.
  return t === 'MUSIC_VIDEO_TYPE_UGC' || t === 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE' ? 'video' : 'song';
}
/** Whether it plays with a picture: anything but an audio track (ATV) when YouTube says the type. */
function hasPicture(watch: J): boolean | undefined {
  const t = watch?.watchEndpointMusicSupportedConfigs?.watchEndpointMusicConfig?.musicVideoType;
  return typeof t === 'string' && t ? t !== 'MUSIC_VIDEO_TYPE_ATV' : undefined;
}

/** A likeButtonRenderer's status under `o` ("LIKE", "DISLIKE", "INDIFFERENT") → liked or not; undefined if absent. */
export function likeStatus(o: J): boolean | undefined {
  const s = findFirst(o, 'likeButtonRenderer')?.likeStatus;
  return typeof s === 'string' ? s === 'LIKE' : undefined;
}

const subtitleOf = (parts: string[]) =>
  parts
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' • ');

/** musicResponsiveListItemRenderer: a row in search results, albums, playlists, shelves. */
export function parseListItem(r: J): YtItem | null {
  const cols: J[] = (r.flexColumns ?? []).map((c: J) => c?.musicResponsiveListItemFlexColumnRenderer?.text);
  const title = text(cols[0]);
  if (!title) return null;
  const titleRun = cols[0]?.runs?.[0];
  const watch =
    titleRun?.navigationEndpoint?.watchEndpoint ??
    findFirst(r.overlay, 'watchEndpoint') ??
    (r.navigationEndpoint?.watchEndpoint as J);
  const videoId: string | undefined = r.playlistItemData?.videoId ?? watch?.videoId;
  const browse = r.navigationEndpoint?.browseEndpoint ?? titleRun?.navigationEndpoint?.browseEndpoint;
  const subRuns: J[] = cols.slice(1).flatMap((c, i) => (i ? [{ text: ' • ' }, ...(c?.runs ?? [])] : c?.runs ?? []));
  const { artists, album } = refsFromRuns(subRuns);
  const fixed = text(r.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text);
  let duration = parseDuration(fixed);
  if (!duration) for (const run of subRuns) duration ||= parseDuration(String(run?.text ?? ''));

  let kind: YtItemKind = 'other';
  if (videoId) kind = videoKind(watch);
  else if (browse) kind = pageTypeKind[pageType(browse)] ?? 'other';
  // Search rows say "Video" / "Episode" themselves when the endpoint doesn't.
  const firstWord = String(subRuns[0]?.text ?? '').trim();
  if (videoId && /^video$/i.test(firstWord)) kind = 'video';

  const playlistWatch = findFirst(r.overlay, 'watchPlaylistEndpoint');
  return {
    kind,
    title,
    subtitle: subtitleOf([text({ runs: subRuns }), fixed && !subRuns.some((x) => x?.text === fixed) ? fixed : '']),
    thumbnail: thumbnail(r.thumbnail),
    videoId,
    picture: videoId ? hasPicture(watch) : undefined,
    playlistId: playlistWatch?.playlistId ?? watch?.playlistId,
    browseId: videoId ? undefined : browse?.browseId,
    browseParams: videoId ? undefined : browse?.params,
    artists: artists.length || kind === 'artist' ? artists : plainArtists(subRuns),
    album,
    duration,
    liked: videoId ? likeStatus(r.menu) : undefined,
    setVideoId: typeof r.playlistItemData?.playlistSetVideoId === 'string' ? r.playlistItemData.playlistSetVideoId : undefined,
  };
}

/** musicTwoRowItemRenderer: a card in a carousel. */
export function parseTwoRow(r: J): YtItem | null {
  const title = text(r.title);
  if (!title) return null;
  const ep = r.navigationEndpoint ?? r.title?.runs?.[0]?.navigationEndpoint ?? {};
  const watch = ep.watchEndpoint;
  const browse = ep.browseEndpoint;
  const subRuns: J[] = r.subtitle?.runs ?? [];
  const { artists, album } = refsFromRuns(subRuns);
  let kind: YtItemKind = 'other';
  if (watch?.videoId) kind = videoKind(watch);
  else if (browse) kind = pageTypeKind[pageType(browse)] ?? 'other';
  const play = findFirst(r.thumbnailOverlay, 'watchPlaylistEndpoint') ?? findFirst(r.thumbnailOverlay, 'watchEndpoint');
  return {
    kind,
    title,
    subtitle: text(r.subtitle),
    thumbnail: thumbnail(r.thumbnailRenderer ?? r.thumbnail, 160),
    videoId: watch?.videoId,
    picture: watch?.videoId ? hasPicture(watch) : undefined,
    playlistId: play?.playlistId ?? watch?.playlistId,
    browseId: watch?.videoId ? undefined : browse?.browseId,
    browseParams: watch?.videoId ? undefined : browse?.params,
    artists: artists.length || kind === 'artist' || kind === 'playlist' ? artists : plainArtists(subRuns),
    album,
    duration: 0,
  };
}

/** playlistPanelVideoRenderer: a queue / radio entry from the `next` endpoint. */
export function parsePanelVideo(r: J): YtItem | null {
  if (r.primaryRenderer) r = r.primaryRenderer.playlistPanelVideoRenderer ?? r;
  const title = text(r.title);
  if (!title || !r.videoId) return null;
  const runs: J[] = r.longBylineText?.runs ?? r.shortBylineText?.runs ?? [];
  const { artists, album } = refsFromRuns(runs);
  const watch = r.navigationEndpoint?.watchEndpoint;
  return {
    kind: videoKind(watch),
    title,
    subtitle: text({ runs }),
    thumbnail: thumbnail(r.thumbnail),
    videoId: r.videoId,
    picture: hasPicture(watch),
    playlistId: watch?.playlistId,
    artists: artists.length ? artists : plainArtists(runs),
    album,
    duration: parseDuration(text(r.lengthText)),
    liked: likeStatus(r.menu),
  };
}

const ITEM_PARSERS: Record<string, (r: J) => YtItem | null> = {
  musicResponsiveListItemRenderer: parseListItem,
  musicTwoRowItemRenderer: parseTwoRow,
  playlistPanelVideoRenderer: parsePanelVideo,
  playlistPanelVideoWrapperRenderer: parsePanelVideo,
};

/** Every item under `o`, in document order (items are not searched inside other items). */
export function collectItems(o: J, out: YtItem[] = []): YtItem[] {
  if (!o || typeof o !== 'object') return out;
  if (Array.isArray(o)) {
    for (const x of o) collectItems(x, out);
    return out;
  }
  for (const k of Object.keys(o)) {
    const parse = ITEM_PARSERS[k];
    if (parse) {
      const item = parse(o[k]);
      if (item) out.push(item);
    } else if (k !== 'menu' && k !== 'header') {
      collectItems(o[k], out);
    }
  }
  return out;
}

/**
 * A continuation token anywhere under `o`, prefixed with how it's requested: "q:" in the
 * query string (ctoken), "b:" in the body, "n:" in the body of a `next` (queue) request.
 */
export function continuationToken(o: J): string | undefined {
  const q = findFirst(o, 'nextContinuationData')?.continuation;
  if (q) return `q:${q}`;
  const n = findFirst(o, 'nextRadioContinuationData')?.continuation;
  if (n) return `n:${n}`;
  const b = findFirst(o, 'continuationCommand')?.token;
  return b ? `b:${b}` : undefined;
}

function parseShelf(key: string, s: J): YtSection | null {
  switch (key) {
    case 'musicShelfRenderer':
    case 'musicPlaylistShelfRenderer': {
      const more = s.bottomEndpoint?.browseEndpoint ?? s.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
      return {
        title: text(s.title),
        layout: 'list',
        items: collectItems(s.contents),
        more: more?.browseId ? { browseId: more.browseId, params: more.params } : undefined,
        continuation: continuationToken(s.continuations) ?? continuationToken(s.contents?.[s.contents.length - 1]?.continuationItemRenderer),
      };
    }
    case 'musicCarouselShelfRenderer': {
      const h = s.header?.musicCarouselShelfBasicHeaderRenderer ?? s.header?.musicImmersiveCarouselShelfHeaderRenderer ?? {};
      const more = h.moreContentButton?.buttonRenderer?.navigationEndpoint?.browseEndpoint ?? h.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
      const items = collectItems(s.contents);
      return {
        title: text(h.title),
        // Quick picks and the like are carousels of rows.
        layout: s.contents?.some((c: J) => c?.musicTwoRowItemRenderer) ? 'cards' : 'list',
        items,
        more: more?.browseId ? { browseId: more.browseId, params: more.params } : undefined,
      };
    }
    case 'musicCardShelfRenderer': {
      // The top search result: a big card, then a few rows.
      const ep = s.title?.runs?.[0]?.navigationEndpoint ?? s.onTap ?? {};
      const watch = ep.watchEndpoint;
      const browse = ep.browseEndpoint;
      const subRuns: J[] = s.subtitle?.runs ?? [];
      const { artists, album } = refsFromRuns(subRuns);
      let kind: YtItemKind = 'other';
      if (watch?.videoId) kind = videoKind(watch);
      else if (browse) kind = pageTypeKind[pageType(browse)] ?? 'other';
      const top: YtItem = {
        kind,
        title: text(s.title),
        subtitle: text(s.subtitle),
        thumbnail: thumbnail(s.thumbnail),
        videoId: watch?.videoId,
        picture: watch?.videoId ? hasPicture(watch) : undefined,
        playlistId: watch?.playlistId,
        browseId: watch?.videoId ? undefined : browse?.browseId,
        browseParams: watch?.videoId ? undefined : browse?.params,
        artists: artists.length || kind === 'artist' ? artists : plainArtists(subRuns),
        album,
        duration: parseDuration(subRuns.map((r) => r?.text ?? '').pop() ?? ''),
      };
      const rows = collectItems(s.contents);
      // Rows under an artist card are that artist's songs, and don't repeat the name.
      if (kind === 'artist') for (const r of rows) if (!r.artists.length) r.artists = [{ name: top.title, id: top.browseId }];
      return { title: 'Top result', layout: 'list', items: [top, ...rows] };
    }
    case 'itemSectionRenderer':
    case 'gridRenderer':
      return { title: text(s.header?.itemSectionTabbedHeaderRenderer?.title ?? s.header?.gridHeaderRenderer?.title), layout: key === 'gridRenderer' ? 'cards' : 'list', items: collectItems(s) };
  }
  return null;
}

const SHELVES = ['musicShelfRenderer', 'musicPlaylistShelfRenderer', 'musicCarouselShelfRenderer', 'musicCardShelfRenderer', 'itemSectionRenderer', 'gridRenderer'];

/** Shelves under `o`, in document order. Untitled shelves of rows merge into the one before them. */
export function collectSections(o: J, out: YtSection[] = []): YtSection[] {
  if (!o || typeof o !== 'object') return out;
  if (Array.isArray(o)) {
    for (const x of o) collectSections(x, out);
    return out;
  }
  for (const k of Object.keys(o)) {
    if (SHELVES.includes(k)) {
      // An itemSection can wrap other shelves (search pages do): look inside it first.
      if (k === 'itemSectionRenderer' && o[k]?.contents?.some((c: J) => SHELVES.some((s) => c?.[s]))) {
        collectSections(o[k].contents, out);
        continue;
      }
      const s = parseShelf(k, o[k]);
      if (!s || (!s.items.length && !s.continuation)) continue;
      const prev = out[out.length - 1];
      if (!s.title && prev && prev.layout === s.layout && prev.title !== 'Top result' && !prev.continuation) {
        prev.items.push(...s.items);
        prev.continuation = s.continuation;
      } else {
        out.push(s);
      }
    } else if (k !== 'header' && k !== 'menu') {
      collectSections(o[k], out);
    }
  }
  return out;
}

const HEADERS = [
  'musicResponsiveHeaderRenderer',
  'musicImmersiveHeaderRenderer',
  'musicVisualHeaderRenderer',
  'musicDetailHeaderRenderer',
  'musicHeaderRenderer',
];

/** A browse or search response → page. */
export function parsePage(j: J): YtPage {
  // Artist pages keep their header in `header`; album and playlist pages inside `contents`.
  let h: J = {};
  for (const where of [j.header, j.contents]) {
    for (const key of HEADERS) {
      const found = findFirst(where, key);
      if (found) {
        h = found;
        break;
      }
    }
    if (h !== undefined && Object.keys(h).length) break;
  }
  const sections = collectSections(j.contents ?? j.continuationContents ?? j);
  const playEp = findFirst(h.playButton ?? h.buttons, 'watchEndpoint') ?? findFirst(h.playButton ?? h.buttons, 'watchPlaylistEndpoint');
  const radioEp = findFirst(h.startRadioButton, 'watchEndpoint') ?? findFirst(h.startRadioButton, 'watchPlaylistEndpoint');
  const strap = text(h.straplineTextOne);
  const page: YtPage = {
    title: text(h.title),
    subtitle: subtitleOf([strap, text(h.subtitle), text(h.secondSubtitle)]),
    thumbnail: h.thumbnail ? thumbnail(h.thumbnail, 400) : undefined,
    description: text(findFirst(h.description ?? j.contents, 'musicDescriptionShelfRenderer')?.description) || text(h.description) || undefined,
    sections,
  };
  // Only the owner's playlist pages have the editable header.
  if (findFirst(j, 'musicEditablePlaylistDetailHeaderRenderer')) page.editable = true;
  if (playEp) page.play = { videoId: playEp.videoId, playlistId: playEp.playlistId, params: playEp.params };
  if (radioEp) page.radio = { videoId: radioEp.videoId, playlistId: radioEp.playlistId, params: radioEp.params };
  // Album rows carry no artwork or artists of their own: give them the album's.
  const albumArtists = refsFromRuns(h.straplineTextOne?.runs ?? []).artists;
  const isAlbum = /^(album|single|ep|audiobook)$/i.test(String(h.subtitle?.runs?.[0]?.text ?? '').trim());
  for (const s of sections) {
    for (const it of s.items) {
      if (!it.videoId) continue;
      if (!it.thumbnail && page.thumbnail) it.thumbnail = thumbnail(h.thumbnail, 120);
      if (!it.artists.length && albumArtists.length) it.artists = albumArtists;
      if (isAlbum && !it.album) it.album = { name: page.title };
    }
  }
  if (!page.play && sections[0]?.items[0]?.videoId) {
    const first = sections[0].items.find((i) => i.playlistId);
    if (first) page.play = { playlistId: first.playlistId };
  }
  return page;
}

/** A continuation response (search, browse or queue) → the rows it adds. */
export function parseMore(j: J): YtMore {
  const body = j.continuationContents ?? j.onResponseReceivedActions ?? j;
  const items = collectItems(body);
  return { items, continuation: continuationToken(body) };
}

/** The `next` endpoint (a song's radio, or a playlist as a queue) → its entries. */
export function parseQueue(j: J): YtMore {
  const panel = findFirst(j, 'playlistPanelRenderer') ?? findFirst(j, 'playlistPanelContinuation') ?? j;
  return { items: collectItems(panel.contents ?? panel), continuation: continuationToken(panel.continuations ?? panel) };
}

/** account/account_menu → who is signed in. */
export function parseAccount(j: J): YtAccount {
  const h = findFirst(j, 'activeAccountHeaderRenderer');
  if (!h) return { signedIn: false };
  return { signedIn: true, name: text(h.accountName) || undefined, photo: thumbnail(h.accountPhoto, 48) };
}

/** The lyrics tab's page ("MPLY…") of a song, from the `next` endpoint; undefined when it has none. */
export function lyricsBrowseId(j: J): string | undefined {
  const tabs = findFirst(j, 'tabs');
  if (!Array.isArray(tabs)) return undefined;
  for (const t of tabs) {
    const id = t?.tabRenderer?.endpoint?.browseEndpoint?.browseId;
    if (typeof id === 'string' && id.startsWith('MPLY')) return id;
  }
  return undefined;
}

/** Timed lyrics (the Android client's lyrics page). Lines without times make them unsynced. */
export function parseTimedLyrics(j: J, videoId: string): YtLyrics | null {
  const data = findFirst(j, 'timedLyricsModel')?.lyricsData;
  const raw: J[] = Array.isArray(data?.timedLyricsData) ? data.timedLyricsData : [];
  if (!raw.length) return null;
  const synced = raw.every((l) => l?.cueRange?.startTimeMilliseconds !== undefined);
  const lines = raw
    .map((l) => ({ start: synced ? Number(l.cueRange.startTimeMilliseconds) / 1000 : undefined, text: String(l?.lyricLine ?? '') }))
    .filter((l) => !synced || Number.isFinite(l.start));
  const source = text(data.sourceMessage) || undefined;
  return lines.length ? { videoId, synced, lines, source } : null;
}

/** Plain lyrics (the web client's lyrics page). */
export function parsePlainLyrics(j: J, videoId: string): YtLyrics | null {
  const shelf = findFirst(j, 'musicDescriptionShelfRenderer');
  const body = text(shelf?.description);
  if (!body.trim()) return null;
  return { videoId, synced: false, lines: body.split(/\r?\n/).map((t) => ({ text: t })), source: text(shelf.footer) || undefined };
}

/** playlist/get_add_to_playlist → the account's playlists songs can be added to. */
export function parseAddToPlaylist(j: J): YtPlaylistTarget[] {
  const out: YtPlaylistTarget[] = [];
  (function walk(o: J) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) return o.forEach(walk);
    const r = o.playlistAddToOptionRenderer;
    if (r) {
      if (typeof r.playlistId === 'string') out.push({ playlistId: r.playlistId, title: text(r.title), contains: r.containsSelectedVideos === 'ALL' });
      return;
    }
    for (const k of Object.keys(o)) walk(o[k]);
  })(j);
  return out;
}
