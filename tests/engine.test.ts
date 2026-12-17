import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { decodeText, parseWms, findFirst, implicitScriptFor, type WmsNode } from '../src/renderer/skins/wmp/wmsParser';
import { wmpString } from '../src/renderer/skins/wmp/wmpStrings';
import { ScriptHost, com } from '../src/renderer/skins/wmp/script';
import { createPlayerObject } from '../src/renderer/skins/wmp/objectModel';
import { elementScope } from '../src/renderer/skins/wmp/elements';
import { isSkinPackage, readSkinPackage, readText, textFile, writeSkinPackage } from '../src/shared/skinPackage';
import { fromJson, toJson } from '../src/renderer/skins/import/wmz';
import { skinArgOk } from '../src/shared/skinProtocolTypes';
import { parseRc, rcPressed, rcRect } from '../src/renderer/skins/import/kjofolRc';
import { Bezier, bitmapFontMetrics, bitmapTextWidth, evalBool, formatText, readIniConstants, layoutLimits, parseActions, parsePoints, Placement, vlcTime } from '../src/skin-runtimes/vlcCore';
import { isTar, untar } from '../src/shared/tar';
import { unpackArchive } from '../src/shared/archive';
import { isBzip2 } from '../src/shared/bzip2';
import { createHash } from 'node:crypto';
import { lyricsBrowseId, parseAddToPlaylist, parseDuration, parsePage, parsePlainLyrics, parseQueue, parseTimedLyrics } from '../src/main/ytmusic/parse';
import { InnerTube, sapisidHash } from '../src/main/ytmusic/innertube';
import { itemToTrack, ytmVideoId } from '../src/shared/ytmusic';
import { decodePlaylist, isPlaylistName, parsePlaylist, writeM3u, writePls, youTubeVideoId } from '../src/shared/playlistFile';
import { decodeCursor } from '../src/renderer/skins/import/cursor';
import { matchPlaylist } from '../src/shared/quickSearch';
import { classByName, parseMaki } from '../src/skin-runtimes/wal/makiParser';
import { ScriptInstance, type MakiHost } from '../src/skin-runtimes/wal/makiVm';
import { contrast, paletteFrom } from '../src/skin-sdk/palette';
import { BUILTIN_PRESETS, dbToEqValue, eqValueToDb, parseEqf, writeEqf } from '../src/skin-runtimes/winampEq';
import { makeToken, NO_PODCASTS, normalizeServer, playlistItem, Subsonic } from '../src/main/navidrome/subsonic';
import { ndArtUrl, ndPlayable, ndSongId, ndUrl } from '../src/shared/navidrome';

let failures = 0;
const check = (name: string, ok: unknown) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) failures++;
};

// ---- parser ----
const zip = unzipSync(readFileSync(process.argv[2]));
const text = decodeText(zip['orbit.wms']);
check('UTF-16 BOM decoded', text.includes('<THEME id="orbit"'));
const doc = parseWms(text);
const theme = findFirst(doc, 'THEME')!;
const view = theme.children[0];
check('THEME > VIEW', view?.tag === 'VIEW' && theme.attrs.scriptfile === 'orbit.js');
check('attribute names lower-cased', view.attrs.clippingcolor === '#FF00FF' && view.attrNames.clippingcolor === 'clippingColor');
const tags = view.children.map((c: WmsNode) => c.tag);
check(`view children flat despite unclosed <TEXT>: ${tags.join(',')}`, tags.join(',') === 'PLAYER,BUTTONGROUP,EFFECTS,TEXT,TEXT,TEXT,SEEKSLIDER');
check('button group has 8 elements', view.children[1].children.length === 8);
check('second view present', theme.children.filter((n: WmsNode) => n.tag === 'VIEW').length === 2);
check('multi-line attribute', view.attrs.onload === 'JScript:intro();');

const messy = parseWms(`<view a=1 b='x > y' c="&amp;&lt;&#65;" d><button id=q></button><Text value="hi"/></VIEW>`);
const mv = messy.children[0];
check('unquoted / single-quoted / entities / bare attrs', mv.attrs.a === '1' && mv.attrs.b === 'x > y' && mv.attrs.c === '&<A' && mv.attrs.d === 'true');
check('case-insensitive closing tag + leaf auto-close', mv.children.map((c) => c.tag).join(',') === 'BUTTON,TEXT');

// ---- script host ----
class FakeEl {
  left = 0;
  alphaBlend = 255;
  value = '';
  moveTo(l: number) { this.left = l; }
  alphaBlendTo(a: number) { this.alphaBlend = a; }
}
const els: Record<string, FakeEl> = {};
const host = new ScriptHost();
for (const id of ['titleText', 'timeText', 'statusText', 'seek', 'viz']) host.define(id, com((els[id] = new FakeEl())));
const prefs = new Map<string, string>();
host.define('theme', com({
  loadPreference: (n: string) => prefs.get(n) ?? '--',
  savePreference: (n: string, v: unknown) => void prefs.set(n, String(v)),
  openView: (id: string) => void prefs.set('opened', id),
  closeView: () => {},
}));

// Stub of PlayerCore with just what the object model touches.
const core: any = {
  state: 'stopped', playlist: [{ title: 'Song A', artist: 'X', album: 'Y', url: 'media://track/1', fileName: 'a.mp3', duration: 125 }],
  index: 0, volume: 0.5, muted: false, position: 61, duration: 125, lastError: '', shuffle: false, repeat: false,
  media: { playbackRate: 1, videoWidth: 0, videoHeight: 0 },
  get current() { return this.playlist[this.index]; },
  setVolume(v: number) { this.volume = v; }, setMuted(m: boolean) { this.muted = m; },
  seek(s: number) { this.position = s; }, play() { this.state = 'playing'; }, pause() { this.state = 'paused'; },
  stop() { this.state = 'stopped'; }, next() {}, previous() {}, skipBy() {}, load() {}, clear() {},
  on() { return () => {}; },
};
const player = createPlayerObject(core);
host.define('player', player);

host.load([{ name: 'orbit.js', code: new TextDecoder().decode(zip['orbit.js']) }]);
check('script compiled without errors', host.errors.length === 0 || console.log(host.errors));
host.run('JScript: intro();');
check('intro ran: moveTo / alphaBlendTo', els.titleText.left === 132 && els.viz.alphaBlend === 255);
check('preferences via theme', prefs.get('launches') === '1');
host.run('JScript: onState(3)');
check('handler calls skin function', els.statusText.value === 'Playing');
host.fireComEvent('player', 'playstatechange', 2);
check('function player::PlayStateChange()', host.evaluate('lastState') === 2);
host.run('tick(); tick();');
check('script globals persist', host.evaluate('ticks') === 2);
check('implicit global assignment', (host.run('implicitG = 5;'), host.evaluate('implicitG')) === 5);
check('COM case-insensitive: Player.Controls.CurrentPositionString', host.evaluate('Player.Controls.CurrentPositionString') === '1:01');
check('currentMedia.name', host.evaluate('player.currentMedia.name') === 'Song A');
check('getItemInfo("Author")', host.evaluate('player.currentMedia.getItemInfo("Author")') === 'X');
check('durationString', host.evaluate('player.currentMedia.durationString') === '2:05');
host.assignTo('player.settings.volume', 80);
check('two-way binding write: settings.volume', core.volume === 0.8);
check('isAvailable(play) when stopped', host.evaluate("player.controls.isAvailable('play')") === true);
core.state = 'playing';
check('playState numbers', host.evaluate('player.playState') === 3);
check('blocked browser globals', host.evaluate('typeof window') === 'undefined' && host.evaluate('typeof fetch') === 'undefined');
check('normal JS globals still work', host.evaluate('Math.max(1, parseInt("7"))') === 7);
check('broken handler is contained', host.run('this is not js') === undefined);

const bad = new ScriptHost();
bad.load([{ name: 'good.js', code: 'function ok() { return 1; }' }, { name: 'bad.js', code: 'function (' }]);
check('syntax error in one file keeps the others', bad.errors.length === 1 && bad.evaluate('ok()') === 1);

