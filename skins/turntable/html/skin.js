'use strict';
// Looked up once: the units' elements later move into the documents of their own windows.
const byId = new Map([...document.querySelectorAll('[id]')].map((el) => [el.id, el]));
const $ = (id) => byId.get(id);
const { player, formatTime } = skinamp;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const approach = (v, to, step) => v + clamp(to - v, -step, step);
const DEG = Math.PI / 180;

let S = null;
skinamp.on('state', (s) => (S = s));
const playing = () => !!S && (S.playState === 'playing' || S.playState === 'buffering');

// ── geometry, in deck coordinates ──
const C = { x: 195, y: 185 }; // platter centre
const P = { x: 440, y: 80 }; // tonearm pivot
const L = 255; // pivot → stylus
const R_OUT = 134; // first groove
const R_IN = 58; // run-out
const D = Math.hypot(C.x - P.x, C.y - P.y);
const A_C = Math.atan2(C.y - P.y, C.x - P.x) / DEG;
const A_REST = 90;
const angleForRadius = (r) => A_C - Math.acos(clamp((D * D + L * L - r * r) / (2 * D * L), -1, 1)) / DEG;
const radiusForAngle = (a) => Math.sqrt(D * D + L * L - 2 * D * L * Math.cos((A_C - a) * DEG));
const angleForFrac = (f) => angleForRadius(R_OUT - clamp(f, 0, 1) * (R_OUT - R_IN));
const A_IN = angleForRadius(R_IN);
const A_OUT = angleForRadius(R_OUT);

// 33⅓ rpm in degrees per second; 45 rpm is the player's rate 1.35.
const RPM33 = 200;
const RATE45 = 1.35;
const PITCH_MAX = 0.08;
const baseOf = (rate) => (Math.abs(rate / RATE45 - 1) <= PITCH_MAX + 0.001 ? RATE45 : 1);
const curRate = () => (S && S.rate) || 1;

const deck = $('deck');
const deckPoint = (e) => {
  const r = deck.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};

/** Mouse drag inside one document: move(ev) on every move, up(ev) once. */
function track(e, move, up) {
  const doc = e.target.ownerDocument;
  e.preventDefault();
  const mv = (ev) => move(ev);
  const done = (ev) => {
    doc.removeEventListener('mousemove', mv, true);
    doc.removeEventListener('mouseup', done, true);
    if (up) up(ev);
  };
  doc.addEventListener('mousemove', mv, true);
  doc.addEventListener('mouseup', done, true);
}

// ── track info: the label and the display ──
skinamp.on('track', (s) => {
  const t = s.track;
  $('labelTitle').textContent = t ? t.title : 'Drop music here';
  $('labelArtist').textContent = t ? t.artist || '' : '';
  $('labelArt').style.backgroundImage = t && t.cover ? `url("${t.cover}")` : '';
  $('label').classList.toggle('cover', !!(t && t.cover));
  renderTitle();
  renderPlaylist();
});
skinamp.on('playlist', () => renderTitle());
let lastTitle = '';
function renderTitle() {
  const t = S && S.track;
  const n = S && S.playlist ? S.playlist.length : 0;
  const text = t ? `${n > 1 ? String(S.index + 1).padStart(2, '0') + ' ' : ''}${[t.artist, t.title].filter(Boolean).join(' — ')}` : 'NO DISC';
  if (text === lastTitle) return;
  lastTitle = text;
  setMarquee($('vfdTitle'), text);
}
function setMarquee(span, text) {
  span.textContent = text;
  const box = span.parentElement;
  box.classList.remove('scroll');
  requestAnimationFrame(() => {
    if (span.scrollWidth > box.clientWidth) {
      box.style.setProperty('--dur', `${Math.max(6, text.length / 4)}s`);
      box.classList.add('scroll');
    }
  });
}

// ── display ──
let showRemaining = false;
$('vfd').addEventListener('click', () => {
  showRemaining = !showRemaining;
  renderTime();
});
function renderTime() {
  if (!S) return;
  const st = S.playState;
  $('vfdState').textContent = st === 'playing' ? '▶' : st === 'buffering' ? '…' : st === 'paused' ? '❚❚' : '■';
  const known = S.duration > 0 && isFinite(S.duration);
  const pos = S.track ? S.position : NaN;
  $('vfdTime').textContent = !S.track
    ? '--:--'
    : showRemaining && known
      ? `-${formatTime(S.duration - pos)}`
      : `${formatTime(pos)}${known ? ' / ' + formatTime(S.duration) : ''}`;
  const base = baseOf(curRate());
  const pitch = curRate() / base - 1;
  const pct = Math.round(pitch * 1000) / 10;
  $('vfdRate').textContent = `${base === 1 ? '33' : '45'}${pct ? (pct > 0 ? ' +' : ' ') + pct.toFixed(1) + '%' : ''}`;
}
skinamp.on('time', renderTime);

// ── play state ──
skinamp.on('playstate', (s) => {
  const on = playing();
  $('start').classList.toggle('on', on);
  $('cue').classList.toggle('up', s.playState === 'paused');
  renderTime();
});
$('start').onclick = () => player.toggle();
$('stop').onclick = () => player.stop();
$('prev').onclick = () => player.previous();
$('next').onclick = () => player.next();
$('open').onclick = () => player.openFiles();
$('cue').onclick = () => player.toggle();
$('min').onclick = () => skinamp.window.minimize();
$('close').onclick = () => {
  document.body.classList.add('closing');
  setTimeout(() => skinamp.window.close(), 380);
};

