// The Ctrl+K quick search box: the player's playlist and YouTube Music, searched as you type.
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
let sel = 0;
let token = 0;
let timer = 0;

const fmt = (sec: number) => (sec ? `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}` : '');
const hits = () => [...local, ...remote];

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
    art = el('div', 'art', r.source === 'playlist' ? '♪' : '▶');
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
    out.push(el('li', 'note', services.ytMusic ? 'Type to search the playlist and YouTube Music.' : 'Type to search the playlist.'));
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
  } else if (!local.length) {
    out.push(el('li', 'note', 'Nothing in the playlist matches'));
  }
  list.replaceChildren(...out);
  list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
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
  if (!q) {
    local = [];
    remoteState = 'idle';
    return draw();
  }
  local = await qs.playlist(q).catch(() => []);
  if (my !== token) return;
  remoteState = services.ytMusic ? 'loading' : 'idle';
  draw();
  if (!services.ytMusic) return;
  // A little later: YouTube Music is asked once typing pauses.
  clearTimeout(timer);
  timer = window.setTimeout(async () => {
    try {
      const r = await qs.youtube(q);
      if (my !== token) return;
      remote = r;
      remoteState = 'idle';
    } catch {
      if (my !== token) return;
      remoteState = 'error';
    }
    draw();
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
  local = remote = [];
  sel = 0;
  token++;
  void qs.services().then((s) => {
    if (s) services = s;
    input.placeholder = services.ytMusic ? 'Search the playlist and YouTube Music' : 'Search the playlist';
    draw();
  });
  input.focus();
}

qs.onReset(reset);
reset();
