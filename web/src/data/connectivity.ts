/*
 * The app's connection: a single signal, `online = navigator.onLine && !unreachable`, for everything that asks "is
 * there a connection?" (the engine and the router, the claims, the demo's count, retention, writes, the Shell's notice
 * and /demo). writes.ts's `isOffline()` and the session's `online` read it from here.
 *
 * - `navigator.onLine` alone is not enough: on Windows with a virtual adapter, or on a Wi-Fi without internet, it stays
 *   true during an outage (measured; docs/startup-validations.md). So a call that fails with what looks like a network
 *   error (isNetworkFailure, isNetworkError) probes the origin right away (`confirmUnreachable`): if it does not reach
 *   it, the session stays `unreachable` until something proves otherwise; if it does, the failure was not about the
 *   connection (a blocked endpoint, CORS, a missing chunk) and whoever called treats it as one more failure.
 * - It is turned back on by the browser's `online` event, a call that reached the server (`reached`) or the probe.
 *   While it is off the engine sends no calls to the cloud, and on Windows the `online` event does not arrive (onLine
 *   never went to false): the probe is what unblocks it. It requests PROBE_URL without cache, with waits of 15 s, 30 s
 *   and then 60 s.
 */

/** Failures that belong to the network and not the model: browser fetch, Firebase AI, Auth, App Check and Firestore. */
const NETWORK_FAILURE = /Failed to fetch|NetworkError|Load failed|network-request-failed|fetch-network-error|client is offline/i;

/** Whether a failure's `detail` says the call did not reach the server because of the network. */
export function isNetworkFailure(detail: string): boolean {
  return NETWORK_FAILURE.test(detail);
}

/** Whether an error is a network one: Firestore with code `unavailable`, or a message for isNetworkFailure. */
export function isNetworkError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'unavailable' || (typeof message === 'string' && isNetworkFailure(message));
}

/**
 * What the probe requests: Hosting serves it (it is one of its reserved URLs) and the service worker neither has it in
 * the precache nor answers it (its navigation route only takes navigations, and excludes `/__/`), so the response
 * comes from the network. In `vite` dev it answers index.html with 200 (its fallback to the page); a 404 would also
 * count: what matters is that it responded.
 */
export const PROBE_URL = '/__/firebase/init.json';
/** The probe's first wait; each probe that does not reach doubles the next one, up to PROBE_MAX_MS. */
export const PROBE_FIRST_MS = 15_000;
export const PROBE_MAX_MS = 60_000;
/** How long the probe waits for a response: a request that does not finish counts as no connection. */
export const PROBE_TIMEOUT_MS = 10_000;

/** The wait before probe number `attempt` (from 0) of an outage. */
export function probeDelay(attempt: number): number {
  return Math.min(PROBE_FIRST_MS * 2 ** attempt, PROBE_MAX_MS);
}

/** true if PROBE_URL answered anything (any HTTP status); false if the request failed or did not finish in time. */
export async function probeServer(fetcher: typeof fetch = fetch): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetcher(PROBE_URL, { cache: 'no-store', signal: abort.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export interface Connectivity {
  online(): boolean;
  /** Reports each change; returns the function to stop listening. */
  subscribe(cb: () => void): () => void;
  /** A request failed because of the network: the session goes offline and the probe starts. */
  unreachable(): void;
  /**
   * A request failed with what looks like a network error: probes the origin now. true if it does not reach (the
   * session goes offline, as with `unreachable`), also if it was already offline or navigator.onLine is false; false
   * if it reaches.
   */
  confirmUnreachable(): Promise<boolean>;
  /** A request reached the server: the session has a connection again. */
  reached(): void;
}

export interface ConnectivityDeps {
  navigatorOnline(): boolean;
  probe(): Promise<boolean>;
  /** Runs `run` in `ms`; returns the function to cancel it. */
  schedule(run: () => void, ms: number): () => void;
  /** Where the `online` and `offline` events come from (window); null, from nowhere. */
  events: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
}

const DEFAULTS: ConnectivityDeps = {
  navigatorOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  probe: () => (typeof fetch === 'function' ? probeServer() : Promise.resolve(false)),
  schedule: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  events: typeof window === 'undefined' ? null : window,
};

export function createConnectivity(over: Partial<ConnectivityDeps> = {}): Connectivity {
  const deps: ConnectivityDeps = { ...DEFAULTS, ...over };
  const listeners = new Set<() => void>();
  let unreachable = false;
  let episode = 0; // goes up with each change of `unreachable`: the response of an old probe does not count
  let attempt = 0;
  let cancel: (() => void) | null = null;

  function notify(): void {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch (error) {
        console.error('connectivity: a listener failed', error);
      }
    }
  }

  function scheduleProbe(): void {
    const mine = episode;
    cancel = deps.schedule(() => {
      cancel = null;
      void probeOnce(mine);
    }, probeDelay(attempt));
  }

  async function probeOnce(mine: number): Promise<void> {
    // Without a network according to the browser, no probing: the `online` event will turn it on.
    const reachedServer = deps.navigatorOnline() ? await deps.probe().catch(() => false) : false;
    if (mine !== episode || !unreachable) return;
    if (reachedServer) {
      clear();
      return;
    }
    attempt++;
    scheduleProbe();
  }

  function clear(): void {
    if (!unreachable) return;
    unreachable = false;
    episode++;
    cancel?.();
    cancel = null;
    notify();
  }

  deps.events?.addEventListener('online', () => {
    if (unreachable) clear();
    else notify();
  });
  deps.events?.addEventListener('offline', notify);

  function markUnreachable(): void {
    if (unreachable) return;
    unreachable = true;
    episode++;
    attempt = 0;
    scheduleProbe();
    notify();
  }

  return {
    online: () => deps.navigatorOnline() && !unreachable,
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    unreachable: markUnreachable,
    async confirmUnreachable() {
      if (unreachable || !deps.navigatorOnline()) return true;
      const reachedServer = await deps.probe().catch(() => false);
      if (reachedServer) return false;
      markUnreachable();
      return true;
    },
    reached: clear,
  };
}

let shared: Connectivity | null = null;

/** This page's connection, created on first use. */
function app(): Connectivity {
  shared ??= createConnectivity();
  return shared;
}

export const isOnline = (): boolean => app().online();
export const subscribeConnectivity = (cb: () => void): (() => void) => app().subscribe(cb);
export const markUnreachable = (): void => app().unreachable();
export const confirmUnreachable = (): Promise<boolean> => app().confirmUnreachable();
export const markReachable = (): void => app().reached();