// ── speed and pitch ──
function setRate(base, pitch) {
  player.setRate(clamp(base * (1 + clamp(pitch, -PITCH_MAX, PITCH_MAX)), 0.25, 4));
}
$('s33').onclick = () => setRate(1, curRate() / baseOf(curRate()) - 1);
$('s45').onclick = () => setRate(RATE45, curRate() / baseOf(curRate()) - 1);
const PITCH_TRAVEL = 46; // px from centre to either end
function renderRate() {
  const base = baseOf(curRate());
  const pitch = curRate() / base - 1;
  $('s33').classList.toggle('on', base === 1);
  $('s45').classList.toggle('on', base !== 1);
  $('pitchCap').style.transform = `translateY(${(-clamp(pitch, -PITCH_MAX, PITCH_MAX) / PITCH_MAX) * PITCH_TRAVEL}px)`;
  $('pitchLed').classList.toggle('on', Math.abs(pitch) < 0.0005);
  $('labelRpm').textContent = base === 1 ? '33⅓ RPM' : '45 RPM';
  renderTime();
}
skinamp.on('mode', renderRate);
function pitchFromY(clientY) {
  const r = $('pitch').getBoundingClientRect();
  let p = (-(clientY - (r.top + r.height / 2)) / PITCH_TRAVEL) * PITCH_MAX;
  if (Math.abs(p) < 0.004) p = 0; // the centre detent
  return clamp(p, -PITCH_MAX, PITCH_MAX);
}
$('pitch').addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const base = baseOf(curRate());
  const capY = $('pitchCap').getBoundingClientRect();
  // Grabbing the cap keeps it under the mouse; clicking the scale jumps there.
  const grab = e.clientY >= capY.top && e.clientY <= capY.bottom ? e.clientY - (capY.top + capY.height / 2) : 0;
  setRate(base, pitchFromY(e.clientY - grab));
  track(e, (ev) => setRate(base, pitchFromY(ev.clientY - grab)));
});
$('pitch').addEventListener('dblclick', () => setRate(baseOf(curRate()), 0));
$('pitch').addEventListener('wheel', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const base = baseOf(curRate());
  setRate(base, Math.round((curRate() / base - 1 + (e.deltaY < 0 ? 0.001 : -0.001)) * 1000) / 1000);
});

// ── volume and balance knobs ──
const knobAngle = (f) => -135 + 270 * f;
skinamp.on('volume', (s) => {
  $('volKnob').style.transform = `rotate(${knobAngle(s.volume)}deg)`;
  $('volKnob').classList.toggle('muted', s.muted);
  $('balKnob').style.transform = `rotate(${s.balance * 135}deg)`;
});
function knobDrag(el, get, set, axis) {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const v0 = get();
    const x0 = e.clientX;
    const y0 = e.clientY;
    track(e, (ev) => set(v0 + (axis === 'x' ? ev.clientX - x0 : y0 - ev.clientY) / 140));
  });
}
knobDrag($('vol'), () => (S ? S.volume : 1), (v) => player.setVolume(clamp(v, 0, 1)));
$('vol').addEventListener('dblclick', () => S && player.setMuted(!S.muted));
knobDrag($('bal'), () => (S ? S.balance : 0), (v) => player.setBalance(Math.abs(v) < 0.04 ? 0 : clamp(v, -1, 1)), 'x');
$('bal').addEventListener('dblclick', () => player.setBalance(0));
$('bal').addEventListener('wheel', (e) => {
  e.preventDefault();
  if (S) player.setBalance(clamp(Math.round((S.balance + (e.deltaY < 0 ? 0.05 : -0.05)) * 20) / 20, -1, 1));
});
deck.addEventListener('wheel', (e) => {
  if (S) player.setVolume(clamp(S.volume + (e.deltaY < 0 ? 0.04 : -0.04), 0, 1));
});

// ── the platter ──
let platterAngle = 0;
let platterV = 0; // deg/s
let scratch = null;
const strobeAngles = [0, 0, 0];
const STROBE_ROWS = [0.033, 0, -0.033];

const recordEl = $('record');
const angleAt = (pt) => Math.atan2(pt.y - C.y, pt.x - C.x) / DEG;
recordEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  let prev = angleAt(deckPoint(e));
  scratch = { turned: 0, position: S ? S.position : 0 };
  recordEl.classList.add('scratching');
  track(
    e,
    (ev) => {
      const a = angleAt(deckPoint(ev));
      let d = a - prev;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      prev = a;
      if (Math.abs(d) > 90) return; // through the spindle: no direction to follow
      scratch.turned += d;
      platterAngle += d;
    },
    () => {
      recordEl.classList.remove('scratching');
      const s = scratch;
      scratch = null;
      if (!S || !S.track || Math.abs(s.turned) < 4) return;
      // The record turns at 33⅓ rpm × rate, so one turn is 1.8 s at normal speed.
      const t = s.position + s.turned / (RPM33 * curRate());
      player.seek(clamp(t, 0, S.duration > 0 && isFinite(S.duration) ? S.duration - 0.5 : Infinity));
    },
  );
});

// ── the tonearm ──
const armEl = $('arm');
const armSvg = armEl.querySelector('.arm-svg');
const arm = { a: A_REST, lift: 0 };
let armDrag = null;
let armHold = null; // where a dropped needle stays until the player catches up
let pendingFrac = null; // a needle dropped while stopped: seek there once the track has a length

function trackFrac() {
  if (!S || !S.track) return 0;
  if (S.duration > 0 && isFinite(S.duration)) return S.position / S.duration;
  return (S.position % 1800) / 1800; // streams: half an hour per side
}
function armTarget(now) {
  if (armHold && now < armHold.until) return { a: armHold.a, lift: 0 };
  armHold = null;
  if (!S || !S.track || S.playState === 'stopped' || S.playState === 'ended') return { a: A_REST, lift: 0 };
  return { a: angleForFrac(trackFrac()), lift: S.playState === 'paused' ? 1 : 0 };
}
function startArmDrag(e) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const p0 = deckPoint(e);
  const m0 = Math.atan2(p0.y - P.y, p0.x - P.x) / DEG;
  const a0 = arm.a;
  armDrag = { a: a0 };
  document.body.classList.add('arm-drag');
  track(
    e,
    (ev) => {
      const p = deckPoint(ev);
      armDrag.a = clamp(a0 + Math.atan2(p.y - P.y, p.x - P.x) / DEG - m0, A_REST, A_IN + 2);
    },
    () => {
      document.body.classList.remove('arm-drag');
      const a = armDrag.a;
      armDrag = null;
      dropNeedle(a);
    },
  );
}
$('armHead').addEventListener('mousedown', startArmDrag);
$('armTube').addEventListener('mousedown', startArmDrag);
function dropNeedle(a) {
  const r = radiusForAngle(a);
  if (r > R_OUT + 10) {
    // Back on (or near) the rest: stop.
    if (a < A_OUT - 6) return player.stop();
    a = A_OUT;
  }
  const frac = clamp((R_OUT - Math.min(r, R_OUT)) / (R_OUT - R_IN), 0, 1);
  armHold = { a: angleForFrac(frac), until: performance.now() + 900 };
  if (!S || !S.track || S.playState === 'stopped' || S.playState === 'ended') {
    pendingFrac = frac;
    player.play();
    return;
  }
  if (S.duration > 0 && isFinite(S.duration)) player.seek(frac * S.duration);
  if (S.playState === 'paused') player.play();
}
skinamp.on('time', (s) => {
  if (pendingFrac !== null && s.duration > 0 && isFinite(s.duration)) {
    if (pendingFrac > 0.002) player.seek(pendingFrac * s.duration);
    pendingFrac = null;
  }
});

