// The YouTube Music panel's data source in the player's own page (WMP skins): window.api.ytm.lib.
import type { LibrarySource } from '../../skin-sdk/libraryPanel';
import { ytmVideoId } from '../../shared/ytmusic';
import type { PlayerCore } from './player';
import { currentServices } from './services';

export function rendererLibrarySource(core: PlayerCore): LibrarySource {
  return {
    call: ((method: string, ...args: unknown[]) => window.api.ytm.lib(method, ...args)) as LibrarySource['call'],
    nowPlaying: () => {
      const id = ytmVideoId(core.current?.url ?? '');
      return id ? { videoId: id, position: core.position } : null;
    },
    enabled: () => currentServices().ytMusic,
  };
}
