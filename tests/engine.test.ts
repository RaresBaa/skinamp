import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { decodeText, parseWms, findFirst, type WmsNode } from '../src/renderer/skins/wmp/wmsParser';
import { ScriptHost, com } from '../src/renderer/skins/wmp/script';
import { createPlayerObject } from '../src/renderer/skins/wmp/objectModel';
import { elementScope } from '../src/renderer/skins/wmp/elements';
import { isSkinPackage, readSkinPackage, readText, textFile, writeSkinPackage } from '../src/shared/skinPackage';
import { fromJson, toJson } from '../src/renderer/skins/import/wmz';
import { skinArgOk } from '../src/shared/skinProtocolTypes';
import { parseRc, rcPressed, rcRect } from '../src/renderer/skins/import/kjofolRc';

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

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