// ── every frame: platter, strobe, tonearm, visualizer ──
const spinEl = $('spin');
const strobeEls = [0, 1, 2].map((i) => $(`strobe${i}`));
let lastFrame = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;

  if (scratch) platterV = 0;
  else {
    const target = playing() ? RPM33 * curRate() : 0;
    // Direct drive: up to speed in under a second, a slower coast down.
    platterV = approach(platterV, target, (target > platterV ? 320 : 170) * dt);
    platterAngle += platterV * dt;
  }
  platterAngle %= 360;
  spinEl.style.transform = `rotate(${platterAngle}deg)`;

  // Under the mains-locked lamp, a row of dots stands still when the platter turns at its
  // nominal speed, and drifts by the difference otherwise.
  const base = RPM33 * baseOf(curRate());
  for (let i = 0; i < 3; i++) {
    const nominal = base * (1 + STROBE_ROWS[i]);
    const drift = platterV - nominal * Math.round(platterV / nominal);
    strobeAngles[i] = (strobeAngles[i] + drift * dt) % 360;
    strobeEls[i].style.transform = `rotate(${strobeAngles[i]}deg)`;
  }

  // The arm lifts before it travels and lowers when it gets there.
  if (armDrag) {
    arm.a = armDrag.a;
    arm.lift = approach(arm.lift, 1, dt * 5);
  } else {
    const t = armTarget(now);
    if (Math.abs(t.a - arm.a) > 0.6) {
      arm.lift = approach(arm.lift, 1, dt * 4);
      if (arm.lift > 0.8) arm.a = approach(arm.a, t.a, dt * 45);
    } else {
      arm.a += (t.a - arm.a) * Math.min(1, dt * 6);
      arm.lift = approach(arm.lift, t.lift, dt * 2.5);
    }
  }
  const rot = arm.a - 90;
  armEl.style.transform = `rotate(${rot}deg) scale(${1 + arm.lift * 0.03})`;
  // The light is fixed, so the shadow's offset is turned back by the arm's rotation.
  const ox = 3 + arm.lift * 9;
  const oy = 5 + arm.lift * 11;
  const c = Math.cos(-rot * DEG);
  const sn = Math.sin(-rot * DEG);
  armSvg.style.filter = `drop-shadow(${(ox * c - oy * sn).toFixed(1)}px ${(ox * sn + oy * c).toFixed(1)}px ${(2 + arm.lift * 4).toFixed(1)}px rgba(0,0,0,${(0.55 - arm.lift * 0.2).toFixed(2)}))`;

  drawVis(dt);
}
requestAnimationFrame(frame);

// ── keys (every window) ──
function onKey(e) {
  const t = e.target;
  if (t && t.closest && t.closest('input, textarea, .lib-holder')) return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.code === 'Space') player.toggle();
  else if (e.key === 'ArrowLeft' && S) player.seek(Math.max(0, S.position - 5));
  else if (e.key === 'ArrowRight' && S) player.seek(S.position + 5);
  else if (e.key === 'ArrowUp' && S) player.setVolume(clamp(S.volume + 0.05, 0, 1));
  else if (e.key === 'ArrowDown' && S) player.setVolume(clamp(S.volume - 0.05, 0, 1));
  else return;
  e.preventDefault();
}
document.addEventListener('keydown', onKey);

// ══════════════════════ the separate units ══════════════════════

const MAIN = { pad: 12, w: 560, h: 408 }; // the deck inside the main window
const UNITS = {
  eq: { w: 470, h: 188, title: 'Equalizer' },
  vis: { w: 470, h: 280, title: 'Visualizer' },
  pl: { w: 470, h: 300, title: 'Playlist' },
  vid: { w: 480, h: 330, title: 'Video' },
  lib: { w: 470, h: 480, title: 'YouTube Music' },
};
for (const [name, u] of Object.entries(UNITS)) {
  u.name = name;
  u.el = $(`unit-${name}`);
  u.win = null;
  u.at = null;
  u.el.querySelector('.unit-x').onclick = () => closeUnit(name);
  u.el.querySelector('.unit-bar').addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    dragUnit(e, u);
  });
}
const parking = $('parking');
let layout = { open: [], rel: {} };
let autoVideo = false;

let mainMoved = null; // [x, y, time]: screenX / screenY lag behind our own moves for a moment
function mainAt() {
  if (mainMoved && performance.now() - mainMoved[2] < 1500) return [mainMoved[0], mainMoved[1]];
  return [window.screenX, window.screenY];
}
const deckRect = () => {
  const [x, y] = mainAt();
  return { x: x + MAIN.pad, y: y + MAIN.pad, w: MAIN.w, h: MAIN.h };
};
const unitRect = (u) => ({ x: u.at[0], y: u.at[1], w: u.w, h: u.h });
const openUnits = () => Object.values(UNITS).filter((u) => u.win && !u.win.closed);
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function saveLayout() {
  const [mx, my] = mainAt();
  layout.open = openUnits().map((u) => u.name);
  for (const u of openUnits()) layout.rel[u.name] = [u.at[0] - mx, u.at[1] - my];
  skinamp.storage.set('layout', JSON.stringify(layout));
}

/** Where a unit opens: where it was, else right of the deck, under the other units, below the deck… */
function placeFor(u) {
  const [mx, my] = mainAt();
  const rel = layout.rel[u.name];
  if (rel) return [mx + rel[0], my + rel[1]];
  const scr = window.screen;
  const area = { x: scr.availLeft || 0, y: scr.availTop || 0, w: scr.availWidth || 1e5, h: scr.availHeight || 1e5 };
  const d = deckRect();
  const units = openUnits().map(unitRect);
  const taken = [d, ...units];
  const spots = [
    [d.x + d.w, d.y],
    ...units.map((r) => [r.x, r.y + r.h]),
    [d.x, d.y + d.h],
    ...units.map((r) => [r.x + r.w, r.y]),
    [d.x - u.w, d.y],
    [d.x, d.y - u.h],
  ];
  const fits = ([x, y], onScreen) => {
    const r = { x, y, w: u.w, h: u.h };
    if (taken.some((t) => overlaps(t, r))) return false;
    return !onScreen || (x >= area.x && y >= area.y && x + u.w <= area.x + area.w && y + u.h <= area.y + area.h);
  };
  return spots.find((p) => fits(p, true)) || spots.find((p) => fits(p, false)) || [d.x + d.w, d.y];
}

