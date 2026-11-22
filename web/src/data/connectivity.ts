/*
 * La conexión de la app: una sola señal, `online = navigator.onLine && !unreachable`, para todo lo que pregunta "¿hay
 * conexión?" (el motor y el enrutador, los reclamos, la cuenta de la demo, la retención, las escrituras, el aviso del
 * Shell y /demo). `isOffline()` de writes.ts y el `online` de la sesión la leen de acá.
 *
 * - `navigator.onLine` solo no alcanza: en Windows con un adaptador virtual, o en un Wi-Fi sin internet, sigue en true
 *   durante un corte (medido; docs/validaciones-arranque.md). Por eso una llamada que falla con lo que parece un error
 *   de red (isNetworkFailure, isNetworkError) sondea enseguida el origen (`confirmUnreachable`): si no llega, la sesión
 *   queda `unreachable` hasta que algo demuestre lo contrario; si llega, la falla no era de la conexión (un endpoint
 *   bloqueado, CORS, un chunk que falta) y quien llamó la trata como una falla más.
 * - La vuelven a encender el evento `online` del navegador, una llamada que llegó al servidor (`reached`) o la sonda.
 *   Mientras está apagada el motor no manda llamadas a la nube, y en Windows el evento `online` no llega (onLine nunca
 *   pasó a false): la sonda es lo que la destraba. Pide PROBE_URL sin caché, con esperas de 15 s, 30 s y después 60 s.
 */

/** Las fallas que son de la red y no del modelo: fetch del navegador, Firebase AI, Auth, App Check y Firestore. */
const NETWORK_FAILURE = /Failed to fetch|NetworkError|Load failed|network-request-failed|fetch-network-error|client is offline/i;

/** Si el `detail` de una falla dice que la llamada no llegó al servidor por la red. */
export function isNetworkFailure(detail: string): boolean {
  return NETWORK_FAILURE.test(detail);
}

/** Si un error es de la red: Firestore con código `unavailable`, o un mensaje de isNetworkFailure. */
export function isNetworkError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === 'unavailable' || (typeof message === 'string' && isNetworkFailure(message));
}

/**
 * Lo que pide la sonda: Hosting lo sirve (es una de sus URL reservadas) y el service worker no lo tiene en la precarga
 * ni lo contesta (su ruta de navegación solo toma navegaciones, y excluye `/__/`), así que la respuesta viene de la red.
 * En `vite` dev responde index.html con 200 (su vuelta a la página); un 404 también contaría: lo que importa es que
 * respondió.
 */
export const PROBE_URL = '/__/firebase/init.json';
/** La primera espera de la sonda; cada sonda que no llega duplica la siguiente, hasta PROBE_MAX_MS. */
export const PROBE_FIRST_MS = 15_000;
export const PROBE_MAX_MS = 60_000;
/** Cuánto espera la sonda una respuesta: un pedido que no termina cuenta como sin conexión. */
export const PROBE_TIMEOUT_MS = 10_000;

/** La espera antes de la sonda número `attempt` (desde 0) de un corte. */
export function probeDelay(attempt: number): number {
  return Math.min(PROBE_FIRST_MS * 2 ** attempt, PROBE_MAX_MS);
}

/** true si PROBE_URL respondió algo (cualquier estado HTTP); false si el pedido falló o no terminó a tiempo. */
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
  /** Avisa cada cambio; devuelve la función para dejar de escuchar. */
  subscribe(cb: () => void): () => void;
  /** Un pedido falló por la red: la sesión queda sin conexión y empieza la sonda. */
  unreachable(): void;
  /**
   * Un pedido falló con lo que parece un error de red: sondea el origen ya. true si no llega (la sesión queda sin
   * conexión, como con `unreachable`), también si ya estaba sin conexión o navigator.onLine es false; false si llega.
   */
  confirmUnreachable(): Promise<boolean>;
  /** Un pedido llegó al servidor: la sesión vuelve a tener conexión. */
  reached(): void;
}

export interface ConnectivityDeps {
  navigatorOnline(): boolean;
  probe(): Promise<boolean>;
  /** Corre `run` en `ms`; devuelve la función para cancelarlo. */
  schedule(run: () => void, ms: number): () => void;
  /** De dónde llegan los eventos `online` y `offline` (window); null, de ningún lado. */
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
  let episode = 0; // sube con cada cambio de `unreachable`: la respuesta de una sonda vieja no cuenta
  let attempt = 0;
  let cancel: (() => void) | null = null;

  function notify(): void {
    for (const cb of [...listeners]) {
      try {
        cb();
      } catch (error) {
        console.error('conexión: falló quien escuchaba', error);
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
    // Sin red según el navegador no se sondea: el evento `online` la va a encender.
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

/** La conexión de esta página, creada al primer uso. */
function app(): Connectivity {
  shared ??= createConnectivity();
  return shared;
}

export const isOnline = (): boolean => app().online();
export const subscribeConnectivity = (cb: () => void): (() => void) => app().subscribe(cb);
export const markUnreachable = (): void => app().unreachable();
export const confirmUnreachable = (): Promise<boolean> => app().confirmUnreachable();
export const markReachable = (): void => app().reached();
