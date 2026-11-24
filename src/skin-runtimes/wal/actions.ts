// The actions XML can attach to buttons (action="PLAY", param="…"), and the player commands
// behind them and behind sliders (action="SEEK" / "VOLUME" / "EQ_BAND"…).
import { sk, state, warnOnce } from './ctx';
import type { GuiObj } from './gui';
import { containers } from './windows';

const PL = '{45f3f7c1-a6f3-4ee6-a15e-125e92fc3f8d}';
const ML = '{6b0edf80-c9a5-11d3-9f26-00c04f39ffc6}';
const VIDEO = '{f0816d7b-fffc-4343-80f2-e8199aa15cc3}';
const AVS = '{0000000a-000c-0010-ff7b-01014263450c}';
/** Winamp's names for its windows → their component GUIDs. */
const ALIASES: Record<string, string> = { pl: PL, playlist: PL, pledit: PL, ml: ML, library: ML, video: VIDEO, vid: VIDEO, avs: AVS, vis: AVS };
const norm = (s: string) => String(s).trim().toLowerCase().replace(/^guid:/, '');

/** A container by id, by the component (GUID) it holds, or by Winamp's name for that component. */
export function findContainer(id: string): ReturnType<typeof containers.find> {
  const want = norm(id);
  const guid = ALIASES[want] ?? want;
  return (
    containers.find((c) => c.id.toLowerCase() === want) ??
    containers.find((c) => norm(c.node.a.component ?? '') === guid) ??
    containers.find((c) => ALIASES[c.id.toLowerCase()] === guid) ??
    (want === 'eq' || want === 'equalizer' ? containers.find((c) => /^(eq|equalizer)$/i.test(c.id)) : undefined)
  );
}

/** The container holding Winamp's video window, if the skin has one. */
export const videoContainer = () => findContainer(VIDEO);

const s = () => state();
const p = sk.player;

export function seekBy(sec: number): void {
  const st = s();
  if (st) p.seek(Math.max(0, Math.min(st.duration || 0, st.position + sec)));
}

/** Runs an XML action. `target` names the object or container it applies to, if any. */
export function runAction(action: string, param: string, target: string, from: GuiObj | null): void {
  // "SWITCH;shade": the parameter (and target) can ride along in the action itself.
  if (action.includes(';')) {
    const [a0, p0, t0] = action.split(';');
    action = a0;
    param ||= p0 ?? '';
    target ||= t0 ?? '';
  }
  const a = action.trim().toUpperCase();
  const st = s();
  const lay = from?.layout();
  switch (a) {
    case 'PLAY': p.play(); break;
    case 'PAUSE': st?.playState === 'paused' ? p.play() : p.pause(); break;
    case 'PLAYPAUSE': case 'PLAY_PAUSE': p.toggle(); break;
    case 'STOP': p.stop(); break;
    case 'PREV': p.previous(); break;
    case 'NEXT': p.next(); break;
    case 'EJECT': case 'OPEN': case 'OPENFILE': p.openFiles(); break;
    case 'REWIND5S': case 'REWIND_5S': case 'REW5S': seekBy(-5); break;
    case 'FFWD5S': case 'FFWD_5S': case 'FWD5S': seekBy(5); break;
    case 'VOLUME_UP': if (st) p.setVolume(Math.min(1, st.volume + 0.05)); break;
    case 'VOLUME_DOWN': if (st) p.setVolume(Math.max(0, st.volume - 0.05)); break;
    case 'MUTE': if (st) p.setMuted(!st.muted); break;
    case 'EQ_TOGGLE': case 'TOGGLE_EQ': if (st) p.setEqEnabled(!st.eq.enabled); break;
    case 'EQ_RESET': case 'EQ_ZERO': for (let i = 0; i < 10; i++) p.setEqGain(i, 0); break;
    case 'EQ_TOP': for (let i = 0; i < 10; i++) p.setEqGain(i, 14); break;
    case 'EQ_BOTTOM': for (let i = 0; i < 10; i++) p.setEqGain(i, -14); break;
    case 'EQ_AUTO': break;
    case 'TOGGLE_SHUFFLE': case 'SHUFFLE': if (st) p.setShuffle(!st.shuffle); break;
    case 'TOGGLE_REPEAT': case 'REPEAT': if (st) p.setRepeat(!st.repeat); break;
    case 'CLOSE': {
      const c = target ? findContainer(target) : lay?.container;
      c?.hide();
      break;
    }
    case 'MINIMIZE': sk.window.minimize(); break;
    case 'SWITCH': {
      // param: the layout to switch to (in the target container, else this one).
      const c = target ? findContainer(target) : lay?.container;
      c?.switchTo(param);
      break;
    }
    case 'TOGGLE': {
      const c = findContainer(param);
      if (c) c.toggle();
      else warnOnce(`TOGGLE: no window "${param}" in this skin`);
      break;
    }
    case 'TOGGLE_PL': case 'PL': findContainer('pl')?.toggle(); break;
    case 'TOGGLE_ML': findContainer('ml')?.toggle(); break;
    case 'TOGGLE_VIDEO': findContainer('video')?.toggle(); break;
    case 'TOGGLE_EQWND': findContainer('eq')?.toggle(); break;
    case 'MENU': case 'SYSMENU': case 'CONTROLMENU': case 'MAIN_MENU': case 'WA5_MENU': case 'PREFS': case 'OPTIONS':
    case 'WA5:PREFS': case 'TRACKMENU': case 'TRACKINFO': case 'PE_MISC': case 'PE_LIST': case 'PE_LISTOFLISTS': case 'PE_SEL':
    case 'VIS_MENU': case 'VID_MISC':
      sk.window.menu();
      break;
    case 'PE_ADD': p.openFiles(); break;
    case 'PE_REM': break;
    case 'VID_FS': case 'VIS_FS': sk.video.setFullscreen(!st?.fullscreen); break;
    case 'VID_1X': case 'VID_2X': case 'VID_TV': case 'VIS_NEXT': case 'VIS_PREV': case 'VIS_CFG':
    case 'CB_PREV': case 'CB_NEXT': case 'CB_PREVPAGE': case 'CB_NEXTPAGE': case 'SWITCHTO':
      break;
    case 'PL_ADD': case 'PL_ADDFILES': p.openFiles(); break;
    case 'PL_ADDDIR': sk.playlist.addFolder(); break;
    case 'PL_CLEAR': case 'PL_REMOVEALL': sk.playlist.clear(); break;
    case 'PL_LOAD': sk.playlist.load(); break;
    case 'PL_SAVE': sk.playlist.save(); break;
    case 'VIDEO_FULLSCREEN': case 'FULLSCREEN': sk.video.setFullscreen(!st?.fullscreen); break;
    case 'ABOUT': alertAbout(); break;
    case 'NONE': case '': break;
    default:
      if (/MENUHOTKEY_/.test(a)) sk.window.menu();
      else if (/^COLORTHEMES_/.test(a)) colorThemeAction(a, param);
      else warnOnce(`action ${action} is not supported`);
  }
}

/** Set by the colour-theme module (COLORTHEMES_NEXT / _PREVIOUS / _SWITCH). */
export let colorThemeAction: (action: string, param: string) => void = () => {};
export function setColorThemeAction(fn: typeof colorThemeAction): void {
  colorThemeAction = fn;
}

function alertAbout(): void {
  console.info(window.WAL.about);
}