function openUnit(name) {
  const u = UNITS[name];
  if (u.win && !u.win.closed) return u.win;
  const [x, y] = placeFor(u);
  const w = skinamp.window.open(name, { x, y, width: u.w, height: u.h }, `Turntable · ${u.title}`);
  if (!w) return fallback(name);
  u.win = w;
  u.at = [x, y];
  w.document.body.append(u.el);
  w.document.addEventListener('keydown', onKey);
  w.addEventListener('pagehide', () => {
    if (u.win !== w) return;
    // The player also closes these windows when the skin unloads; the layout should still
    // reopen them then, and this skin's script is gone before the delayed save runs.
    unitClosed(u, false);
    setTimeout(saveLayout, 500);
  });
  // The copied stylesheet loads in the new window first; render once it applies.
  let tries = 0;
  const ready = () => {
    if (u.win !== w) return;
    if (w.getComputedStyle(u.el).position !== 'fixed' && ++tries < 60) return void setTimeout(ready, 16);
    unitOpened(u);
  };
  ready();
  refreshToggles();
  saveLayout();
  return w;
}
function closeUnit(name) {
  const u = UNITS[name];
  if (!u.win) return;
  unitClosed(u);
  skinamp.window.closeWindow(name);
}
function unitClosed(u, save = true) {
  if (u.name === 'lib' && libPanel) {
    libPanel.destroy();
    libPanel = null;
  }
  if (u.name === 'vid') autoVideo = false;
  parking.append(u.el);
  u.win = null;
  refreshToggles();
  if (save) saveLayout();
}
const toggleUnit = (name) => (UNITS[name].win && !UNITS[name].win.closed ? closeUnit(name) : openUnit(name));
/** Without windows of its own, the player's plain windows stand in. */
function fallback(name) {
  if (name === 'vid') skinamp.video.toggleWindow();
  else if (name === 'vis') skinamp.milkdrop.toggleWindow();
  else if (name === 'lib') skinamp.library.openWindow();
  return null;
}
function refreshToggles() {
  for (const b of document.querySelectorAll('.tog[data-win]')) {
    const u = UNITS[b.dataset.win];
    b.classList.toggle('on', !!(u.win && !u.win.closed));
  }
}
for (const b of document.querySelectorAll('.tog[data-win]')) {
  b.onclick = () => {
    if (b.dataset.win === 'vid') autoVideo = false;
    toggleUnit(b.dataset.win);
  };
}

// Snap a dragged unit's edges to the deck, the other units and the screen.
const SNAP = 10;
function snap(u, x, y) {
  const others = [deckRect(), ...openUnits().filter((o) => o !== u).map(unitRect)];
  const scr = window.screen;
  if (scr.availWidth) others.push({ x: scr.availLeft || 0, y: scr.availTop || 0, w: scr.availWidth, h: scr.availHeight, inner: true });
  let bx = null;
  let by = null;
  for (const o of others) {
    const nearY = y < o.y + o.h + SNAP && o.y < y + u.h + SNAP;
    const nearX = x < o.x + o.w + SNAP && o.x < x + u.w + SNAP;
    const xs = o.inner ? [o.x, o.x + o.w - u.w] : [o.x + o.w, o.x - u.w, o.x, o.x + o.w - u.w];
    const ys = o.inner ? [o.y, o.y + o.h - u.h] : [o.y + o.h, o.y - u.h, o.y, o.y + o.h - u.h];
    if (nearY || o.inner) for (const cx of xs) if (Math.abs(cx - x) < SNAP && (bx === null || Math.abs(cx - x) < Math.abs(bx - x))) bx = cx;
    if (nearX || o.inner) for (const cy of ys) if (Math.abs(cy - y) < SNAP && (by === null || Math.abs(cy - y) < Math.abs(by - y))) by = cy;
  }
  return [bx ?? x, by ?? y];
}
function dragUnit(e, u) {
  skinamp.window.startDrag(e, (x, y) => {
    u.at = snap(u, x, y);
    skinamp.window.setBounds(u.name, u.at[0], u.at[1], u.w, u.h);
  });
  e.target.ownerDocument.addEventListener('mouseup', saveLayout, { once: true, capture: true });
}

// Units touching the deck, or touching one that does, move with it.
const touching = (a, b) =>
  ((Math.abs(a.x + a.w - b.x) <= 1 || Math.abs(b.x + b.w - a.x) <= 1) && a.y < b.y + b.h && b.y < a.y + a.h) ||
  ((Math.abs(a.y + a.h - b.y) <= 1 || Math.abs(b.y + b.h - a.y) <= 1) && a.x < b.x + b.w && b.x < a.x + a.w);
function dockedUnits() {
  const group = [deckRect()];
  const rest = openUnits();
  const docked = [];
  for (let found = true; found; ) {
    found = false;
    for (let i = rest.length - 1; i >= 0; i--) {
      const r = unitRect(rest[i]);
      if (group.some((g) => touching(g, r))) {
        group.push(r);
        docked.push(rest.splice(i, 1)[0]);
        found = true;
      }
    }
  }
  return docked;
}
deck.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('button, .record, .arm-grab, .vol, .pitch, .vfd')) return;
  const [x0, y0] = mainAt();
  const group = dockedUnits().map((u) => [u, u.at[0], u.at[1]]);
  skinamp.window.startDrag(e, (x, y) => {
    skinamp.window.moveTo(x, y);
    mainMoved = [x, y, performance.now()];
    for (const [u, ux, uy] of group) {
      u.at = [ux + x - x0, uy + y - y0];
      skinamp.window.setBounds(u.name, u.at[0], u.at[1], u.w, u.h);
    }
  });
  document.addEventListener('mouseup', () => setTimeout(saveLayout, 50), { once: true, capture: true });
});

// The player's menu and shortcuts open these units instead of its plain windows.
skinamp.video.onToggle(() => {
  autoVideo = false;
  toggleUnit('vid');
});
skinamp.milkdrop.onToggle(() => {
  if (UNITS.vis.win && visMode !== 'milkdrop') setVisMode('milkdrop');
  else {
    if (!UNITS.vis.win) setVisMode('milkdrop');
    toggleUnit('vis');
  }
});
skinamp.library.onToggle(() => {
  if (UNITS.lib.win && libPanel) {
    UNITS.lib.win.focus();
    libPanel.focusSearch();
  } else openUnit('lib');
});

