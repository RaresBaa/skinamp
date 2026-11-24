// Stand-in for the skinamp SDK (src/skin-sdk/sdk.ts) used by tests/harness/skinpage.mjs: a fake
// player that applies the commands it receives and records them in window.__commands.
// The page's query string picks the start state: ?state=playing|paused|stopped&tracks=N&video=1&cover=1&albums=1
(() => {
  const q = new URLSearchParams(location.search);
  const n = Number(q.get('tracks') ?? 3);
  const playlist = Array.from({ length: n }, (_, i) => ({
    url: `file:///music/track${i + 1}.mp3`,
    title: ['Harness Tone', 'Second Song With a Rather Long Title That Scrolls', 'Third'][i % 3] + (i >= 3 ? ` ${i + 1}` : ''),
    artist: ['Test Artist', 'Another Band', ''][i % 3],
    // albums=1: tracks 1-3 share an album, 4-5 another, the rest have none (VLC playtree nodes).
    album: q.has('albums') ? (i < 3 ? 'First Album' : i < 5 ? 'Second Album' : '') : '',
    duration: 200 + i * 17,
  }));
  const playState = q.get('state') ?? 'stopped';
  const COVER =
    'data:image/svg+xml,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#c63"/><circle cx="32" cy="32" r="20" fill="#fc6"/></svg>');
  const state = {
    playState,
    position: playState === 'stopped' ? 0 : 63,
    duration: n ? playlist[0].duration : 0,
    volume: 0.7,
    muted: false,
    balance: 0,
    shuffle: false,
    repeat: false,
    repeatOne: false,
    rate: 1,
    track: n && playState !== 'stopped' ? { ...playlist[0], album: 'Album', cover: q.has('cover') ? COVER : undefined } : null,
    playlist,
    index: n && playState !== 'stopped' ? 0 : -1,
    eq: { enabled: false, gains: [0, 3, 6, 3, 0, -3, -6, -3, 0, 3], preamp: 0 },
    video: q.has('video') ? { width: 640, height: 360 } : null,
    videoFit: 'contain',
    fullscreen: false,
    audioTracks: [],
    audioTrack: 0,
    subtitleTracks: [],
    subtitleTrack: -1,
  };
  // ?storage=<json>: what skinamp.storage starts with.
  if (q.has('storage')) sessionStorage.setItem('stub-storage', q.get('storage'));
  const listeners = new Map();
  const emit = () => {
    const snap = structuredClone(state);
    for (const set of listeners.values()) for (const cb of set) cb(snap);
  };
  const commands = (window.__commands = []);
  const setTrack = (i) => {
    state.index = i;
    state.track = { ...playlist[i], album: 'Album' };
    state.duration = playlist[i].duration;
    state.position = 0;
  };
  const cmd = (name, ...args) => {
    commands.push([name, ...args]);
    switch (name) {
      case 'play': if (!state.track && playlist.length) setTrack(0); state.playState = 'playing'; break;
      case 'pause': state.playState = 'paused'; break;
      case 'stop': state.playState = 'stopped'; state.position = 0; break;
      case 'next': if (playlist.length) setTrack((state.index + 1) % playlist.length); break;
      case 'previous': if (playlist.length) setTrack(Math.max(0, state.index - 1)); break;
      case 'playIndex': setTrack(args[0]); state.playState = 'playing'; break;
      case 'seek': state.position = args[0]; break;
      case 'setVolume': state.volume = args[0]; break;
      case 'setMuted': state.muted = args[0]; break;
      case 'setShuffle': state.shuffle = args[0]; break;
      case 'setRepeat': state.repeat = args[0]; break;
      case 'setRepeatOne': state.repeatOne = args[0]; break;
      case 'setRate': state.rate = args[0]; break;
      case 'setEqGain': state.eq.gains[args[0]] = args[1]; break;
      case 'setEqEnabled': state.eq.enabled = args[0]; break;
      case 'setEqPreamp': state.eq.preamp = args[0]; break;
      case 'setFullscreen': state.fullscreen = args[0]; break;
      case 'removeTracks': for (const i of [...args[0]].sort((a, b) => b - a)) playlist.splice(i, 1); break;
      case 'reorderPlaylist': { const old = [...playlist]; args[0].forEach((from, k) => (playlist[k] = old[from])); break; }
      case 'setSize': document.title = `size ${args[0]}x${args[1]}`; break;
    }
    emit();
  };
  window.skinamp = Object.freeze({
    version: 1,
    get state() { return structuredClone(state); },
    on(event, cb) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(cb);
      queueMicrotask(() => cb(structuredClone(state)));
      return () => listeners.get(event).delete(cb);
    },
    player: Object.fromEntries(
      ['play', 'pause', 'toggle', 'stop', 'next', 'previous', 'seek', 'setVolume', 'setMuted', 'setShuffle', 'setRepeat', 'setRepeatOne', 'setRate', 'playIndex', 'openFiles', 'setEqGain', 'setEqEnabled', 'setEqPreamp', 'setBalance'].map((k) => [k, (...a) => cmd(k, ...a)]),
    ),
    playlist: {
      remove: (i) => cmd('removeTracks', i), reorder: (o) => cmd('reorderPlaylist', o), clear: () => cmd('clearPlaylist'),
      addFolder: () => cmd('addFolder'), addUrl: (u) => cmd('addUrl', u), load: () => cmd('loadPlaylist'), save: () => cmd('savePlaylist'),
    },
    video: {
      setFullscreen: (on) => cmd('setFullscreen', on),
      toggleFullscreen: () => cmd('setFullscreen', !state.fullscreen),
      setFit: (f) => cmd('setVideoFit', f),
      setAudioTrack: (i) => cmd('setAudioTrack', i),
      setSubtitleTrack: (i) => cmd('setSubtitleTrack', i),
    },
    window: {
      setSize: (w, h) => cmd('setSize', w, h),
      moveTo: (x, y) => cmd('moveWindow', x, y),
      moveBy: (x, y) => cmd('moveWindowBy', x, y),
      close: () => cmd('close'),
      minimize: () => cmd('minimize'),
      menu: () => commands.push(['menu']),
      startDrag: () => commands.push(['startDrag']),
    },
    // Kept in the page's sessionStorage, so a reload (?keep) sees what the skin saved.
    storage: {
      get: (k) => { try { return JSON.parse(sessionStorage.getItem('stub-storage') ?? '{}')[k] ?? null; } catch { return null; } },
      set: (k, v) => { const d = JSON.parse(sessionStorage.getItem('stub-storage') ?? '{}'); d[k] = String(v); sessionStorage.setItem('stub-storage', JSON.stringify(d)); commands.push(['storageSet', k, String(v)]); },
      remove: (k) => { const d = JSON.parse(sessionStorage.getItem('stub-storage') ?? '{}'); delete d[k]; sessionStorage.setItem('stub-storage', JSON.stringify(d)); commands.push(['storageRemove', k]); },
      keys: () => Object.keys(JSON.parse(sessionStorage.getItem('stub-storage') ?? '{}')),
    },
    // Synthetic frames, so visualizers show something in screenshots.
    milkdrop: { next: () => commands.push(['milkdropNext']), previous: () => commands.push(['milkdropPrevious']), setRandom: (on) => commands.push(['milkdropRandom', !!on]) },
    spectrum: (n, cb) => { const t = setInterval(() => cb(Array.from({ length: n }, (_, i) => 0.9 - (0.7 * i) / n)), 50); return () => clearInterval(t); },
    waveform: (n, cb) => { const t = setInterval(() => cb(Array.from({ length: n }, (_, i) => 0.7 * Math.sin((i / n) * Math.PI * 4))), 50); return () => clearInterval(t); },
    formatTime: (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`,
  });
})();
