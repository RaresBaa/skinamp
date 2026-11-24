// Navidrome in the in-skin library panel (src/skin-sdk/libraryPanel.ts). The panel speaks YouTube
// Music's shapes (YtPage, YtItem), so Navidrome's pages are converted: ids carry a prefix that
// says what they are (nd: song, ndal: album, ndar: artist, ndpl: playlist), and the panel's
// "enqueue" requests are turned back into Navidrome ones.
import type { NdEnqueueRequest, NdItem, NdLyrics, NdPage, NdQueueMode } from '../../shared/navidrome';
import { isNdId } from '../../shared/navidrome';
import type { YtEnqueueRequest } from '../../shared/api';
import type { YtItem, YtLyrics, YtPage, YtSection } from '../../shared/ytmusic';

const PREFIX: Partial<Record<NdItem['kind'], string>> = { song: 'nd:', album: 'ndal:', artist: 'ndar:', playlist: 'ndpl:' };

/** Songs seen in pages sent to the panel: enqueueing them keeps their file type (transcoding). */
const known = new Map<string, NdItem>();
function remember(it: NdItem): void {
  if (it.kind !== 'song') return;
  known.delete(it.id);
  known.set(it.id, it);
  if (known.size > 5000) known.delete(known.keys().next().value!);
}

/** "nd:abc" → ['song', 'abc']. */
export function parsePanelId(id: unknown): [NdItem['kind'], string] | null {
  if (typeof id !== 'string') return null;
  for (const [kind, p] of Object.entries(PREFIX)) {
    if (id.startsWith(p!) && isNdId(id.slice(p!.length))) return [kind as NdItem['kind'], id.slice(p!.length)];
  }
  return null;
}

export function toPanelItem(it: NdItem): YtItem | null {
  const p = PREFIX[it.kind];
  if (!p || !isNdId(it.id)) return null;
  remember(it);
  const id = p + it.id;
  const artists = it.artist ? [{ name: it.artist, id: it.artistId && isNdId(it.artistId) ? `ndar:${it.artistId}` : undefined }] : [];
  const base: YtItem = { kind: it.kind as 'song' | 'album' | 'artist' | 'playlist', title: it.title, subtitle: it.subtitle, artists, duration: it.duration ?? 0 };
  if (it.kind === 'song') {
    base.videoId = id;
    if (it.album) base.album = { name: it.album, id: it.albumId && isNdId(it.albumId) ? `ndal:${it.albumId}` : undefined };
  } else {
    base.browseId = id;
    // Albums and playlists play as a whole from their row (artists: all their songs).
    base.playlistId = id;
  }
  return base;
}

function toSection(title: string, items: NdItem[], layout: 'rows' | 'cards'): YtSection {
  return { title, layout: layout === 'cards' ? 'cards' : 'list', items: items.map(toPanelItem).filter((x): x is YtItem => !!x) };
}

export function toPanelPage(p: NdPage, id?: string): YtPage {
  const h = p.head;
  const page: YtPage = {
    title: h?.title ?? '',
    subtitle: h?.subtitle ?? '',
    description: h?.comment,
    sections: p.sections.map((s) => toSection(s.title, s.items, s.layout)).filter((s) => s.items.length),
  };
  if (id && h) page.play = { playlistId: id };
  return page;
}

export function toPanelLyrics(l: NdLyrics | null, songId: string): YtLyrics | null {
  if (!l) return null;
  return { videoId: `nd:${songId}`, synced: l.synced, lines: l.lines.map((x) => ({ start: x.start, text: x.text })) };
}

/** A song for the player: the item a page showed, else the little the panel knows. */
function songOf(id: string, it?: Partial<YtItem>): NdItem {
  return known.get(id) ?? { kind: 'song', id, title: String(it?.title ?? id).slice(0, 300), subtitle: '', artist: it?.artists?.[0]?.name, duration: Number(it?.duration) || 0 };
}

const MODES: readonly NdQueueMode[] = ['play', 'next', 'queue'];

/** The panel's enqueue request as a Navidrome one; null when there's nothing of Navidrome's in it. */
export function toNdRequest(r: YtEnqueueRequest): NdEnqueueRequest | null {
  if (!r || typeof r !== 'object' || !MODES.includes(r.mode as NdQueueMode)) return null;
  const mode = r.mode as NdQueueMode;
  if (Array.isArray(r.items)) {
    const songs = r.items
      .slice(0, 2000)
      .map((it) => {
        const p = parsePanelId(it?.videoId);
        return p && p[0] === 'song' ? songOf(p[1], it) : null;
      })
      .filter((s): s is NdItem => !!s);
    return songs.length ? { mode, songs, start: Number(r.start) || 0 } : null;
  }
  // A song's "radio": Navidrome has none, the song plays by itself.
  const radio = parsePanelId(r.radio);
  if (radio && radio[0] === 'song') return { mode, songs: [songOf(radio[1])] };
  const p = parsePanelId(r.playlistId);
  if (!p) return null;
  if (p[0] === 'album') return { mode, albumId: p[1] };
  if (p[0] === 'playlist') return { mode, playlistId: p[1] };
  if (p[0] === 'artist') return { mode, artistId: p[1] };
  return null;
}