// Restore the layout once storage is readable (from the first state on).
let restored = false;
skinamp.on('state', () => {
  if (restored) return;
  restored = true;
  try {
    const saved = JSON.parse(skinamp.storage.get('layout') || 'null');
    if (saved && saved.rel) layout = { open: saved.open || [], rel: saved.rel };
    const vm = skinamp.storage.get('visMode');
    if (vm) setVisMode(vm, false);
    const vs = skinamp.storage.get('vidSize');
    if (vs !== null && VID_SIZES[Number(vs)]) setVidSize(Number(vs), false);
  } catch {}
  for (const name of layout.open) if (UNITS[name] && name !== 'vid') openUnit(name);
  renderRate();
});

function unitOpened(u) {
  if (u.name === 'pl') renderPlaylist();
  if (u.name === 'eq') renderEq();
  if (u.name === 'vid') renderVideo();
  if (u.name === 'lib') {
    libPanel = skinamp.library.mount($('libHolder'));
    setTimeout(() => libPanel && libPanel.focusSearch(), 60);
  }
}
let libPanel = null;

// ══════════════════════ equalizer ══════════════════════
const BANDS = ['31', '62', '125', '250', '500', '1K', '2K', '4K', '8K', '16K'];
const PRESETS = [
  ['FLAT', [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
  ['ROCK', [5, 3, -3, -5, -2, 2, 5, 7, 7, 7]],
  ['POP', [-1, 3, 5, 6, 4, 0, -1, -1, -1, -1]],
  ['JAZZ', [4, 3, 1, 2, -2, -2, 0, 1, 3, 4]],
  ['CLASSICAL', [0, 0, 0, 0, 0, 0, -4, -4, -4, -6]],
  ['DANCE', [6, 8, 3, 0, 0, -3, -4, -4, 0, 0]],
  ['BASS', [7, 7, 6, 4, 1, -2, -4, -5, -6, -6]],
  ['TREBLE', [-6, -6, -5, -3, 1, 5, 8, 9, 9, 10]],
  ['VOCAL', [-3, -3, -1, 2, 5, 5, 4, 2, 0, -2]],
  ['LOUDNESS', [6, 5, 2, 0, -1, 0, 1, 3, 5, 6]],
];
const EQ_MAX = 14;
const faders = [];
function makeFader(label, cls, get, set) {
  const f = document.createElement('div');
  f.className = `fader ${cls}`;
  f.innerHTML = '<div class="ticks"></div><div class="slot"></div><div class="cap"></div><div class="hz"></div><div class="db"></div>';
  f.querySelector('.hz').textContent = label;
  const cap = f.querySelector('.cap');
  const slot = f.querySelector('.slot');
  const valueAt = (clientY) => {
    const r = slot.getBoundingClientRect();
    const v = (0.5 - (clientY - r.top) / r.height) * 2 * EQ_MAX;
    return Math.abs(v) < 0.6 ? 0 : clamp(Math.round(v * 2) / 2, -EQ_MAX, EQ_MAX);
  };
  f.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const c = cap.getBoundingClientRect();
    const grab = e.clientY >= c.top && e.clientY <= c.bottom ? e.clientY - (c.top + c.height / 2) : 0;
    set(valueAt(e.clientY - grab));
    track(e, (ev) => set(valueAt(ev.clientY - grab)));
  });
  f.addEventListener('dblclick', () => set(0));
  f.addEventListener('wheel', (e) => {
    e.preventDefault();
    set(clamp(get() + (e.deltaY < 0 ? 1 : -1), -EQ_MAX, EQ_MAX));
  });
  faders.push({ el: f, cap, get });
  $('eqFaders').append(f);
}
const eqState = () => (S && S.eq) || { enabled: false, gains: new Array(10).fill(0), preamp: 0 };
makeFader('PRE', 'pre', () => eqState().preamp, (v) => player.setEqPreamp(v));
BANDS.forEach((hz, i) => makeFader(hz, '', () => eqState().gains[i], (v) => player.setEqGain(i, v)));
function presetName(gains) {
  const p = PRESETS.find(([, g]) => g.every((v, i) => Math.abs(v - gains[i]) < 0.01));
  return p ? p[0] : 'CUSTOM';
}
function stepPreset(dir) {
  const cur = PRESETS.findIndex(([n]) => n === presetName(eqState().gains));
  const next = PRESETS[(cur < 0 ? 0 : cur + dir + PRESETS.length) % PRESETS.length];
  next[1].forEach((v, i) => player.setEqGain(i, v));
  if (!eqState().enabled) player.setEqEnabled(true);
}
$('eqPrev').onclick = () => stepPreset(-1);
$('eqNext').onclick = () => stepPreset(1);
$('eqOn').onclick = () => player.setEqEnabled(!eqState().enabled);
function renderEq() {
  const eq = eqState();
  for (const f of faders) {
    const v = f.get();
    // The slot runs from 8px below the top to 26px above the bottom.
    f.cap.style.top = `calc(8px + ${0.5 - v / (2 * EQ_MAX)} * (100% - 34px))`;
    f.el.querySelector('.db').textContent = `${v > 0 ? '+' : ''}${v}`;
  }
  $('eqOn').classList.toggle('on', eq.enabled);
  $('eqPresetName').textContent = presetName(eq.gains);
  drawEqCurve(eq);
}
function drawEqCurve(eq) {
  const cv = $('eqCurve');
  const g = cv.getContext('2d');
  const w = cv.width;
  const h = cv.height;
  g.clearRect(0, 0, w, h);
  g.strokeStyle = 'rgba(116,246,228,0.12)';
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, h / 2 + 0.5);
  g.lineTo(w, h / 2 + 0.5);
  g.stroke();
  const pts = eq.gains.map((v, i) => [4 + (i * (w - 8)) / 9, h / 2 - ((v + eq.preamp / 2) / EQ_MAX) * (h / 2 - 4)]);
  g.strokeStyle = eq.enabled ? '#74f6e4' : 'rgba(116,246,228,0.35)';
  g.shadowColor = '#74f6e4';
  g.shadowBlur = eq.enabled ? 4 : 0;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[Math.max(0, i - 1)];
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[i + 1];
    const [x3, y3] = pts[Math.min(pts.length - 1, i + 2)];
    g.bezierCurveTo(x1 + (x2 - x0) / 6, y1 + (y2 - y0) / 6, x2 - (x3 - x1) / 6, y2 - (y3 - y1) / 6, x2, y2);
  }
  g.stroke();
  g.shadowBlur = 0;
}
skinamp.on('eq', () => UNITS.eq.win && renderEq());