// ---- fallback names and string-table references ----
const amb = new ScriptHost();
const network = { bufferingProgress: 42 };
amb.setFallback((n) => (n.toLowerCase() === 'network' ? network : undefined));
amb.define('label', com({ value: '', toolTip: '' }));
amb.load([{ name: 'a.js', code: 'var mine = 7;' }]);
check('fallback resolves undeclared names', amb.evaluate('network.bufferingProgress') === 42);
amb.load([{ name: 'b.js', code: 'var network = { bufferingProgress: 1 };' }]);
check('skin declarations beat the fallback', amb.evaluate('network.bufferingProgress') === 1);
amb.run('label.value = "res://wmploc.dll/RT_STRING/#1812"; label.toolTip = "res://-/RT_STRING/#9999";');
const lbl = amb.evaluate('label') as { value: string; toolTip: string };
check('RT_STRING assignments resolve; unknown ids stay', lbl.value === 'Close' && lbl.toolTip === 'res://-/RT_STRING/#9999');
check('wmpString forms', wmpString('res://wmploc/RT_STRING/#1807') === 'Mute' && wmpString(' res://-/rt_string/#217 ') === 'Playlist' && wmpString('res://wmploc.dll/RT_TEXT/#132') === undefined);
check('implicit script named like the .wms', implicitScriptFor('skin/Kids.wms', (n) => n === 'Kids.js') === 'Kids.js' && implicitScriptFor('Kids.wms', () => false) === undefined);

// ---- element-scoped handlers (value_onchange="player.settings.volume = value;") ----
const scoped = new ScriptHost();
scoped.define('player', player);
scoped.load([{ name: 's.js', code: 'var skinRendered = false; function render() { skinRendered = true; }' }]);
// A fake element: `value` is a WMP property; `render` is one of our internal methods.
const fakeSlider = { value: 42, node: { attrs: { value: '0' } }, render() { throw new Error('internal method reached'); } };
scoped.run('player.settings.volume = value;', {}, elementScope(fakeSlider as never));
check('handler sees the element\'s own value', core.volume === 0.42);
scoped.run('value = 7;', {}, elementScope(fakeSlider as never));
check('handler assignment writes the element property', fakeSlider.value === 7);
scoped.run('render();', {}, elementScope(fakeSlider as never));
check('internal members never shadow skin functions', scoped.evaluate('skinRendered') === true);
scoped.run('wmpprop: prefixed = 1;');
check('wmpprop: prefix tolerated in handler code', scoped.evaluate('prefixed') === 1);

// ---- .skinamp packages ----
const manifest = {
  format: 'skinamp-skin' as const, formatVersion: 1, name: 'T', engine: 'html' as const, entry: 'html/index.html',
};
const pkgBytes = writeSkinPackage({ manifest, files: new Map([['html/index.html', textFile('<html></html>')], ['html/a.png', new Uint8Array([1, 2, 3])]]) });
check('package detected', isSkinPackage(pkgBytes) && !isSkinPackage(zip['bg.png'] ?? new Uint8Array([0x50, 0x4b, 3, 4])));
const pkg = readSkinPackage(pkgBytes);
check('package round-trip', pkg.manifest.name === 'T' && readText(pkg.files.get('html/index.html')!) === '<html></html>' && pkg.files.get('html/a.png')![2] === 3);
const rejects = (m: object) => {
  try {
    readSkinPackage(writeSkinPackage({ manifest: m as typeof manifest, files: new Map([['html/index.html', textFile('')]]) }));
    return false;
  } catch {
    return true;
  }
};
check('rejects newer formatVersion', rejects({ ...manifest, formatVersion: 99 }));
check('rejects unknown engine', rejects({ ...manifest, engine: 'flash' }));
check('rejects missing entry', rejects({ ...manifest, entry: 'nope.html' }));
check('a .wmz is not a package', !isSkinPackage(readFileSync(process.argv[2])));
const tree = fromJson(JSON.parse(JSON.stringify(toJson(theme))));
check('WMS tree JSON round-trip', tree.children[0].tag === 'VIEW' && tree.children[0].children[1].children.length === 8 && tree.children[0].children[0].parent === tree.children[0]);

// ---- skin command arguments ----
check('numbers arg accepts a list', skinArgOk('numbers', [0, 2, 5]) && skinArgOk('numbers', []));
check('numbers arg rejects junk', !skinArgOk('numbers', [1, NaN]) && !skinArgOk('numbers', [1, '2']) && !skinArgOk('numbers', 3));
check('number arg rejects Infinity', skinArgOk('number', 1) && !skinArgOk('number', Infinity) && !skinArgOk('number', '1'));

// ---- K-Jofol .rc ----
const rc = parseRc(['# comment', 'About', 'About Made by Someone.', 'BackgroundImage Main.BMP', 'playbutton 0 0 1 1', 'PlayButton  10 20 40	35 Play BMP2', 'CloseButton 1 1 9 9 Close DARKEN', 'StopButton 5 5 5 9 Stop'].join('\r\n'));
const play = rc.lines.get('playbutton')!;
check('rc: a repeated key replaces the earlier one', rcRect(play)?.join() === '10,20,30,15');
check('rc: pressed image BMPn / DARKEN / none', rcPressed(play) === 2 && rcPressed(rc.lines.get('closebutton')!) === 'darken' && rcPressed(rc.lines.get('stopbutton')!) === undefined);
check('rc: args are lower-cased words', play.args[4] === 'play' && rc.lines.get('backgroundimage')?.args[0] === 'main.bmp');
check('rc: empty rects are rejected', rcRect(rc.lines.get('stopbutton')) === undefined);
check('rc: about lines joined, comments skipped', rc.about === 'Made by Someone.' && rc.lines.size === 4);
{
  const files: Record<string, string> = { 'skin.pl': 'PlaylistBmp pl.png\nPlayButton 1 1 2 2', 'loop.pl': 'IncludeRCFile loop.pl\nSeekImage s.png' };
  const inc = parseRc('PlayButton 5 5 9 9\nIncludeRCFile Skin.PL\nIncludeRCFile missing.pl\nIncludeRCFile loop.pl', (n) => files[n]);
  check('rc: IncludeRCFile is read in place (later lines win), loops stop', inc.lines.get('playlistbmp')?.args[0] === 'pl.png' && rcRect(inc.lines.get('playbutton'))?.join() === '1,1,1,1' && inc.lines.has('seekimage'));
}

// ---- VLC skins2 ----
// Placement: the default theme's title bar (a zero-width panel stretched to the right edge) and a
// button pinned to its right end, at the design size (500) and resized to 600.
const box500 = { left: 0, top: 0, width: 500, height: 350 };
const box600 = { left: 0, top: 0, width: 600, height: 450 };
const bar = Placement.make('lefttop', 'righttop', 0, 0, 0, 24, box500, false, false);
const bar500 = bar.resolve(box500);
const bar600 = bar.resolve(box600);
check('vlc: stretched panel follows the layout width', bar500.width === 0 && bar600.width === 100 && bar600.height === 24);
const close = Placement.make('righttop', 'righttop', 477, 3, 17, 19, { width: 0, height: 24 }, false, false);
check('vlc: right-anchored control keeps its distance to the right edge', close.resolve(bar500).left === 477 && close.resolve(bar600).left === 577 && close.resolve(bar600).width === 17);
const bottom = Placement.make('leftbottom', 'rightbottom', 0, 248, 0, 0, box500, false, false).resolve(box600);
check('vlc: bottom-anchored panel moves down', bottom.top === 348);
const centred = Placement.make('lefttop', 'righttop', 0, 0, 279, 102, { width: 279, height: 102 }, true, false);
check('vlc: keep-ratio with no free space centres', centred.resolve({ left: 110, top: 0, width: 379, height: 102 }).left === 160);
const ratio = Placement.make('lefttop', 'lefttop', 30, 0, 40, 10, { width: 100, height: 10 }, true, false);
check('vlc: keep-ratio keeps the share of free space', ratio.resolve({ left: 0, top: 0, width: 160, height: 10 }).left === 60);
const lim = layoutLimits({ width: '500', height: '350', minwidth: '-1', maxwidth: '9999' });
check('vlc: -1 limits mean the design size', lim.minW === 500 && lim.maxW === 9999 && lim.minH === 350 && lim.maxH === 350);

const vars: Record<string, boolean> = { 'vlc.isPlaying': true, 'vlc.isStopped': false, 'plwin.isVisible': false, 'main.isMaximized': true };
const look = (n: string) => !!vars[n];
check('vlc: bool expressions', evalBool('not vlc.isStopped', look) && evalBool('vlc.isPlaying and not plwin.isVisible', look) && !evalBool('vlc.isStopped or plwin.isVisible', look));
check('vlc: bool parentheses, method form, NOT binds tighter than AND', evalBool('not (vlc.isStopped)', look) && evalBool('main.isMaximized()', look) && !evalBool('not vlc.isPlaying and vlc.isPlaying', look));
check('vlc: empty expression uses the default', evalBool(undefined, look) && !evalBool('', look, false));
const acts = parseActions('playlist.setLoop(false);playlist.setRepeat(true) ; fsc.setLayout(fsc_normal);none');
check('vlc: action lists', acts.length === 3 && acts[0].name === 'playlist.setloop' && acts[0].arg === 'false' && acts[2].object === 'fsc' && acts[2].arg === 'fsc_normal');

