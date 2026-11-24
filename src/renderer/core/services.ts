// Which online services are on (right-click → Settings), for parts of the renderer that come and
// go with the skin. One IPC listener for the whole run; skins subscribe and unsubscribe here.
import type { ServiceSettings } from '../../shared/api';

let current: ServiceSettings = { ytMusic: false, navidrome: false };
const subs = new Set<(s: ServiceSettings) => void>();
let started = false;

function start(): void {
  if (started || !window.api?.services) return;
  started = true;
  const set = (s: ServiceSettings) => {
    current = s;
    subs.forEach((cb) => cb(s));
  };
  void window.api.services.get().then(set, () => undefined);
  window.api.services.onChanged(set);
}

export function currentServices(): ServiceSettings {
  start();
  return current;
}

/** Calls `cb` now and on every change; returns the unsubscribe function. */
export function onServices(cb: (s: ServiceSettings) => void): () => void {
  start();
  subs.add(cb);
  cb(current);
  return () => subs.delete(cb);
}
