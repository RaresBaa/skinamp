// Tells the Navidrome server what the player plays: "now playing" when a Navidrome song starts,
// and a scrobble once it has played for half its length or 4 minutes (Last.fm's rule; songs
// under 30 seconds don't count). Seeking doesn't count as listening: only playing time adds up.
// While the Navidrome window shows lyrics, it also reports the position (for synced lyrics).
import type { NdPlayerApi } from '../../shared/api';
import { ndSongId } from '../../shared/navidrome';
import type { PlayerCore } from './player';

export function installNdScrobbler(player: PlayerCore, api: NdPlayerApi): void {
  let track: unknown = null;
  let announced = '';
  let played = 0;
  let sent = false;
  let last = performance.now();
  let lastPos = 0;
  let watching = false;
  let lastSent = 0;
  api.onWatchPosition((on) => {
    watching = on;
    lastSent = 0;
    if (on) tick();
  });

  const tick = () => {
    const now = performance.now();
    const t = player.current;
    const pos = player.position;
    // A new track, or the same one started over (repeat).
    if (t !== track || (sent && pos + 5 < lastPos && pos < 5)) {
      track = t;
      played = 0;
      sent = false;
    }
    const playing = player.state === 'playing';
    // Time events come several times a second while playing; a long gap is a pause or a stall.
    if (playing) played += Math.min(now - last, 1000) / 1000;
    last = now;
    lastPos = pos;
    const id = t ? ndSongId(t.url) : null;
    if (watching && id && (now - lastSent > 200 || !playing)) {
      lastSent = now;
      api.position(id, pos);
    }
    const want = playing ? (id ?? '') : announced;
    if (want !== announced) {
      announced = want;
      api.scrobble(want, false);
    }
    if (!id || sent) return;
    const d = player.duration || t!.duration;
    if (d >= 30 && played >= Math.min(240, d / 2)) {
      sent = true;
      api.scrobble(id, true);
    }
  };
  player.on('time', tick);
  player.on('state', tick);
  player.on('track', tick);
}