const line = new Bezier(parsePoints('(0,7),(57,7)'));
check('vlc: two-point Bézier is a line', line.at(0.5)[0] === 28.5 && line.at(1)[1] === 7 && line.width === 58);
check('vlc: nearest point on the curve', Math.abs(line.nearest(57, 7).t - 1) < 1e-9 && Math.abs(line.nearest(28.5, 20).t - 0.5) < 0.01);
const quad = new Bezier(parsePoints('(0,0),(50,100),(100,0)'));
check('vlc: higher-degree Bézier', quad.at(0.5)[0] === 50 && quad.at(0.5)[1] === 50);

check('vlc: time formats', vlcTime(63, false) === '0:01:03' && vlcTime(63, true) === '01:03' && vlcTime(3725, true) === '1:02:05' && vlcTime(null, true) === '--:--');
const tv = { name: 'Song', path: '/m/song.mp3', time: 63, duration: 200, volume: 0.7, help: 'tip', rate: 1 };
check('vlc: text variables', formatText('$N $T / $D [$L] $V% $H $X', tv) === 'Song 0:01:03 / 0:03:20 [0:02:17] 70% tip $X');

// tar: one regular file, one directory, one GNU long name.
const tarBlock = (name: string, size: number, type = '0') => {
  const h = new Uint8Array(512);
  const put = (s: string, off: number) => h.set(new TextEncoder().encode(s), off);
  put(name.slice(0, 99), 0);
  put(size.toString(8).padStart(11, '0'), 124);
  put(type, 156);
  put('ustar', 257);
  put('        ', 148);
  put((h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')) + '\0 ', 148);
  return h;
};
const pad = (b: Uint8Array) => {
  const out = new Uint8Array(Math.ceil(b.length / 512) * 512);
  out.set(b);
  return out;
};
const long = 'skin/' + 'x'.repeat(120) + '/theme.xml';
const enc = new TextEncoder();
const tarBytes = new Uint8Array([
  ...tarBlock('skin/', 0, '5'),
  ...tarBlock('skin/a.txt', 5), ...pad(enc.encode('hello')),
  ...tarBlock('././@LongLink', long.length + 1, 'L'), ...pad(enc.encode(long + '\0')),
  ...tarBlock('ignored', 3), ...pad(enc.encode('xml')),
  ...new Uint8Array(1024),
]);
const tarFiles = untar(tarBytes);
check('tar: regular files and GNU long names', isTar(tarBytes) && new TextDecoder().decode(tarFiles['skin/a.txt']) === 'hello' && new TextDecoder().decode(tarFiles[long]) === 'xml' && Object.keys(tarFiles).length === 2);
check('tar: a zip is not a tar', !isTar(readFileSync(process.argv[2])));

// bzip2 and the archive reader: the same files as .tar.bz2 and .tar.gz.
{
  const bz = new Uint8Array(readFileSync('tests/fixtures/sample.tar.bz2'));
  const gz = new Uint8Array(readFileSync('tests/fixtures/sample.tar.gz'));
  const fromBz = unpackArchive(bz);
  const fromGz = unpackArchive(gz);
  const sha = (b: Uint8Array | undefined) => (b ? createHash('sha1').update(b).digest('hex') : 'none');
  check('bzip2: stream header', isBzip2(bz) && !isBzip2(gz));
  check('bzip2: a .tar.bz2 unpacks', !!fromBz && Object.keys(fromBz).sort().join() === 'data.txt,runs.bin,skin.rc');
  // Made with bzip2 -1 so the stream has two blocks; sha1s from GNU tar.
  check('bzip2: contents match tar xj', !!fromBz && sha(fromBz['data.txt']) === '818ac619c43ed05abf64afdee2772c4e535a3998' && sha(fromBz['runs.bin']) === '219f1d5a767cb0334fd772561c2fe51181e40e2d' && sha(fromBz['skin.rc']) === '52f021d97010032c7c402a53d5b325c4bf38f3fe');
  check('archive: .tar.gz too', !!fromBz && !!fromGz && ['data.txt', 'runs.bin', 'skin.rc'].every((n) => sha(fromBz[n]) === sha(fromGz[`skin/${n}`])));
  check('bzip2: corrupt data is no archive', unpackArchive(bz.slice(0, 200)) === null);
  check('archive: zip passes its filter through', Object.keys(unpackArchive(readFileSync(process.argv[2]), (n) => n.endsWith('.wms')) ?? {}).every((n) => n.endsWith('.wms')));
}

// ---- YouTube Music: InnerTube parsing (synthetic responses shaped like the real ones) ----
const runs = (...r: (string | [string, object])[]) => ({ runs: r.map((x) => (typeof x === 'string' ? { text: x } : { text: x[0], navigationEndpoint: x[1] })) });
const browseEp = (id: string, pageType: string) => ({ browseEndpoint: { browseId: id, browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType } } } });
const watchEp = (videoId: string, type = 'MUSIC_VIDEO_TYPE_ATV') => ({ watchEndpoint: { videoId, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: type } } } });
const thumbs = { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: 'https://lh3.googleusercontent.com/x=w60-h60-l90-rj', width: 60, height: 60 }, { url: 'https://lh3.googleusercontent.com/x=w120-h120-l90-rj', width: 120, height: 120 }] } } };
const songRow = (id: string, title: string, type?: string) => ({
  musicResponsiveListItemRenderer: {
    thumbnail: thumbs,
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: runs([title, watchEp(id, type)]) } },
      { musicResponsiveListItemFlexColumnRenderer: { text: runs(['Daft Punk', browseEp('UCdp', 'MUSIC_PAGE_TYPE_ARTIST')], ' • ', ['Discovery', browseEp('MPREdisc', 'MUSIC_PAGE_TYPE_ALBUM')], ' • ', '3:47') } },
    ],
    playlistItemData: { videoId: id },
  },
});
const searchJson = {
  contents: { tabbedSearchResultsRenderer: { tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [
    { musicShelfRenderer: { title: runs('Songs'), contents: [songRow('aaaaaaaaaaa', 'One More Time'), songRow('bbbbbbbbbbb', 'Aerodynamic', 'MUSIC_VIDEO_TYPE_UGC')], continuations: [{ nextContinuationData: { continuation: 'TOKEN1' } }] } },
    { musicCarouselShelfRenderer: { header: { musicCarouselShelfBasicHeaderRenderer: { title: runs('Albums') } }, contents: [{ musicTwoRowItemRenderer: { title: runs(['Discovery', browseEp('MPREdisc', 'MUSIC_PAGE_TYPE_ALBUM')]), subtitle: runs('Album', ' • ', ['Daft Punk', browseEp('UCdp', 'MUSIC_PAGE_TYPE_ARTIST')]), navigationEndpoint: browseEp('MPREdisc', 'MUSIC_PAGE_TYPE_ALBUM'), thumbnailRenderer: thumbs, thumbnailOverlay: { musicItemThumbnailOverlayRenderer: { content: { musicPlayButtonRenderer: { playNavigationEndpoint: { watchPlaylistEndpoint: { playlistId: 'OLAKdisc' } } } } } } } }] } },
  ] } } } }] } },
};
const sp = parsePage(searchJson);
const s0 = sp.sections[0]?.items ?? [];
check('ytm: list shelf rows', sp.sections[0]?.title === 'Songs' && s0.length === 2 && s0[0].videoId === 'aaaaaaaaaaa' && s0[0].duration === 227);
check('ytm: artists and album linked from subtitle runs', s0[0].artists[0]?.id === 'UCdp' && s0[0].album?.id === 'MPREdisc' && s0[0].kind === 'song' && s0[1].kind === 'video');
check('ytm: continuation tagged with its request style', sp.sections[0]?.continuation === 'q:TOKEN1');
const card = sp.sections[1]?.items[0];
check('ytm: carousel cards', sp.sections[1]?.layout === 'cards' && card?.kind === 'album' && card.browseId === 'MPREdisc' && card.playlistId === 'OLAKdisc' && card.thumbnail?.includes('w120'));
const albumJson = {
  contents: { twoColumnBrowseResultsRenderer: {
    tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicResponsiveHeaderRenderer: { title: runs('Discovery'), subtitle: runs('Album', ' • ', '2001'), straplineTextOne: runs(['Daft Punk', browseEp('UCdp', 'MUSIC_PAGE_TYPE_ARTIST')]), thumbnail: thumbs } }] } } } }],
    secondaryContents: { sectionListRenderer: { contents: [{ musicShelfRenderer: { contents: [{ musicResponsiveListItemRenderer: { flexColumns: [{ musicResponsiveListItemFlexColumnRenderer: { text: runs(['Digital Love', { watchEndpoint: { videoId: 'ccccccccccc', playlistId: 'OLAKdisc' } }]) } }], fixedColumns: [{ musicResponsiveListItemFixedColumnRenderer: { text: runs('4:58') } }], playlistItemData: { videoId: 'ccccccccccc' } } }] } }] } },
  } },
};
const ap = parsePage(albumJson);
const track = ap.sections[0]?.items[0];
check('ytm: album header and play', ap.title === 'Discovery' && ap.subtitle.startsWith('Daft Punk • Album') && ap.play?.playlistId === 'OLAKdisc');
check('ytm: album tracks get the album, its artist and artwork', track?.album?.name === 'Discovery' && track.artists[0]?.name === 'Daft Punk' && !!track.thumbnail && track.duration === 298);
const q = parseQueue({ contents: { playlistPanelRenderer: { contents: [{ playlistPanelVideoRenderer: { title: runs('Harder'), videoId: 'ddddddddddd', lengthText: runs('3:44'), longBylineText: runs(['Daft Punk', browseEp('UCdp', 'MUSIC_PAGE_TYPE_ARTIST')]), navigationEndpoint: watchEp('ddddddddddd') } }], continuations: [{ nextRadioContinuationData: { continuation: 'R1' } }] } } });
check('ytm: radio queue', q.items.length === 1 && q.items[0].duration === 224 && q.items[0].artists[0].name === 'Daft Punk' && q.continuation === 'n:R1');
const t = itemToTrack(s0[0]);
check('ytm: item → player track', t?.url === 'ytm:aaaaaaaaaaa' && ytmVideoId(t.url) === 'aaaaaaaaaaa' && t.artist === 'Daft Punk' && t.art?.includes('w544-h544'));
check('ytm: durations', parseDuration('1:02:03') === 3723 && parseDuration('plays') === 0);
check('ytm: SAPISIDHASH', sapisidHash('abc', 1_700_000_000_000) === `SAPISIDHASH 1700000000_${createHash('sha1').update('1700000000 abc https://music.youtube.com').digest('hex')}`);
const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
const fakeYt = new InnerTube({
  fetch: async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { status: 200, json: async () => ({ continuationContents: { musicShelfContinuation: { contents: [songRow('eeeeeeeeeee', 'Veridis Quo')] } } }) };
  },
  cookie: async (n) => (n === 'SAPISID' ? 'sid' : undefined),
});
const more = await fakeYt.more('search:q:TOKEN1');
check('ytm: query-style continuation request', calls[0].url.includes('/youtubei/v1/search?') && calls[0].url.includes('ctoken=TOKEN1') && calls[0].body.context.client.clientName === 'WEB_REMIX' && more.items[0]?.title === 'Veridis Quo');
check('ytm: signed-in requests carry SAPISIDHASH', /^SAPISIDHASH \d+_[0-9a-f]{40}$/.test(calls[0].headers.Authorization ?? ''));
const likeMenu = (status: string) => ({ menuRenderer: { topLevelButtons: [{ likeButtonRenderer: { target: { videoId: 'x' }, likeStatus: status } }] } });
const likedPage = parsePage({ contents: { musicShelfRenderer: { contents: [
  { musicResponsiveListItemRenderer: { ...songRow('fffffffffff', 'Liked').musicResponsiveListItemRenderer, menu: likeMenu('LIKE') } },
  { musicResponsiveListItemRenderer: { ...songRow('ggggggggggg', 'Not liked').musicResponsiveListItemRenderer, menu: likeMenu('INDIFFERENT') } },
  songRow('hhhhhhhhhhh', 'Unknown'),
] } } });
const li = likedPage.sections[0]?.items ?? [];
check('ytm: like status from row menus', li[0]?.liked === true && li[1]?.liked === false && li[2]?.liked === undefined);
const likeCalls: { url: string; body: any }[] = [];
const likeYt = new InnerTube({
  fetch: async (url, init) => {
    likeCalls.push({ url, body: JSON.parse(init.body) });
    // The queue's rows carry like buttons too: the playing song's is under playerOverlays.
    return { status: 200, json: async () => ({ contents: { x: { likeButtonRenderer: { likeStatus: 'INDIFFERENT' } } }, playerOverlays: { playerOverlayRenderer: { actions: [{ likeButtonRenderer: { likeStatus: 'LIKE' } }] } } }) };
  },
  cookie: async (n) => (n === 'SAPISID' ? 'sid' : undefined),
});
check('ytm: playing song like status', (await likeYt.likeStatus('fffffffffff')) === true && likeCalls[0].url.includes('/youtubei/v1/next?'));
await likeYt.setLike('fffffffffff', true);
await likeYt.setLike('fffffffffff', false);
check('ytm: like / removelike requests', likeCalls[1].url.includes('/youtubei/v1/like/like?') && likeCalls[2].url.includes('/youtubei/v1/like/removelike?') && likeCalls[2].body.target.videoId === 'fffffffffff');

