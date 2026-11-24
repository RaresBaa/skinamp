// Live check of the YouTube Music client against the real API, signed out (no cookies).
// Not part of `npm test` (it needs the network): run with `npm run ytm-smoke`.
import { InnerTube } from '../src/main/ytmusic/innertube';

const yt = new InnerTube({
  fetch: (url, init) => fetch(url, init),
  cookie: async () => undefined,
});

let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failed++;
}

const all = await yt.search('daft punk');
check('search: sections', all.sections.length > 0, all.sections.map((s) => `${s.title || '(untitled)'}:${s.items.length}`).join(', '));

for (const f of ['songs', 'videos', 'albums', 'artists', 'playlists'] as const) {
  const p = await yt.search('daft punk', f);
  const items = p.sections.flatMap((s) => s.items);
  const want = { songs: 'song', videos: 'video', albums: 'album', artists: 'artist', playlists: 'playlist' }[f];
  // Official music videos count as songs (album tracks use the same type), so "videos" means playable.
  const share = items.filter((i) => (f === 'videos' ? !!i.videoId : i.kind === want)).length / Math.max(1, items.length);
  check(`search ${f}`, items.length > 5 && share > 0.8, `${items.length} items, ${Math.round(share * 100)}% ${want}`);
}

const songs = await yt.search('daft punk', 'songs');
const cont = songs.sections[0]?.continuation;
check('search continuation token', !!cont);
if (cont) {
  const more = await yt.more(cont);
  check('search continuation', more.items.length > 5 && more.items.every((i) => i.videoId), `${more.items.length} more`);
}

const tracks = await yt.playlistTracks('RDCLAK5uy_k1Wu8QbZASiGVqr1wmie9NIYo38aBqscQ');
check('playlist tracks follow continuations', tracks.length > 100, `${tracks.length} tracks`);

const albums = await yt.search('random access memories', 'albums');
const album = albums.sections[0]?.items[0];
if (album?.browseId) {
  const page = await yt.browse(album.browseId);
  const rows = page.sections[0]?.items ?? [];
  check('album page', rows.length >= 10 && rows.every((r) => r.album?.name === page.title && r.duration > 0), `${page.title}: ${rows.length} tracks`);
}

const radio = await yt.radio('khnokW3Mw24');
check('radio', radio.items.length >= 20 && radio.items[0].videoId === 'khnokW3Mw24', `${radio.items.length} tracks`);
if (radio.continuation) {
  const more = await yt.more(radio.continuation);
  check('radio continuation', more.items.length > 5, `${more.items.length} more`);
}

const sugg = await yt.suggestions('daft p');
check('suggestions', sugg.length > 0, sugg.slice(0, 3).join(' | '));

const home = await yt.home();
check('home', home.sections.length >= 2, home.sections.map((s) => s.title).join(', '));

const lyr = await yt.lyrics('dQw4w9WgXcQ');
check('lyrics', !!lyr && lyr.lines.filter((l) => l.text.trim()).length > 20, lyr ? `${lyr.lines.length} lines, ${lyr.synced ? 'synced' : 'plain'}, ${lyr.source ?? 'no source'}` : 'none');
const synced = await yt.lyrics('khnokW3Mw24');
check('synced lyrics', !!synced?.synced && synced.lines.every((l, i, a) => l.start! >= (a[i - 1]?.start ?? 0)), synced ? `${synced.lines.length} lines, ${synced.synced ? 'synced' : 'plain'}` : 'none');

const account = await yt.account();
check('signed out account', !account.signedIn);

process.exit(failed ? 1 : 0);
