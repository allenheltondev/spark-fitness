/** What must survive the trip to Spotify and back. It holds no token, and is gone after one use. */
interface Pending {
  subject: string;
  state: string;
  verifier: string;
}

const KEY = 'spark:spotify-pending';
/** Registered with Spotify, so it cannot follow the app's own routes. */
export const RETURN_PATH = '/settings';
export const MUSIC_PATH = '/settings/music';

let returned: { state: string | null; code: string | null } | undefined;

/** Takes Spotify's answer out of the address before anything else reads or keeps it. Call before rendering. */
export function captureReturn(): void {
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  if (pathname !== RETURN_PATH || !params.has('state') || !(params.has('code') || params.has('error'))) return;
  returned = { state: params.get('state'), code: params.get('code') };
  window.history.replaceState(null, '', MUSIC_PATH);
}

export function savePending(pending: Pending): void {
  returned = undefined;
  sessionStorage.setItem(KEY, JSON.stringify(pending));
}

export function clearPending(): void {
  returned = undefined;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage is blocked, so nothing was kept.
  }
}

/** Works once, and only for the athlete and the request that began it. */
export function takeReturn(subject: string): 'none' | 'denied' | 'failed' | { code: string; verifier: string } {
  const answer = returned;
  let pending: Pending | undefined;
  try {
    pending = (JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Pending | null) ?? undefined;
  } catch {
    // The same as never having asked.
  }
  clearPending();
  if (!answer || !pending || pending.subject !== subject) return 'none';
  if (pending.state !== answer.state) return 'failed';
  return answer.code ? { code: answer.code, verifier: pending.verifier } : 'denied';
}