// Lyrics: the `next` endpoint's lyrics tab, the Android client's timed lyrics, the web page's plain ones.
check('ytm: lyrics tab', lyricsBrowseId({ contents: { tabs: [{ tabRenderer: { title: 'Up next' } }, { tabRenderer: { endpoint: { browseEndpoint: { browseId: 'MPLYt_abc' } } } }] } }) === 'MPLYt_abc');
const timed = parseTimedLyrics({ contents: { elementRenderer: { newElement: { type: { componentType: { model: { timedLyricsModel: { lyricsData: {
  timedLyricsData: [{ lyricLine: '♪', cueRange: { startTimeMilliseconds: '0' } }, { lyricLine: 'One more time', cueRange: { startTimeMilliseconds: '26520' } }],
  sourceMessage: runs('Source: LyricFind'),
} } } } } } } } }, 'aaaaaaaaaaa');
check('ytm: timed lyrics', timed?.synced === true && timed.lines[1].start === 26.52 && timed.lines[1].text === 'One more time' && timed.source === 'Source: LyricFind');
const untimed = parseTimedLyrics({ timedLyricsModel: { lyricsData: { timedLyricsData: [{ lyricLine: 'a' }, { lyricLine: 'b', cueRange: { startTimeMilliseconds: '5' } }] } } }, 'x');
check('ytm: lyrics without times on every line are unsynced', untimed?.synced === false && untimed.lines.every((l) => l.start === undefined));
const plain = parsePlainLyrics({ contents: { musicDescriptionShelfRenderer: { description: runs('Line one\nLine two'), footer: runs('Source: Musixmatch') } } }, 'x');
check('ytm: plain lyrics', plain?.synced === false && plain.lines.length === 2 && plain.source === 'Source: Musixmatch' && parsePlainLyrics({}, 'x') === null);

