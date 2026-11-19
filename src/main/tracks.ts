import { basename, extname } from 'node:path';
import type { Track } from '../shared/api';
import { isMediaPath, registerMedia } from './mediaProtocol';

/** Registers files with the media protocol and reads their tags. */
export async function tracksFromPaths(paths: string[]): Promise<Track[]> {
  const mm = await import('music-metadata');
  const tracks: Track[] = [];
  for (const path of paths) {
    if (!isMediaPath(path)) continue;
    const fileName = basename(path);
    const track: Track = {
      url: registerMedia(path),
      title: basename(path, extname(path)),
      artist: '',
      album: '',
      duration: 0,
      fileName,
    };
    try {
      const meta = await mm.parseFile(path, { duration: false, skipCovers: false });
      const c = meta.common;
      if (c.title) track.title = c.title;
      track.artist = c.artist ?? c.albumartist ?? '';
      track.album = c.album ?? '';
      track.duration = meta.format.duration ?? 0;
      const pic = c.picture?.[0];
      if (pic && pic.data.length < 4_000_000) {
        track.cover = `data:${pic.format};base64,${Buffer.from(pic.data).toString('base64')}`;
      }
    } catch {
      // Untagged or unreadable tags: keep filename-based info.
    }
    tracks.push(track);
  }
  return tracks;
}
