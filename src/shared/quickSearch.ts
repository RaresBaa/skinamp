// Ctrl+K: matching the player's playlist against what was typed (main/quickSearch.ts).
import type { QuickResult, Track } from './api';

const words = (s: string) => s.toLowerCase().normalize('NFKD').replace(/\p{Mn}/gu, '').split(/\s+/).filter(Boolean);

/** Playlist entries matching every word of the query (title, artist, album or file name). */
export function matchPlaylist(tracks: Track[], query: string, max = 30): QuickResult[] {
  const q = words(query);
  if (!q.length) return [];
  const out: QuickResult[] = [];
  tracks.forEach((t, index) => {
    if (out.length >= max) return;
    const hay = words([t.title, t.artist, t.album, t.fileName].join(' ')).join(' ');
    if (q.every((w) => hay.includes(w))) out.push({ source: 'playlist', index, title: t.title || t.fileName, subtitle: [t.artist, t.album].filter(Boolean).join(' • '), duration: t.duration });
  });
  return out;
}