// Your playlists: rows carry their setVideoId, own pages are editable, the add-to list.
const ownPage = parsePage({ contents: { twoColumnBrowseResultsRenderer: {
  tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicEditablePlaylistDetailHeaderRenderer: { header: { musicResponsiveHeaderRenderer: { title: runs('Mine') } } } }] } } } }],
  secondaryContents: { sectionListRenderer: { contents: [{ musicPlaylistShelfRenderer: { contents: [{ musicResponsiveListItemRenderer: { ...songRow('aaaaaaaaaaa', 'One').musicResponsiveListItemRenderer, playlistItemData: { videoId: 'aaaaaaaaaaa', playlistSetVideoId: 'SET1' } } }] } }] } },
} } });
check('ytm: own playlist page is editable, rows have setVideoId', ownPage.editable === true && ownPage.title === 'Mine' && ownPage.sections[0]?.items[0]?.setVideoId === 'SET1');
check('ytm: other pages are not editable', ap.editable === undefined);
const targets = parseAddToPlaylist({ contents: [{ addToPlaylistRenderer: { playlists: [
  { playlistAddToOptionRenderer: { playlistId: 'PL1', title: runs('Road trip'), containsSelectedVideos: 'ALL' } },
  { playlistAddToOptionRenderer: { playlistId: 'PL2', title: runs('Gym'), containsSelectedVideos: 'NONE' } },
] } }] });
check('ytm: add-to-playlist targets', targets.length === 2 && targets[0].contains && !targets[1].contains && targets[1].title === 'Gym');
const editCalls: { url: string; body: any; headers: Record<string, string> }[] = [];
const editYt = new InnerTube({
  fetch: async (url, init) => {
    editCalls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { status: 200, json: async () => (url.includes('playlist/create') ? { playlistId: 'PLnew' } : { status: 'STATUS_SUCCEEDED' }) };
  },
  cookie: async (n) => (n === 'SAPISID' ? 'sid' : undefined),
});
check('ytm: create playlist', (await editYt.createPlaylist('Mix', { videoIds: ['aaaaaaaaaaa'] })) === 'PLnew' && editCalls[0].body.privacyStatus === 'PRIVATE' && editCalls[0].body.videoIds[0] === 'aaaaaaaaaaa');
await editYt.editPlaylist('VLPL1', { type: 'remove', items: [{ videoId: 'aaaaaaaaaaa', setVideoId: 'SET1' }] });
await editYt.editPlaylist('PL1', { type: 'move', setVideoId: 'SET2', before: 'SET1' });
await editYt.editPlaylist('PL1', { type: 'rename', title: 'New name' });
await editYt.deletePlaylist('VLPL1');
const [, rm, mvc, rn, del] = editCalls;
check('ytm: edit requests', rm.url.includes('/browse/edit_playlist?') && rm.body.playlistId === 'PL1' && rm.body.actions[0].action === 'ACTION_REMOVE_VIDEO' && rm.body.actions[0].setVideoId === 'SET1');
check('ytm: move and rename', mvc.body.actions[0].setVideoId === 'SET2' && mvc.body.actions[0].movedSetVideoIdSuccessor === 'SET1' && rn.body.actions[0].playlistName === 'New name');
check('ytm: delete strips the VL prefix', del.url.includes('/playlist/delete?') && del.body.playlistId === 'PL1');
const failYt = new InnerTube({ fetch: async () => ({ status: 200, json: async () => ({ status: 'STATUS_FAILED' }) }), cookie: async () => 'sid' });
check('ytm: a refused edit throws', await failYt.editPlaylist('PL1', { type: 'rename', title: 'x' }).then(() => false, () => true));
const lyrYt = new InnerTube({
  fetch: async (url, init) => {
    editCalls.push({ url, body: JSON.parse(init.body), headers: init.headers });
    return { status: 200, json: async () => ({}) };
  },
  cookie: async (n) => (n === 'SAPISID' ? 'sid' : undefined),
});
await lyrYt.call('browse', { browseId: 'MPLYt_x' }, '', true);
const mob = editCalls[editCalls.length - 1];
check('ytm: mobile requests go without the account', mob.body.context.client.clientName === 'ANDROID_MUSIC' && !mob.headers.Authorization && mob.headers['X-Youtube-Client-Name'] === '21');

// ---- Ctrl+K: playlist matching ----
const qsList = [
  { url: 'media://track/1', title: 'Harder, Better, Faster, Stronger', artist: 'Daft Punk', album: 'Discovery', duration: 224, fileName: 'harder.mp3' },
  { url: 'media://track/2', title: 'Café del Mar', artist: 'Energy 52', album: '', duration: 0, fileName: 'cafe.flac' },
  { url: 'media://track/3', title: '', artist: '', album: '', duration: 0, fileName: 'untitled-01.ogg' },
];
check('quick: every word, any field', matchPlaylist(qsList, 'daft discovery').map((r) => r.index).join() === '0');
check('quick: accents and case ignored', matchPlaylist(qsList, 'CAFE mar')[0]?.index === 1);
check('quick: file names, title fallback', matchPlaylist(qsList, 'untitled')[0]?.title === 'untitled-01.ogg' && matchPlaylist(qsList, '  ').length === 0);

// ---- skin palette (the YouTube Music panel in skins without colours of their own) ----
const darkSkin = [...Array(400).fill([20, 24, 40]), ...Array(40).fill([230, 120, 20]), ...Array(10).fill([200, 200, 200])] as [number, number, number][];
const pal = paletteFrom(darkSkin);
const rgbOf = (c?: string) => (c?.match(/\d+/g) ?? []).map(Number) as [number, number, number];
check('palette: commonest colour is the background', pal.bg === 'rgb(20, 24, 40)');
check('palette: readable text', contrast(rgbOf(pal.fg), rgbOf(pal.bg)) >= 4.5);
check('palette: vivid colour marks the selection', pal.selBg === 'rgb(230, 120, 20)' && contrast(rgbOf(pal.selFg), rgbOf(pal.selBg)) >= 3);
const lightPal = paletteFrom(Array(300).fill([235, 235, 228]) as [number, number, number][]);
check('palette: light skin gets dark text', contrast(rgbOf(lightPal.fg), rgbOf(lightPal.bg)) >= 4.5 && rgbOf(lightPal.fg)[0] < 100);
check('palette: no pixels → a dark default', paletteFrom([]).bg === '#101014');

// ---- playlist files ----
const m3u = parsePlaylist('#EXTM3U\r\n#EXTINF:215,Daft Punk - One More Time\r\nmusic\\one.mp3\r\n\r\n# comment\r\n/abs/two.flac\r\n');
check('m3u: entries with #EXTINF', m3u.length === 2 && m3u[0].title === 'Daft Punk - One More Time' && m3u[0].duration === 215 && m3u[0].location === 'music\\one.mp3');
check('m3u: plain entry has no title', m3u[1].location === '/abs/two.flac' && m3u[1].title === undefined);
const pls = parsePlaylist('[playlist]\nFile2=b.ogg\nTitle2=B\nFile1=a.mp3\nLength1=-1\nNumberOfEntries=2\n', 'x.pls');
check('pls: ordered by number, -1 length = unknown', pls.map((e) => e.location).join() === 'a.mp3,b.ogg' && pls[0].duration === undefined && pls[1].title === 'B');
const xspf = parsePlaylist('<?xml version="1.0"?><playlist><trackList><track><location>file:///C:/M/a%20b.mp3</location><title>T &amp; U</title><creator>Me</creator><duration>61000</duration></track></trackList></playlist>');
check('xspf: location, creator - title, ms duration', xspf[0]?.location === 'file:///C:/M/a%20b.mp3' && xspf[0].title === 'Me - T & U' && xspf[0].duration === 61);
const written = writeM3u([{ location: 'C:\\M\\a.mp3', title: 'A', artist: 'X', duration: 61.4 }, { location: 'https://music.youtube.com/watch?v=abcdefghijk', title: 'Y', artist: '', duration: 0 }]);
const reread = parsePlaylist(written);
check('m3u: write → read round trip', reread.length === 2 && reread[0].title === 'X - A' && reread[0].duration === 61 && reread[1].duration === undefined && reread[1].location.endsWith('abcdefghijk'));
const plsRound = parsePlaylist(writePls([{ location: '/a.mp3', title: 'A', artist: '', duration: 5 }]));
check('pls: write → read round trip', plsRound.length === 1 && plsRound[0].location === '/a.mp3' && plsRound[0].duration === 5 && plsRound[0].title === 'A');
check('playlist: UTF-8 BOM and cp1252 fallback', decodePlaylist(new Uint8Array([0xef, 0xbb, 0xbf, 0x41])) === 'A' && decodePlaylist(new Uint8Array([0x63, 0x61, 0x66, 0xe9])) === 'café');
check('youtube links → video id',
  youTubeVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=x') === 'dQw4w9WgXcQ' &&
  youTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=3') === 'dQw4w9WgXcQ' &&
  youTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ') === 'dQw4w9WgXcQ' &&
  youTubeVideoId('https://example.com/watch?v=dQw4w9WgXcQ') === null && youTubeVideoId('C:\\a.mp3') === null);
check('playlist names', isPlaylistName('a.M3U8') && isPlaylistName('b.pls') && !isPlaylistName('c.mp3'));

