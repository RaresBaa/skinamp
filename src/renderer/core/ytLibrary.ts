// The YouTube Music panel's data source in the player's own page (WMP skins): window.api.ytm.lib.
import type { LibrarySource } from '../../skin-sdk/libraryPanel';
import { ytmVideoId } from '../../shared/ytmusic';
import { ndSongId } from '../../shared/navidrome';
import type { PlayerCore } from './player';
import { currentServices } from './services';

export function rendererLibrarySource(core: PlayerCore): LibrarySource {
  return {
    call: ((method: string, ...args: unknown[]) =>
      method.startsWith('nd.') ? window.api.nd.lib(method.slice(3), ...args) : window.api.ytm.lib(method, ...args)) as LibrarySource['call'],
    nowPlaying: () => {
      const url = core.current?.url ?? '';
      const id = ytmVideoId(url);
      if (id) return { videoId: id, position: core.position };
      const nd = ndSongId(url);
      return nd ? { videoId: `nd:${nd}`, position: core.position } : null;
    },
    enabled: () => currentServices().ytMusic,
    ndEnabled: () => currentServices().navidrome,
  };
}