// ══════════════════════ visualizer ══════════════════════
let visMode = 'spectrum';
let scopeClear = true;
const visScreen = $('visScreen');
const modeKeys = [...document.querySelectorAll('[data-mode]')];
function setVisMode(m, save = true) {
  if (!['milkdrop', 'spectrum', 'vu', 'scope'].includes(m)) return;
  visMode = m;
  visScreen.classList.toggle('milkdrop', m === 'milkdrop');
  for (const b of modeKeys) b.classList.toggle('on', b.dataset.mode === m);
  if (save) skinamp.storage.set('visMode', m);
  scopeClear = true;
}
for (const b of modeKeys) b.onclick = () => setVisMode(b.dataset.mode);
setVisMode('spectrum', false);
$('mdPrev').onclick = () => (visMode === 'milkdrop' ? skinamp.milkdrop.previous() : setVisMode('milkdrop'));
$('mdNext').onclick = () => (visMode === 'milkdrop' ? skinamp.milkdrop.next() : setVisMode('milkdrop'));
let mdRandom = true;
$('mdRandom').classList.add('on');
$('mdRandom').onclick = () => {
  mdRandom = !mdRandom;
  skinamp.milkdrop.setRandom(mdRandom);
  $('mdRandom').classList.toggle('on', mdRandom);
};

const SPEC_N = 28;
let spec = new Array(SPEC_N).fill(0);
let wave = new Array(256).fill(0);
let specOff = null;
let waveOff = null;
const peaks = new Array(SPEC_N).fill(0);
const peakHold = new Array(SPEC_N).fill(0);
const meters = { vu: 0, peak: 0 };

function subscribe(on) {
  if (on && !specOff) {
    specOff = skinamp.spectrum(SPEC_N, (b) => (spec = b));
    waveOff = skinamp.waveform(256, (w) => (wave = w));
  } else if (!on && specOff) {
    specOff();
    waveOff();
    specOff = waveOff = null;
  }
}

function drawVis(dt) {
  const open = !!(UNITS.vis.win && !UNITS.vis.win.closed);
  subscribe(open && visMode !== 'milkdrop');
  if (!open || visMode === 'milkdrop') return;
  const cv = $('visCanvas');
  const dpr = UNITS.vis.win.devicePixelRatio || 1;
  const W = Math.round(cv.clientWidth * dpr);
  const H = Math.round(cv.clientHeight * dpr);
  if (!W || !H) return;
  if (cv.width !== W || cv.height !== H) {
    cv.width = W;
    cv.height = H;
    scopeClear = true;
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = W / dpr;
  const h = H / dpr;
  if (visMode === 'spectrum') drawSpectrum(g, w, h, dt);
  else if (visMode === 'vu') drawMeters(g, w, h, dt);
  else drawScope(g, w, h);
}

// A VFD bar display: every segment is printed on the glass, the lit ones glow.
function drawSpectrum(g, w, h, dt) {
  g.clearRect(0, 0, w, h);
  const ROWS = 20;
  const padX = 12;
  const padY = 12;
  const labelH = 12;
  const colW = (w - padX * 2) / SPEC_N;
  const rowH = (h - padY * 2 - labelH) / ROWS;
  for (let i = 0; i < SPEC_N; i++) {
    const v = clamp(spec[i] || 0, 0, 1);
    const lit = Math.round(v * ROWS);
    if (lit >= peaks[i]) {
      peaks[i] = lit;
      peakHold[i] = 0.6;
    } else if ((peakHold[i] -= dt) < 0) peaks[i] = Math.max(0, peaks[i] - dt * 18);
    const x = padX + i * colW + 1.5;
    for (let r = 0; r < ROWS; r++) {
      const y = h - padY - labelH - (r + 1) * rowH + 1;
      const on = r < lit;
      const pk = r === Math.floor(peaks[i]) && peaks[i] > 0.5;
      g.fillStyle = pk ? '#ffb547' : on ? (r >= ROWS - 4 ? '#ffd27a' : '#74f6e4') : 'rgba(116,246,228,0.07)';
      g.shadowColor = pk || r >= ROWS - 4 ? '#ffb547' : '#74f6e4';
      g.shadowBlur = on || pk ? 5 : 0;
      g.fillRect(x, y, colW - 3, rowH - 2);
    }
  }
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(116,246,228,0.55)';
  g.font = `8px ${getComputedStyle(document.body).getPropertyValue('--mono') || 'monospace'}`;
  g.textAlign = 'center';
  const marks = [[0, '20'], [0.25, '100'], [0.5, '500'], [0.75, '2K'], [1, '16K']];
  for (const [f, t] of marks) g.fillText(t, padX + f * (w - padX * 2), h - padY + 2);
}

// Two moving-coil meters on a −20…+3 scale: VU (average, ~300 ms, 0 VU = −12 dBFS RMS) and
// peak (fast up, slow down, 0 dBFS at the top of the scale).
const SCALE_LO = -20;
const SCALE_HI = 3;
const toScale = (db) => clamp((db - SCALE_LO) / (SCALE_HI - SCALE_LO), 0, 1);
const dbfs = (v) => 20 * Math.log10(Math.max(v, 1e-5));
function drawMeters(g, w, h, dt) {
  let sum = 0;
  let pk = 0;
  for (const s of wave) {
    sum += s * s;
    pk = Math.max(pk, Math.abs(s));
  }
  const rms = Math.sqrt(sum / (wave.length || 1));
  meters.vu += (toScale(dbfs(rms) + 12) - meters.vu) * Math.min(1, dt * 7);
  const pkT = toScale(dbfs(pk) + SCALE_HI);
  meters.peak = pkT > meters.peak ? pkT : Math.max(pkT, meters.peak - dt * 0.6);
  g.clearRect(0, 0, w, h);
  const mw = (w - 30) / 2;
  drawMeter(g, 10, 8, mw, h - 16, meters.vu, 'VU');
  drawMeter(g, 20 + mw, 8, mw, h - 16, meters.peak, 'PEAK');
}
function drawMeter(g, x, y, w, h, v, name) {
  const face = g.createLinearGradient(0, y, 0, y + h);
  face.addColorStop(0, '#fbe7b2');
  face.addColorStop(1, '#e9c47a');
  g.fillStyle = face;
  g.beginPath();
  g.roundRect(x, y, w, h, 4);
  g.fill();
  const cx = x + w / 2;
  const cy = y + h * 1.02;
  const R = h * 0.88;
  const a0 = -Math.PI / 2 - 0.58;
  const a1 = -Math.PI / 2 + 0.58;
  const ang = (f) => a0 + (a1 - a0) * f;
  const zero = toScale(0);
  g.lineWidth = 1.2;
  g.strokeStyle = '#2a2117';
  g.beginPath();
  g.arc(cx, cy, R * 0.82, a0, ang(zero));
  g.stroke();
  g.strokeStyle = '#c8331f';
  g.lineWidth = 3;
  g.beginPath();
  g.arc(cx, cy, R * 0.82 + 1, ang(zero), a1);
  g.stroke();
  g.font = `bold ${Math.round(h * 0.075)}px Arial, sans-serif`;
  g.textAlign = 'center';
  for (const db of [-20, -10, -7, -5, -3, -2, -1, 0, 1, 2, 3]) {
    const a = ang(toScale(db));
    const c = Math.cos(a);
    const s = Math.sin(a);
    g.strokeStyle = db > 0 ? '#c8331f' : '#2a2117';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx + c * R * 0.82, cy + s * R * 0.82);
    g.lineTo(cx + c * R * 0.9, cy + s * R * 0.9);
    g.stroke();
    if ([-20, -10, -5, -3, 0, 3].includes(db)) {
      g.fillStyle = db > 0 ? '#c8331f' : '#2a2117';
      g.fillText(db > 0 ? `+${db}` : String(db), cx + c * R * 0.96, cy + s * R * 0.96);
    }
  }
  g.fillStyle = '#2a2117';
  g.font = `bold ${Math.round(h * 0.12)}px Arial, sans-serif`;
  g.fillText(name, cx, y + h * 0.66);
  const a = ang(v);
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.35)';
  g.shadowOffsetX = 2;
  g.shadowOffsetY = 2;
  g.shadowBlur = 2;
  g.strokeStyle = '#1b1612';
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(cx + Math.cos(a) * R * 0.3, cy + Math.sin(a) * R * 0.3);
  g.lineTo(cx + Math.cos(a) * R * 0.95, cy + Math.sin(a) * R * 0.95);
  g.stroke();
  g.restore();
  // the warm lamp and the glass
  const glow = g.createRadialGradient(cx, y + h * 0.3, 0, cx, y + h * 0.3, w * 0.7);
  glow.addColorStop(0, 'rgba(255,240,200,0.25)');
  glow.addColorStop(1, 'rgba(120,60,0,0.25)');
  g.fillStyle = glow;
  g.beginPath();
  g.roundRect(x, y, w, h, 4);
  g.fill();
  g.fillStyle = '#121212';
  g.fillRect(x, y + h - h * 0.16, w, h * 0.16);
}