// ---- Windows cursors ----
{
  // A 2×2 1-bit .cur, hot spot (1, 0). Rows bottom-up: XOR bits then AND bits, 4-byte strides.
  // Top row: black (XOR 0, AND 0), white (XOR 1, AND 0). Bottom row: transparent (AND 1), inverted (XOR 1, AND 1).
  const dib = [
    ...[40, 0, 0, 0, 2, 0, 0, 0, 4, 0, 0, 0, 1, 0, 1, 0], ...new Array(24).fill(0), // BITMAPINFOHEADER (height ×2)
    0, 0, 0, 0, 255, 255, 255, 0, // palette: black, white
    0b01000000, 0, 0, 0, // XOR bottom row: x=1 set
    0b01000000, 0, 0, 0, // XOR top row: x=1 set
    0b11000000, 0, 0, 0, // AND bottom row: both masked
    0b00000000, 0, 0, 0, // AND top row: none
  ];
  const cur = new Uint8Array([0, 0, 2, 0, 1, 0, 2, 2, 2, 0, 1, 0, 0, 0, dib.length, 0, 0, 0, 22, 0, 0, 0, ...dib]);
  const c = decodeCursor(cur);
  const px = (x: number, y: number) => Array.from(c!.data.slice((y * 2 + x) * 4, (y * 2 + x) * 4 + 4)).join(',');
  check('cursor: size and hot spot', !!c && c.width === 2 && c.height === 2 && c.hotX === 1 && c.hotY === 0);
  check('cursor: black, white, transparent, inverted → black', !!c && px(0, 0) === '0,0,0,255' && px(1, 0) === '255,255,255,255' && px(0, 1).endsWith(',0') && px(1, 1) === '0,0,0,255');
  check('cursor: not a cursor', decodeCursor(new Uint8Array([1, 2, 3, 4, 5, 6])) === null);
}

// ---- VLC bitmap fonts and IniFile constants ----
{
  const digits = bitmapFontMetrics('digits');
  // winamp2.xml right-aligns "$t" in a 72 px box at x 30: "01:03" must land on Winamp's 48, 60, 78, 90.
  const w = bitmapTextWidth('01:03', digits);
  const start = 30 + 72 - w;
  check('vlc bitmap digits: Winamp positions', w === 54 && start === 48 && start + 2 * 12 + 6 === 78);
  check('vlc bitmap digits: minus from nums_ex', digits.glyphs.get('-')?.[0] === 99 && !digits.glyphs.has(':'));
  const text = bitmapFontMetrics('text');
  check('vlc bitmap text: letters, digits row, "-"', text.glyphs.get('b')?.join() === '5,0' && text.glyphs.get('B')?.join() === '5,0' && text.glyphs.get('7')?.join() === '35,6' && text.glyphs.get('-')?.join() === '75,6');
  const consts = new Map<string, string>();
  readIniConstants('pledit', '[Text]\r\nNormal=#00FF00\r\nNormalBG=#000000\r\n', consts);
  check('vlc IniFile: <id>.<section>.<key>, lower-cased', consts.get('pledit.text.normal') === '#00FF00' && consts.get('pledit.text.normalbg') === '#000000');
}

// ---- Winamp EQ presets ----
{
  check('winamp eq: 1/33/64 = -12/0/+12 dB', eqValueToDb(1) === -12 && eqValueToDb(33) === 0 && eqValueToDb(64) === 12);
  check('winamp eq: dB back to values', [1, 20, 33, 50, 64].every((v) => dbToEqValue(eqValueToDb(v)) === v));
  const classical = BUILTIN_PRESETS.find((p) => p.name === 'Classical');
  check('winamp eq: 17 built-in presets, Classical cuts the top', BUILTIN_PRESETS.length === 17 && classical?.preamp === 0 && classical.gains[0] === 0 && classical.gains[9] < -6);
  const presets = [
    { name: 'Mine', gains: [12, 6, 0, -6, -12, 3, 0, 0, 0, 1.5], preamp: -3 },
    { name: 'Second', gains: new Array<number>(10).fill(0), preamp: 0 },
  ];
  const bytes = writeEqf(presets);
  const back = parseEqf(bytes);
  check('winamp eqf: header and size', new TextDecoder().decode(bytes.subarray(0, 31)) === 'Winamp EQ library file v1.1\x1a!--' && bytes.length === 31 + 2 * 268);
  check('winamp eqf: round trip (to the nearest step)', back.length === 2 && back[0].name === 'Mine' && back[0].gains.every((g, i) => Math.abs(g - presets[0].gains[i]) < 0.4) && Math.abs(back[0].preamp + 3) < 0.4 && back[1].gains.every((g) => g === 0));
  let threw = false;
  try {
    parseEqf(new Uint8Array(40));
  } catch {
    threw = true;
  }
  check('winamp eqf: rejects other files', threw);
}

