// Playlist files and folders, shared by the context menu and the skins' commands.
import type { PlayerCore } from './player';

/** Adds the media in a folder the user picks (recursively). */
export async function addFolder(core: PlayerCore): Promise<number> {
  const tracks = await window.api.openFolder();
  core.add(tracks, false);
  return tracks.length;
}

/** Replaces the playlist with a playlist file the user picks. Null if cancelled. */
export async function loadPlaylistFile(core: PlayerCore): Promise<number | null> {
  const tracks = await window.api.loadPlaylist();
  if (!tracks) return null;
  if (!tracks.length) return 0;
  const playing = core.state === 'playing' || core.state === 'buffering';
  core.clear();
  core.add(tracks, playing);
  return tracks.length;
}

/** Saves the playlist to a file the user names. Null if cancelled. */
export async function savePlaylistFile(core: PlayerCore): Promise<{ path: string; count: number } | null> {
  return window.api.savePlaylist(
    core.playlist.map((t) => ({ url: t.url, title: t.title, artist: t.artist, duration: t.duration })),
  );
}
