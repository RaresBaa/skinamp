// The YouTube Music session: one persistent partition shared by the sign-in window, the
// hidden player page and the API client, so signing in once covers all three.
import { session } from 'electron';
import { InnerTube, YTM_ORIGIN } from './innertube';

export const YTM_PARTITION = 'persist:ytmusic';

let configured = false;
let consent: Promise<void> = Promise.resolve();

/**
 * YouTube's cookie notice, answered "Reject all" up front: SOCS=CAI is the cookie that choice
 * sets (no personalised ads, no tracking cookies beyond the essential ones). An answer already
 * in the session (the user's own, in the sign-in window) is kept.
 */
async function refuseCookieNotice(ses: Electron.Session): Promise<void> {
  try {
    if ((await ses.cookies.get({ url: 'https://www.youtube.com', name: 'SOCS' })).length) return;
    await ses.cookies.set({
      url: 'https://www.youtube.com',
      domain: '.youtube.com',
      path: '/',
      name: 'SOCS',
      value: 'CAI',
      secure: true,
      sameSite: 'lax',
      expirationDate: Math.floor(Date.now() / 1000) + 390 * 24 * 3600,
    });
  } catch (err) {
    console.warn('[ytmusic] could not set the cookie-notice answer', err);
  }
}

/** Resolves once the session holds the cookie notice's answer (load pages after it). */
export function consentAnswered(): Promise<void> {
  ytSession();
  return consent;
}

/** A plain Chrome user agent: Google refuses sign-in from browsers that say "Electron". */
export function chromeUserAgent(): string {
  const os =
    process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : process.platform === 'win32'
        ? 'Windows NT 10.0; Win64; x64'
        : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
}

export function ytSession(): Electron.Session {
  const ses = session.fromPartition(YTM_PARTITION);
  if (!configured) {
    configured = true;
    ses.setUserAgent(chromeUserAgent());
    // YouTube's pages never need the camera, notifications, location and the like.
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    consent = refuseCookieNotice(ses);
  }
  return ses;
}

let client: InnerTube | null = null;

export function innerTube(): InnerTube {
  if (client) return client;
  const ses = ytSession();
  client = new InnerTube({
    fetch: (url, init) => ses.fetch(url, { ...init, credentials: 'include' } as RequestInit),
    cookie: async (name) => {
      const found = await ses.cookies.get({ url: YTM_ORIGIN, name });
      return found[0]?.value;
    },
  });
  return client;
}

/** Signed in = the session holds YouTube's API cookie. */
export async function hasSignInCookie(): Promise<boolean> {
  const ses = ytSession();
  const c = await ses.cookies.get({ url: YTM_ORIGIN });
  return c.some((x) => x.name === 'SAPISID' || x.name === '__Secure-3PAPISID');
}

export async function signOut(): Promise<void> {
  const ses = ytSession();
  await ses.clearStorageData();
  await ses.clearCache();
  // (That cleared the cookie notice's answer too.)
  consent = refuseCookieNotice(ses);
}

const IMAGE_HOSTS = /^https:\/\/([\w-]+\.)*(googleusercontent\.com|ytimg\.com|ggpht\.com)\//;
const covers = new Map<string, string>();

/** A thumbnail as a data: URL (the player and skins can't load remote images). */
export async function coverDataUrl(url: string): Promise<string | null> {
  if (!IMAGE_HOSTS.test(url)) return null;
  const hit = covers.get(url);
  if (hit) return hit;
  try {
    const res = await ytSession().fetch(url);
    if (!res.ok) return null;
    const type = res.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
    if (!type.startsWith('image/')) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > 2 * 1024 * 1024) return null;
    const data = `data:${type};base64,${bytes.toString('base64')}`;
    covers.set(url, data);
    if (covers.size > 64) covers.delete(covers.keys().next().value!);
    return data;
  } catch {
    return null;
  }
}