// ---- Navidrome / Subsonic ----
{
  const { token, salt } = makeToken('sesame', 'c19b2d');
  check('subsonic: token = md5(password + salt)', salt === 'c19b2d' && token === createHash('md5').update('sesamec19b2d').digest('hex'));
  check('subsonic: a fresh salt each time', makeToken('x').salt !== makeToken('x').salt);
  check('subsonic: server addresses', normalizeServer('music.example.com/') === 'https://music.example.com' &&
    normalizeServer('http://10.0.0.2:4533/app/#/album/x') === 'http://10.0.0.2:4533' &&
    normalizeServer('https://h.example/nd/rest/ping') === 'https://h.example/nd' &&
    normalizeServer('ftp://x') === null && normalizeServer('https://u:p@x') === null && normalizeServer(' ') === null);

  check('navidrome urls: song id round trip, transcode flag', ndSongId(ndUrl('abc-1')) === 'abc-1' && ndSongId(ndUrl('a b')) === null &&
    ndUrl('x', true) === 'media://nd/x?mp3' && ndSongId('media://nd/x?mp3') === 'x' && ndSongId('media://track/x') === null);
  check('navidrome urls: cover art with a size', ndArtUrl('al-1_2', 300) === 'media://nd-art/al-1_2?size=300');

  const seen: string[] = [];
  const answers: Record<string, unknown> = {
    ping: { status: 'ok', type: 'navidrome', serverVersion: '0.64.2 (10114574)' },
    getAlbum: { status: 'ok', album: { id: 'al1', name: 'Blue', artist: 'Joni', artistId: 'ar1', year: 1971, songCount: 2, coverArt: 'al-al1',
      song: [{ id: 's1', title: 'All I Want', artist: 'Joni', album: 'Blue', albumId: 'al1', track: 1, duration: 212, suffix: 'FLAC', bitRate: 900, starred: '2024-01-01' },
             { id: 's2', title: 'My Old Man', artist: 'Joni', album: 'Blue', track: 2, duration: 213, suffix: 'mp3' }] } },
    getAlbumList2: { status: 'ok', albumList2: { album: Array.from({ length: 60 }, (_, i) => ({ id: `a${i}`, name: `A${i}` })) } },
    getArtists: { status: 'ok', artists: { index: [{ name: 'J', artist: { id: 'ar1', name: 'Joni', albumCount: 1 } }, { name: 'K', artist: [] }] } },
    getStarred2: { status: 'ok', starred2: { song: [{ id: 's1', title: 'All I Want' }] } },
    star: { status: 'failed', error: { code: 40, message: 'Wrong username or password' } },
  };
  const fake = async (url: string) => {
    seen.push(url);
    const method = new URL(url).pathname.split('/').pop()!;
    return new Response(JSON.stringify({ 'subsonic-response': answers[method] ?? { status: 'failed', error: { code: 70, message: 'not found' } } }), { headers: { 'content-type': 'application/json' } });
  };
  const sub = new Subsonic({ server: 'https://m.example', user: 'me', token: 't0k', salt: 's4lt' }, fake as never);
  check('subsonic: ping names the server', (await sub.ping()) === 'Navidrome 0.64.2');
  const q = new URL(seen[0]).searchParams;
  check('subsonic: token auth, json, client name, no password', seen[0].startsWith('https://m.example/rest/ping?') && q.get('u') === 'me' && q.get('t') === 't0k' && q.get('s') === 's4lt' && q.get('f') === 'json' && q.get('c') === 'skinamp' && !q.has('p'));
  const album = await sub.album('al1');
  const [s1, s2] = album.sections[0].items;
  check('subsonic: album page head', album.head?.kind === 'album' && album.head.title === 'Blue' && album.head.subtitle === 'Joni · 1971' && album.head.coverArt === 'al-al1');
  check('subsonic: album songs', s1.kind === 'song' && s1.suffix === 'flac' && s1.starred === true && s1.duration === 212 && s1.subtitle === 'Joni · Blue' && s2.starred === false && s2.track === 2);
  const list = await sub.albumList('newest', 60);
  check('subsonic: album list pages (next offset when full)', list.sections[0].items.length === 60 && list.next === 120 && new URL(seen[seen.length - 1]).searchParams.get('offset') === '60');
  const artists = await sub.artists();
  check('subsonic: artists by letter (one artist as an object, empty letters dropped)', artists.sections.length === 1 && artists.sections[0].title === 'J' && artists.sections[0].items[0].subtitle === '1 album');
  check('subsonic: starred skips empty sections', (await sub.starred()).sections.map((x) => x.title).join() === 'Songs');
  let msg = '';
  try {
    await sub.setStar('song', 's1', true);
  } catch (err) {
    msg = (err as Error).message;
  }
  check('subsonic: errors carry the server message', msg === 'Wrong username or password');
  const stream = new URL(sub.streamUrl('s1', false));
  const mp3 = new URL(sub.streamUrl('s1', true));
  check('subsonic: stream raw, or transcoded to mp3', stream.searchParams.get('format') === 'raw' && mp3.searchParams.get('format') === 'mp3' && mp3.searchParams.get('id') === 's1');

  // Radio stations, ratings, lyrics.
  answers.getInternetRadioStations = { status: 'ok', internetRadioStations: { internetRadioStation: [
    { id: 'r1', name: 'Jazz FM', streamUrl: 'http://stream.example/jazz', homePageUrl: 'https://jazz.example' },
    { id: 'r2', name: 'Bad', streamUrl: 'rtsp://x/y' }] } };
  const radios = (await sub.radios()).sections[0].items;
  check('subsonic: radio stations (http only)', radios.length === 1 && radios[0].kind === 'radio' && radios[0].title === 'Jazz FM' && radios[0].subtitle === 'stream.example');
  check('subsonic: radio stream lookup', (await sub.radioStream('r1')) === 'http://stream.example/jazz' && (await sub.radioStream('r2')) === null);
  answers.setRating = { status: 'ok' };
  await sub.setRating('s1', 4);
  const rq = new URL(seen[seen.length - 1]).searchParams;
  check('subsonic: setRating', rq.get('id') === 's1' && rq.get('rating') === '4');
  answers.getSong = { status: 'ok', song: { id: 's1', title: 'All I Want', artist: 'Joni', userRating: 3 } };
  check('subsonic: song rating', (await sub.song('s1')).rating === 3);
  answers.getLyricsBySongId = { status: 'ok', lyricsList: { structuredLyrics: [
    { lang: 'xxx', synced: false, line: [{ value: 'plain' }] },
    { lang: 'xxx', synced: true, offset: 500, line: [{ start: 1000, value: 'one' }, { start: 3000, value: 'two' }] }] } };
  const ly = await sub.lyrics('s1');
  check('subsonic: synced lyrics preferred, offset applied', !!ly && ly.synced && ly.lines.length === 2 && ly.lines[0].start === 0.5 && ly.lines[1].text === 'two' && ly.title === 'All I Want');
  delete answers.getLyricsBySongId;
  answers.getLyrics = { status: 'ok', lyrics: { artist: 'Joni', title: 'All I Want', value: 'a\r\nb' } };
  const ly2 = await sub.lyrics('s1');
  check('subsonic: classic getLyrics fallback', !!ly2 && !ly2.synced && ly2.lines.map((l) => l.text).join('|') === 'a|b');
  delete answers.getLyrics;
  check('subsonic: no lyrics → null', (await sub.lyrics('s1')) === null);

  // Editing playlists.
  check('subsonic: playlist owner may edit', playlistItem({ id: 'p', owner: 'Me' }, 'me').editable === true &&
    playlistItem({ id: 'p', owner: 'other' }, 'me').editable === false && playlistItem({ id: 'p', owner: 'me', readonly: true }, 'me').editable === false &&
    playlistItem({ id: 'p' }, 'me').editable === true && playlistItem({ id: 'p', owner: 'me' }).editable === undefined);
  answers.createPlaylist = { status: 'ok', playlist: { id: 'pl9', name: 'Road', owner: 'me', songCount: 2 } };
  const created = await sub.createPlaylist('Road', ['s1', 's2']);
  const cq = new URL(seen[seen.length - 1]).searchParams;
  check('subsonic: createPlaylist with songs', created.id === 'pl9' && created.editable === true && cq.get('name') === 'Road' && cq.getAll('songId').join() === 's1,s2');
  answers.updatePlaylist = { status: 'ok' };
  await sub.updatePlaylist('pl9', { name: 'Trip', add: ['s3'], remove: [0, 2] });
  const uq = new URL(seen[seen.length - 1]).searchParams;
  check('subsonic: updatePlaylist adds and removes', uq.get('playlistId') === 'pl9' && uq.get('name') === 'Trip' && uq.getAll('songIdToAdd').join() === 's3' &&
    uq.getAll('songIndexToRemove').join() === '0,2' && !uq.has('comment') && !uq.has('public'));
  await sub.setPlaylistSongs('pl9', ['s2', 's1']);
  const rq2 = new URL(seen[seen.length - 1]);
  check('subsonic: reorder replaces the songs', rq2.pathname.endsWith('/createPlaylist') && rq2.searchParams.get('playlistId') === 'pl9' && rq2.searchParams.getAll('songId').join() === 's2,s1' && !rq2.searchParams.has('name'));
  // A long song list goes as a form POST.
  const posts: { url: string; method?: string; body?: string }[] = [];
  const postFake = async (url: string, init?: { method?: string; body?: string }) => {
    posts.push({ url, method: init?.method, body: init?.body });
    return new Response(JSON.stringify({ 'subsonic-response': { status: 'ok' } }), { headers: { 'content-type': 'application/json' } });
  };
  const sub2 = new Subsonic({ server: 'https://m.example', user: 'me', token: 't0k', salt: 's4lt' }, postFake as never);
  const many = Array.from({ length: 400 }, (_, i) => `song-id-number-${i}`);
  await sub2.setPlaylistSongs('pl9', many);
  await sub2.setPlaylistSongs('pl9', ['a']);
  check('subsonic: long requests are POSTed as a form, short ones are GETs', posts[0].method === 'POST' && posts[0].url === 'https://m.example/rest/createPlaylist' &&
    new URLSearchParams(posts[0].body).getAll('songId').length === 400 && new URLSearchParams(posts[0].body).get('t') === 't0k' &&
    posts[1].method === undefined && posts[1].url.includes('?'));
  answers.getPlaylists = { status: 'ok', playlists: { playlist: [{ id: 'p1', name: 'Mine', owner: 'me' }, { id: 'p2', name: 'Theirs', owner: 'bob' }] } };
  const pls = (await sub.playlists()).sections[0].items;
  check('subsonic: playlists say which are editable', pls[0].editable === true && pls[1].editable === false);

  // Podcasts.
  answers.getPodcasts = { status: 'ok', podcasts: { channel: [{ id: 'c1', title: 'Talk', coverArt: 'pod-c1', url: 'https://feed.example/rss', description: 'About things',
    episode: [
      { id: 'e1', streamId: 'st1', channelId: 'c1', title: 'Old', publishDate: '2024-01-02T00:00:00Z', status: 'completed', duration: 60, suffix: 'mp3' },
      { id: 'e2', channelId: 'c1', title: 'New', publishDate: '2024-03-05T10:00:00Z', status: 'new' }] }] } };
  answers.getNewestPodcasts = { status: 'ok', newestPodcasts: { episode: [{ id: 'e1', streamId: 'st1', channelId: 'c1', title: 'Old', status: 'completed' }] } };
  const pods = await sub.podcasts();
  check('subsonic: podcasts page (newest episodes, channels)', pods.sections.map((x) => x.title).join() === 'Newest episodes,Podcasts' &&
    pods.sections[0].items[0].artist === 'Talk' && pods.sections[0].items[0].kind === 'episode' && pods.sections[1].items[0].kind === 'podcast' &&
    pods.sections[1].items[0].subtitle === '2 episodes' && pods.sections[1].items[0].homePage === 'https://feed.example/rss');
  const pod = await sub.podcast('c1');
  const [newEp, oldEp] = pod.sections[0].items;
  check('subsonic: podcast episodes newest first, with status', pod.head?.title === 'Talk' && newEp.title === 'New' && newEp.status === 'new' &&
    newEp.subtitle === 'Talk · 5 Mar 2024 · Not downloaded on the server' && newEp.coverArt === 'pod-c1' && oldEp.streamId === 'st1');
  check('navidrome: only downloaded episodes play', ndPlayable(oldEp) && !ndPlayable(newEp) && ndPlayable({ kind: 'song', id: 'x', title: '', subtitle: '' }));
  answers.downloadPodcastEpisode = { status: 'ok' };
  await sub.downloadEpisode('e2');
  check('subsonic: download an episode', new URL(seen[seen.length - 1]).searchParams.get('id') === 'e2');
  // A server without podcasts (Navidrome answers 501 Not Implemented).
  const noPod = async () => new Response('This endpoint is not implemented', { status: 501 });
  const sub3 = new Subsonic({ server: 'https://m.example', user: 'me', token: 't', salt: 's' }, noPod as never);
  check('subsonic: no podcasts on the server → notice', (await sub3.podcasts()).notice === NO_PODCASTS && (await sub3.podcast('c1')).notice === NO_PODCASTS);
}