// A green phosphor trace that fades out.
function drawScope(g, w, h) {
  if (scopeClear) {
    g.fillStyle = '#020806';
    g.fillRect(0, 0, w, h);
    scopeClear = false;
  }
  g.fillStyle = 'rgba(2,8,6,0.35)';
  g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(80,255,140,0.08)';
  g.lineWidth = 1;
  g.beginPath();
  for (let i = 1; i < 10; i++) {
    g.moveTo((i * w) / 10, 0);
    g.lineTo((i * w) / 10, h);
  }
  for (let i = 1; i < 6; i++) {
    g.moveTo(0, (i * h) / 6);
    g.lineTo(w, (i * h) / 6);
  }
  g.stroke();
  g.strokeStyle = '#7dffa8';
  g.shadowColor = '#3dff7a';
  g.shadowBlur = 6;
  g.lineWidth = 1.6;
  g.beginPath();
  wave.forEach((s, i) => {
    const x = (i / (wave.length - 1)) * w;
    const y = h / 2 - s * h * 0.42;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  });
  g.stroke();
  g.shadowBlur = 0;
}

// ══════════════════════ video monitor ══════════════════════
const VID_SIZES = [
  [400, 280],
  [480, 330],
  [640, 436],
  [800, 536],
];
let vidSize = 1;
function setVidSize(i, apply = true) {
  vidSize = i;
  const u = UNITS.vid;
  [u.w, u.h] = VID_SIZES[i];
  if (!apply) return;
  skinamp.storage.set('vidSize', String(i));
  if (u.win) skinamp.window.setBounds('vid', u.at[0], u.at[1], u.w, u.h);
}
$('vidSize').onclick = () => setVidSize((vidSize + 1) % VID_SIZES.length);
const FITS = ['contain', 'cover', 'fill'];
const FIT_NAMES = { contain: 'FIT', cover: 'FILL', fill: 'STRETCH' };
$('vidFit').onclick = () => S && skinamp.video.setFit(FITS[(FITS.indexOf(S.videoFit) + 1) % FITS.length]);
$('vidFs').onclick = () => skinamp.video.setFullscreen(true);
$('vidScreen').addEventListener('dblclick', () => skinamp.video.toggleFullscreen());
$('vidAudio').onclick = () => S && S.audioTracks.length > 1 && skinamp.video.setAudioTrack((S.audioTrack + 1) % S.audioTracks.length);
$('vidSubs').onclick = () => {
  if (!S || !S.subtitleTracks.length) return;
  const next = S.subtitleTrack + 1;
  skinamp.video.setSubtitleTrack(next >= S.subtitleTracks.length ? -1 : next);
};
function renderVideo() {
  if (!S) return;
  $('vidScreen').classList.toggle('live', !!S.video);
  $('vidFit').textContent = FIT_NAMES[S.videoFit] || 'FIT';
  const at = S.audioTracks || [];
  const st = S.subtitleTracks || [];
  $('vidAudio').style.display = at.length > 1 ? '' : 'none';
  $('vidAudio').textContent = `AUDIO ${S.audioTrack + 1}${at[S.audioTrack] && at[S.audioTrack].lang ? ' ' + at[S.audioTrack].lang.toUpperCase() : ''}`;
  $('vidSubs').style.display = st.length ? '' : 'none';
  $('vidSubs').textContent = S.subtitleTrack < 0 ? 'SUBS OFF' : `SUBS ${(st[S.subtitleTrack] && (st[S.subtitleTrack].lang || st[S.subtitleTrack].label)) || S.subtitleTrack + 1}`.toUpperCase();
}
skinamp.on('videostart', () => {
  if (!UNITS.vid.win) {
    autoVideo = true;
    openUnit('vid');
  }
  renderVideo();
});
skinamp.on('videoend', () => {
  if (autoVideo) closeUnit('vid');
  autoVideo = false;
  renderVideo();
});
skinamp.on('videosize', renderVideo);
skinamp.on('tracks', renderVideo);

