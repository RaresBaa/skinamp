// The Ctrl+K quick search box: the player's playlist, YouTube Music and Navidrome, searched as you type.
// Enter plays the selected hit, Shift+Enter queues it, Esc closes. Results are set as text.
import type { QuickResult, QuickSearchApi, ServiceSettings } from '../shared/api';

declare global {
  interface Window {
    qs: QuickSearchApi;
  }
}

const qs = window.qs;
const input = document.getElementById('q') as HTMLInputElement;
const list = document.getElementById('results') as HTMLUListElement;

let services: ServiceSettings = { ytMusic: true, navidrome: true };
let local: QuickResult[] = [];
let remote: QuickResult[] = [];
let remoteState: 'idle' | 'loading' | 'error' = 'idle';
let server: QuickResult[] = [];
let serverState: 'idle' | 'loading' | 'error' = 'idle';
let serverError = '';
let sel = 0;
let token = 0;
let timer = 0;

const fmt = (sec: number) => (sec ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '');
const hits = () => [...local, ...remote, ...server];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function hitRow(r: QuickResult, i: number): HTMLLIElement {
  const li = el('li', `hit${i === sel ? ' sel' : ''}`);
  li.setAttribute('role', 'option');
  li.setAttribute('aria-selected', String(i === sel));
  let art: HTMLElement;
  if (r.thumbnail) {
    const img = el('img', 'art');
    img.src = r.thumbnail;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    art = img;
  } else {
    art = el('div', 'art', r.source === 'youtube' ? '▶' : '♪');
  }
  const text = el('div', 'text');
  text.append(el('div', 't', r.title), el('div', 's', r.subtitle));
  li.append(art, text, el('div', 'd', fmt(r.duration)));
  li.onmousemove = () => {
    if (sel !== i) select(i);
  };
  li.onclick = (e) => qs.choose(r, e.shiftKey);
  return li;
}

function draw(): void {
  const q = input.value.trim();
  const out: HTMLElement[] = [];
  if (!q) {
    out.push(el('li', 'note', `Type to search ${places()}.`));
    list.replaceChildren(...out);
    return;
  }
  let i = 0;
  if (local.length) {
    out.push(el('h3', '', 'In the playlist'));
    for (const r of local) out.push(hitRow(r, i++));
  }
  if (services.ytMusic) {
    out.push(el('h3', '', 'YouTube Music'));
    if (remote.length) for (const r of remote) out.push(hitRow(r, i++));
    else out.push(el('li', 'note', remoteState === 'loading' ? 'Searching…' : remoteState === 'error' ? 'Could not reach YouTube Music' : 'No songs found'));
  }
  if (services.navidrome) {
    out.push(el('h3', '', 'Navidrome'));
    if (server.length) for (const r of server) out.push(hitRow(r, i++));
    else out.push(el('li', 'note', serverState === 'loading' ? 'Searching…' : serverState === 'error' ? serverError || 'Could not reach the server' : 'No songs found'));
  }
  if (!services.ytMusic && !services.navidrome && !local.length) {
    out.push(el('li', 'note', 'Nothing in the playlist matches'));
  }
  list.replaceChildren(...out);
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}

/** "the playlist, YouTube Music and Navidrome". */
function places(): string {
  const p = ['the playlist', ...(services.ytMusic ? ['YouTube Music'] : []), ...(services.navidrome ? ['Navidrome'] : [])];
  return p.length > 1 ? `${p.slice(0, -1).join(', ')} and ${p[p.length - 1]}` : p[0];
}

function select(i: number): void {
  const n = hits().length;
  if (!n) return;
  sel = (i + n) % n;
  draw();
}

async function search(): Promise<void> {
  const q = input.value.trim();
  const my = ++token;
  sel = 0;
  remote = [];
  server = [];
  if (!q) {
    local = [];
    remoteState = serverState = 'idle';
    return draw();
  }
  local = await qs.playlist(q).catch(() => []);
  if (my !== token) return;
  remoteState = services.ytMusic ? 'loading' : 'idle';
  serverState = services.navidrome ? 'loading' : 'idle';
  draw();
  if (!services.ytMusic && !services.navidrome) return;
  // A little later: the services are asked once typing pauses.
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (services.ytMusic) {
      qs.youtube(q).then(
        (r) => {
          if (my !== token) return;
          remote = r;
          remoteState = 'idle';
          draw();
        },
        () => {
          if (my !== token) return;
          remoteState = 'error';
          draw();
        },
      );
    }
    if (services.navidrome) {
      qs.navidrome(q).then(
        (r) => {
          if (my !== token) return;
          server = r;
          serverState = 'idle';
          draw();
        },
        (err) => {
          if (my !== token) return;
          serverState = 'error';
          serverError = String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
          draw();
        },
      );
    }
  }, 250);
}

input.addEventListener('input', () => void search());
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    select(sel + (e.key === 'ArrowDown' ? 1 : -1));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const r = hits()[sel];
    if (r) qs.choose(r, e.shiftKey);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    if (input.value) {
      input.value = '';
      void search();
    } else {
      qs.close();
    }
  }
});

function reset(): void {
  input.value = '';
  local = remote = server = [];
  sel = 0;
  token++;
  void qs.services().then((s) => {
    if (s) services = s;
    input.placeholder = `Search ${places()}`;
    draw();
  });
  input.focus();
}

qs.onReset(reset);
reset();