// ── Winamp modern skins: MAKI bytecode (a hand-assembled script) ──
{
  const bytes: number[] = [];
  const u8 = (v: number) => bytes.push(v & 255);
  const u16 = (v: number) => (u8(v), u8(v >> 8));
  const u32 = (v: number) => (u16(v & 0xffff), u16(v >>> 16));
  const str = (s: string) => (u16(s.length), [...s].forEach((c) => u8(c.charCodeAt(0))));
  // The file stores GUIDs as four u32s, words swapped as makiParser's guidKey undoes.
  const guid = (key: string) => {
    const g = key.match(/^(.{8})(.{4})(.{4})(..)(..)(..)(..)(..)(..)(..)(..)$/)!;
    const raw = g[1] + g[3] + g[2] + g[7] + g[6] + g[5] + g[4] + g[11] + g[10] + g[9] + g[8];
    for (let i = 0; i < 32; i += 8) u32(parseInt(raw.slice(i, i + 8), 16));
  };
  u8(0x46); u8(0x47); u16(0x0403); u32(23);
  u32(1); guid('d6f50f6493fa49b793f1ba66efae3e98'); // System
  const methods = ['onScriptLoaded', 'getToken', 'onSetXuiParam', 'integerToString'];
  u32(methods.length);
  for (const m of methods) (u16(0), u16(0), str(m));
  // Variables: 0 System, 1 NULL, 2 Int 7, 3 Int 2, 4 Float, 5 Int r, 6 String "a,b,c", 7 String ",", 8 Int 1,
  // 9 String result, 10 String param, 11 String value, 12 Int -3, 13 Float 1.5, 14 String "4"
  type V = [type: number, obj: number, a: number, b: number];
  const vars: V[] = [[0, 1, 0, 0], [2, 0, 0, 0], [2, 0, 7, 0], [2, 0, 2, 0], [3, 0, 0, 0], [2, 0, 0, 0], [6, 0, 0, 0], [6, 0, 0, 0], [2, 0, 1, 0],
    [6, 0, 0, 0], [6, 0, 0, 0], [6, 0, 0, 0], [2, 0, 0xfffd, 0xffff], [3, 0, 0, 0x3fc0], [6, 0, 0, 0]];
  u32(vars.length);
  vars.forEach(([t, o, a, b], i) => (u8(t), u8(o), u16(0), u16(a), u16(b), u16(0), u16(0), u8(1), u8(i === 0 ? 1 : 0)));
  const strings: [number, string][] = [[6, 'a,b,c'], [7, ','], [14, '4']];
  u32(strings.length);
  for (const [v, sv] of strings) (u32(v), str(sv));
  const code: number[] = [];
  const op = (o: number, arg?: number, extra: number[] = []) => {
    code.push(o);
    if (arg != null) for (let k = 0; k < 4; k++) code.push((arg >>> (8 * k)) & 255);
    code.push(...extra);
  };
  const protect = (n: number) => [n & 255, 0, 0xff, 0xff];
  // onScriptLoaded: f = 7 / 2; r = 7 / 2; result = getToken("a,b,c", ",", 1)
  const onLoaded = code.length;
  op(1, 4); op(1, 2); op(1, 3); op(0x43); op(0x30); op(2);
  op(1, 5); op(1, 2); op(1, 3); op(0x43); op(0x30); op(2);
  op(1, 9); op(1, 0); op(1, 8); op(1, 7); op(1, 6); op(0x18, 1, protect(3)); op(0x30); op(2);
  op(1, 1); op(0x21);
  // onSetXuiParam(param, value): calls integerToString(-3) through 0x70, returns value + param.
  const onXui = code.length;
  op(3, 10); op(3, 11);
  op(1, 0); op(1, 12); op(0x70, 3, [1]); op(2);
  op(1, 11); op(1, 10); op(0x40); op(0x21);
  u32(2);
  u32(0); u32(0); u32(onLoaded);
  u32(0); u32(2); u32(onXui);
  u32(code.length);
  bytes.push(...code);

  const script = parseMaki(new Uint8Array(bytes));
  check('maki: header, methods, variables, strings, bindings', script.version === 23 && script.methods.map((m) => m.name).join() === 'onscriptloaded,gettoken,onsetxuiparam,integertostring' &&
    script.variables[6].init === 'a,b,c' && script.variables[12].init === -3 && script.variables[13].init === 1.5 && script.variables[0].system && script.bindings.length === 2);
  check('maki: System GUID resolves', classByName('System') != null && script.classes[0] === 'd6f50f6493fa49b793f1ba66efae3e98');
  const calls: string[] = [];
  const host: MakiHost = {
    call(_obj, name, args) {
      calls.push(`${name}(${args.join('|')})`);
      if (name === 'gettoken') return String(args[0]).split(String(args[1]))[Number(args[2])] ?? '';
      if (name === 'integertostring') return String(args[0]);
      return undefined;
    },
    create: () => null,
    destroy() {},
    warn: (m) => calls.push(`warn ${m}`),
  };
  const inst = new ScriptInstance(script, host, 'test');
  const sys = {};
  inst.vars[0].v = sys;
  inst.dispatch(sys, 'onscriptloaded', []);
  check('maki: division gives a float, an Int keeps the whole part', inst.vars[4].v === 3.5 && inst.vars[5].v === 3);
  check('maki: call pops its arguments in order (stack protection read)', inst.vars[9].v === 'b' && calls[0] === 'gettoken(a,b,c|,|1)');
  const r = inst.dispatch(sys, 'onsetxuiparam', ['content', 'grp']);
  check('maki: event arguments, a 0x70 call, string +, return value', r === 'grpcontent' && calls[1] === 'integertostring(-3)');
  check('maki: events on other objects are ignored', inst.dispatch({}, 'onscriptloaded', []) === undefined && calls.length === 2);
}

// ---- modern skins: playlist moves, regions ----
{
  const { moveBlock } = await import('../src/skin-runtimes/wal/order');
  check('wal: moving one row down one place', moveBlock(3, new Set([0]), 1).join() === '1,0,2');
  check('wal: moving a split selection up keeps the others in order', moveBlock(5, new Set([2, 4]), -1).join() === '0,2,1,4,3');
  // The region module reads the runtime's config through ctx: a stub window is enough.
  (globalThis as unknown as { window: unknown }).window = { WAL: { bitmaps: {}, fonts: {}, colors: {}, scripts: {}, root: [], name: '', about: '' }, skinamp: {} };
  const { Region } = await import('../src/skin-runtimes/wal/region');
  const r = new Region();
  r.m_addrect(0, 0, 10, 10);
  r.m_subrect(2, 2, 8, 8);
  check('wal region: a rectangle minus its middle', r.contains(1, 1) && !r.contains(5, 5) && r.contains(9, 9) && !r.contains(10, 10));
  r.m_offset(5, 0);
  check('wal region: offset', r.contains(6, 1) && !r.contains(1, 1) && r.m_getboundingboxx() === 5 && r.m_getboundingboxw() === 10);
  const add = new Region();
  add.m_addrect(20, 0, 22, 2);
  r.m_add(add);
  check('wal region: union reaches both, bounding box spans them', r.contains(21, 1) && r.m_getboundingboxw() === 17);
  const s = new Region();
  s.m_addrect(0, 0, 2, 2);
  s.m_stretch(2);
  check('wal region: stretch', s.contains(3, 3) && !s.contains(4, 4) && s.m_getboundingboxh() === 4);
  const img = { width: 2, height: 1, data: new Uint8ClampedArray([200, 0, 0, 255, 10, 10, 10, 255]) } as unknown as ImageData;
  const v = new Region().fromValues(img, 100, false);
  const rev = new Region().fromValues(img, 100, true);
  check('wal region: from a map (bright pixels; reversed: dark ones)', v.contains(0, 0) && !v.contains(1, 0) && !rev.contains(0, 0) && rev.contains(1, 0));
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