// ══════════════════════ playlist ══════════════════════
const plList = $('plList');
let selected = new Set();
let anchor = -1;
function renderPlaylist() {
  if (!S || !UNITS.pl.win) return;
  const list = S.playlist || [];
  const total = list.reduce((t, e) => t + (e.duration > 0 && isFinite(e.duration) ? e.duration : 0), 0);
  $('plSum').textContent = list.length ? `${list.length} track${list.length === 1 ? '' : 's'} · ${formatTime(total)}` : '';
  selected = new Set([...selected].filter((i) => i < list.length));
  const scroll = plList.scrollTop;
  plList.replaceChildren();
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'pl-empty';
    empty.textContent = 'Crate empty: drop files here or press +FILE';
    plList.append(empty);
  }
  list.forEach((e, i) => {
    const row = document.createElement('div');
    row.className = `pl-row${i === S.index ? ' cur' : ''}${selected.has(i) ? ' sel' : ''}`;
    row.dataset.i = i;
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = `${i + 1}.`;
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = [e.artist, e.title].filter(Boolean).join(' — ') || e.url;
    const d = document.createElement('span');
    d.className = 'd';
    d.textContent = e.duration > 0 && isFinite(e.duration) ? formatTime(e.duration) : '';
    row.append(n, t, d);
    plList.append(row);
  });
  plList.scrollTop = scroll;
}
skinamp.on('playlist', renderPlaylist);
skinamp.on('mode', (s) => {
  $('plShuffle').classList.toggle('on', s.shuffle);
  $('plRepeat').classList.toggle('on', s.repeat || s.repeatOne);
  $('plRepeat').classList.toggle('blink', s.repeatOne);
  $('plRepeat').lastChild.textContent = s.repeatOne ? 'REP 1' : 'REP';
});
let lastIndex = -1;
skinamp.on('state', (s) => {
  if (s.index !== lastIndex) {
    lastIndex = s.index;
    renderPlaylist();
    const cur = plList.querySelector('.cur');
    if (cur && UNITS.pl.win) cur.scrollIntoView({ block: 'nearest' });
  }
});
const rowOf = (e) => e.target.closest && e.target.closest('.pl-row');
plList.addEventListener('mousedown', (e) => {
  const row = rowOf(e);
  if (!row || e.button !== 0) return;
  const i = Number(row.dataset.i);
  if (e.shiftKey && anchor >= 0) {
    selected = new Set();
    for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) selected.add(k);
  } else if (e.ctrlKey || e.metaKey) {
    selected.has(i) ? selected.delete(i) : selected.add(i);
    anchor = i;
  } else {
    if (!selected.has(i)) selected = new Set([i]);
    anchor = i;
  }
  renderPlaylist();
  plList.focus();
  // Dragging the selection reorders it.
  const y0 = e.clientY;
  let target = null;
  track(
    e,
    (ev) => {
      if (Math.abs(ev.clientY - y0) < 4 && target === null) return;
      for (const r of plList.querySelectorAll('.drop-before, .drop-after')) r.classList.remove('drop-before', 'drop-after');
      const over = ev.target.ownerDocument.elementFromPoint(ev.clientX, ev.clientY);
      const r = over && over.closest && over.closest('.pl-row');
      if (!r) return;
      const box = r.getBoundingClientRect();
      const after = ev.clientY > box.top + box.height / 2;
      r.classList.add(after ? 'drop-after' : 'drop-before');
      target = Number(r.dataset.i) + (after ? 1 : 0);
    },
    () => {
      if (target === null) {
        if (!e.shiftKey && !e.ctrlKey && !e.metaKey) selected = new Set([i]);
        return renderPlaylist();
      }
      const n = S.playlist.length;
      const moving = [...selected].sort((a, b) => a - b);
      const staying = [...Array(n).keys()].filter((k) => !selected.has(k));
      const at = staying.filter((k) => k < target).length;
      const order = [...staying.slice(0, at), ...moving, ...staying.slice(at)];
      selected = new Set(moving.map((_, k) => at + k));
      if (order.some((v, k) => v !== k)) skinamp.playlist.reorder(order);
      else renderPlaylist();
    },
  );
});
plList.addEventListener('dblclick', (e) => {
  const row = rowOf(e);
  if (row) player.playIndex(Number(row.dataset.i));
});
plList.addEventListener('keydown', (e) => {
  if (!S) return;
  const n = S.playlist.length;
  if (e.key === 'Delete' || e.key === 'Backspace') removeSelected();
  else if (e.key === 'Enter' && selected.size) player.playIndex(Math.min(...selected));
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
    const cur = selected.size ? (e.key === 'ArrowDown' ? Math.max(...selected) : Math.min(...selected)) : S.index;
    const k = clamp(cur + (e.key === 'ArrowDown' ? 1 : -1), 0, n - 1);
    selected = new Set([k]);
    anchor = k;
    renderPlaylist();
    const row = plList.querySelector(`[data-i="${k}"]`);
    if (row) row.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
    selected = new Set([...Array(n).keys()]);
    renderPlaylist();
  } else return;
  e.preventDefault();
  e.stopPropagation();
});
function removeSelected() {
  if (!selected.size) return;
  skinamp.playlist.remove([...selected]);
  selected = new Set();
}
$('plAdd').onclick = () => player.openFiles();
$('plFolder').onclick = () => skinamp.playlist.addFolder();
$('plRemove').onclick = removeSelected;
$('plClear').onclick = () => skinamp.playlist.clear();
$('plLoad').onclick = () => skinamp.playlist.load();
$('plSave').onclick = () => skinamp.playlist.save();
$('plShuffle').onclick = () => S && player.setShuffle(!S.shuffle);
$('plRepeat').onclick = () => {
  if (!S) return;
  if (S.repeatOne) {
    player.setRepeatOne(false);
    player.setRepeat(false);
  } else if (S.repeat) player.setRepeatOne(true);
  else player.setRepeat(true);
};
function resizePl(extra) {
  const u = UNITS.pl;
  u.h = 300 + extra;
  if (u.win) skinamp.window.setBounds('pl', u.at[0], u.at[1], u.w, u.h);
}
$('plAddUrl').onclick = () => {
  const row = $('plUrlRow');
  row.hidden = !row.hidden;
  resizePl(row.hidden ? 0 : 28);
  if (!row.hidden) $('plUrl').focus();
};
$('plUrl').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.value.trim()) {
    skinamp.playlist.addUrl(e.target.value.trim());
    e.target.value = '';
  }
  if (e.key === 'Enter' || e.key === 'Escape') {
    $('plUrlRow').hidden = true;
    resizePl(0);
  }
  e.stopPropagation();
});
