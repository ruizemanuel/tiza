// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseRecipe } from '@tiza/shared';
import { LOCAL_READING_FLAG } from '../src/app/reading/capability';
import { ENGINE_LOCK, useEngine } from '../src/app/reading/useEngine';
import { isOnline, markReachable } from '../src/data/connectivity';
import { CONFIG_DEFAULTS } from '../src/data/remoteConfig';
import type { EngineDeps } from '../src/reading/engine';
import type { QueueSlip } from '../src/reading/store';

/*
 * La lectura de este equipo en el Shell, con el motor, la cola, el latido y el cliente de AI Logic simulados: lo que se
 * prueba es cuándo arranca cada cosa, el lock entre pestañas y lo que el hook le pasa al motor. Dos `renderHook` en la
 * misma ventana hacen de dos pestañas del mismo navegador; el LockManager es uno en memoria, con cola.
 */
const h = vi.hoisted(() => ({
  session: null as unknown,
  engines: [] as { deps: unknown; stop: ReturnType<typeof vi.fn>; poke: ReturnType<typeof vi.fn> }[],
  heartbeats: [] as string[],
  beatOpts: [] as ({ writeNow?: boolean } | undefined)[],
  devices: [] as unknown[],
  emitQueue: null as null | ((slips: unknown[]) => void),
  init: (async () => {}) as (onProgress?: (fraction: number) => void) => Promise<void>,
  storeArgs: [] as unknown[][],
  recorded: null as unknown,
  recordedLoads: 0,
}));

vi.mock('../src/app/session', () => ({ useSession: () => h.session }));
vi.mock('../src/reading/engine', () => ({
  startEngine: (deps: unknown) => {
    const engine = { deps, stop: vi.fn(), poke: vi.fn() };
    h.engines.push(engine);
    return engine;
  },
}));
vi.mock('../src/reading/firestoreStore', () => ({
  createFirestoreStore: (...args: unknown[]) => {
    h.storeArgs.push(args);
    return {
      subscribeQueue: (cb: (slips: unknown[]) => void) => {
        h.emitQueue = cb;
        return () => {};
      },
    };
  },
}));
vi.mock('../src/demo/demoAssets', () => ({
  loadRecordedReadings: async () => {
    h.recordedLoads++;
    return h.recorded;
  },
}));
vi.mock('../src/data/device', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/data/device')>()),
  startHeartbeat: (uid: string, canReadLocal: () => boolean, opts?: { writeNow?: boolean }) => {
    h.heartbeats.push(`${uid}:${canReadLocal()}`);
    h.beatOpts.push(opts);
    return () => {};
  },
}));
vi.mock('../src/data/repo', () => ({
  subscribeDevices: (_uid: string, cb: (devices: unknown[]) => void) => {
    cb(h.devices);
    return () => {};
  },
}));
vi.mock('../src/ai/firebaseModelClient', () => ({
  createFirebaseModelClient: () => ({ initDeviceModel: (p?: (fraction: number) => void) => h.init(p), generate: vi.fn() }),
}));

/** Web Locks en memoria: un lock exclusivo con su cola, `signal` que saca de la cola y `query`. */
function memoryLocks() {
  let held = false;
  const queue: (() => void)[] = [];
  return {
    async request(name: string, opts: { signal?: AbortSignal }, cb: (lock: unknown) => unknown) {
      if (held) {
        await new Promise<void>((resolve, reject) => {
          const go = () => resolve();
          opts.signal?.addEventListener('abort', () => {
            const i = queue.indexOf(go);
            if (i < 0) return;
            queue.splice(i, 1);
            reject(new DOMException('aborted', 'AbortError'));
          });
          queue.push(go);
        });
      }
      held = true;
      try {
        return await cb({ name, mode: 'exclusive' });
      } finally {
        held = false;
        queue.shift()?.();
      }
    },
    async query() {
      return { held: held ? [{ name: ENGINE_LOCK, mode: 'exclusive' }] : [], pending: [] };
    },
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const depsOf = (i: number) => h.engines[i].deps as EngineDeps;

/** La receta que el motor elegiría ahora para una tira sin "Leer ahora en la nube". */
const recipeNow = (deps: EngineDeps) => chooseRecipe({ ...deps.routing(), forceCloud: false }).recipe;

/** La ficha de un equipo que lee en local, activo hace un momento. */
const reader = (id: string) => ({ id, doc: { kind: 'web_desktop', canReadLocal: true, lastActiveAt: Date.now() } });

function queueSlip(id: string, ticketId: string, captureId: string): QueueSlip {
  return { id, slip: { ticketId, captureId } as QueueSlip['slip'], types: [], language: 'es', readings: [] };
}

beforeEach(() => {
  h.session = {
    user: { uid: 'u1', isAnonymous: false, displayName: null },
    config: CONFIG_DEFAULTS,
    settings: { imagePreference: 'auto', uiLanguage: 'en' },
    settingsLoaded: true,
    online: true,
    deviceId: 'dev-1',
  };
  h.engines = [];
  h.heartbeats = [];
  h.beatOpts = [];
  h.devices = [];
  h.emitQueue = null;
  h.init = async () => {};
  h.storeArgs = [];
  h.recorded = null;
  h.recordedLoads = 0;
  localStorage.clear();
  Object.defineProperty(navigator, 'locks', { value: memoryLocks(), configurable: true });
});
afterEach(() => {
  cleanup();
  markReachable();
});

describe('useEngine', () => {
  it('el latido y el motor arrancan recién cuando se conoce la capacidad', async () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const init = deferred();
    h.init = () => init.promise;
    const { result } = renderHook(() => useEngine());
    await act(async () => {});
    expect(result.current.capability).toBe('checking');
    expect(h.heartbeats).toEqual([]);
    expect(h.engines).toEqual([]);

    await act(async () => init.resolve());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(result.current.capability).toBe('ready');
    expect(h.heartbeats).toEqual(['u1:true']);
    expect(depsOf(0).routing().deviceCanReadLocal).toBe(true);
    expect(depsOf(0)).toMatchObject({ deviceId: 'dev-1', isDemo: false, recorded: null });
  });

  it('con Google: el motor de siempre, sin tope ni lectura grabada', async () => {
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(depsOf(0)).toMatchObject({ isDemo: false, recorded: null });
    expect(h.storeArgs).toEqual([['u1', 'dev-1', {}]]);
    expect(h.recordedLoads).toBe(0);
  });

  it('con la cuenta anónima: el motor de la demo, con la lectura grabada y el tope de la configuración al arrancar', async () => {
    const recorded = { ticketId: 'DEM00001', slips: {} };
    h.recorded = recorded;
    h.session = { ...(h.session as object), user: { uid: 'anon', isAnonymous: true, displayName: null }, config: { ...CONFIG_DEFAULTS, demoDailyCallLimit: 12 } };
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(depsOf(0).isDemo).toBe(true);
    expect(depsOf(0).recorded).toBe(recorded);
    expect(h.storeArgs).toEqual([['anon', 'dev-1', { demo: { limit: 12 } }]]);
  });

  it('una sola pestaña corre el motor: la otra lo dice, y lo toma cuando la primera se cierra', async () => {
    const first = renderHook(() => useEngine());
    await waitFor(() => expect(first.result.current.engine).toBe('running'));
    const second = renderHook(() => useEngine());
    await waitFor(() => expect(second.result.current.engine).toBe('other_tab'));
    expect(second.result.current.capability).toBe('unavailable');
    expect(h.engines).toHaveLength(1);
    // Solo la pestaña del motor escribe la ficha del equipo.
    expect(h.heartbeats).toEqual(['u1:false']);

    first.unmount();
    expect(h.engines[0].stop).toHaveBeenCalled();
    await waitFor(() => expect(second.result.current.engine).toBe('running'));
    expect(h.engines).toHaveLength(2);
    expect(h.heartbeats).toEqual(['u1:false', 'u1:false']);
  });

  it('el latido escribe al arrancar y con cada cambio de capacidad aunque la pestaña esté oculta (writeNow)', async () => {
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(h.beatOpts).toEqual([{ writeNow: true }]);
  });

  it('la ficha vieja de este equipo (todavía con canReadLocal) no lo hace esperarse a sí mismo; la de otra compu sí cuenta', async () => {
    h.devices = [reader('dev-1')];
    const alone = renderHook(() => useEngine());
    await waitFor(() => expect(alone.result.current.engine).toBe('running'));
    expect(alone.result.current.capability).toBe('unavailable');
    expect(depsOf(0).routing().localReaderActiveWithin24h).toBe(false);
    expect(recipeNow(depsOf(0))).toBe('cloud');
    expect(alone.result.current.routing.localReaderActiveWithin24h).toBe(false);
    alone.unmount();

    h.devices = [reader('dev-1'), reader('dev-2')];
    const withComputer = renderHook(() => useEngine());
    await waitFor(() => expect(withComputer.result.current.engine).toBe('running'));
    expect(recipeNow(depsOf(1))).toBe('wait');
    expect(withComputer.result.current.routing.localReaderActiveWithin24h).toBe(true);
  });

  it('sin navigator.locks, la pestaña corre el motor sin lock', async () => {
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(h.engines).toHaveLength(1);
  });

  it('tres fallas locales seguidas: borran la marca, la capacidad queda no disponible, el latido lo avisa y el motor vuelve a decidir', async () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    // La ficha de este equipo todavía dice que lee en local (la pestaña puede estar oculta y no escribir).
    h.devices = [reader('dev-1')];
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    const deps = depsOf(0);
    act(() => {
      deps.onLocalFailure();
      deps.onLocalFailure();
      deps.onLocalSuccess();
      deps.onLocalFailure();
      deps.onLocalFailure();
    });
    expect(result.current.capability).toBe('ready');
    h.engines[0].poke.mockClear();
    act(() => deps.onLocalFailure());
    expect(result.current.capability).toBe('unavailable');
    expect(localStorage.getItem(LOCAL_READING_FLAG)).toBeNull();
    expect(deps.routing().deviceCanReadLocal).toBe(false);
    expect(recipeNow(deps)).toBe('cloud');
    expect(h.engines[0].poke).toHaveBeenCalled();
    expect(h.heartbeats.at(-1)).toBe('u1:false');
    // El motor no se vuelve a arrancar: sigue el mismo.
    expect(h.engines).toHaveLength(1);
  });

  it('una falla local de otra tarea (reportLocalFailure, las notas) cuenta en las mismas tres seguidas que las del motor (I2)', async () => {
    localStorage.setItem(LOCAL_READING_FLAG, '1');
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(result.current.capability).toBe('ready');
    const deps = depsOf(0);
    act(() => {
      deps.onLocalFailure();
      result.current.reportLocalFailure();
    });
    expect(result.current.capability).toBe('ready');
    act(() => result.current.reportLocalFailure());
    expect(result.current.capability).toBe('unavailable');
    expect(localStorage.getItem(LOCAL_READING_FLAG)).toBeNull();
    expect(h.engines[0].poke).toHaveBeenCalled();
  });

  it('"Leer ahora en la nube" marca las tiras del ticket; una captura nueva y la conexión despiertan al motor', async () => {
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    const deps = depsOf(0);
    const { poke } = h.engines[0];
    const engineSaw: unknown[][] = [];
    deps.store.subscribeQueue((slips) => engineSaw.push(slips));

    h.emitQueue?.([queueSlip('T1-1', 'T1', 'c1'), queueSlip('T2-1', 'T2', 'c1')]);
    expect(engineSaw).toHaveLength(1);
    expect(poke).toHaveBeenCalledTimes(1);
    h.emitQueue?.([queueSlip('T1-1', 'T1', 'c1'), queueSlip('T2-1', 'T2', 'c1')]);
    expect(poke).toHaveBeenCalledTimes(1);
    h.emitQueue?.([queueSlip('T1-1', 'T1', 'c2'), queueSlip('T2-1', 'T2', 'c1')]);
    expect(poke).toHaveBeenCalledTimes(2);

    expect(deps.forceCloud('T1-1')).toBe(false);
    act(() => result.current.forceCloud('T1'));
    expect(deps.forceCloud('T1-1')).toBe(true);
    expect(deps.forceCloud('T2-1')).toBe(false);
    expect(result.current.isForced('T1')).toBe(true);
    expect(poke).toHaveBeenCalledTimes(3);

    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(poke).toHaveBeenCalledTimes(4);
  });

  it('activar la lectura: el progreso de la descarga, la capacidad lista y el latido con la lectura local', async () => {
    const download = deferred();
    let report: ((fraction: number) => void) | undefined;
    h.init = (onProgress) => {
      report = onProgress;
      return download.promise;
    };
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    expect(result.current.capability).toBe('unavailable');
    expect(h.heartbeats).toEqual(['u1:false']);

    await act(async () => result.current.enable());
    expect(result.current.enabling).toBe(0);
    await waitFor(() => expect(report).toBeDefined());
    act(() => report?.(0.4));
    expect(result.current.enabling).toBe(0.4);
    await act(async () => download.resolve());
    expect(result.current.enabling).toBeNull();
    expect(result.current.capability).toBe('ready');
    expect(localStorage.getItem(LOCAL_READING_FLAG)).not.toBeNull();
    expect(h.heartbeats.at(-1)).toBe('u1:true');
    expect(h.engines).toHaveLength(1);
  });

  it('hasta que llegan los ajustes guardados, la preferencia es "Solo mis dispositivos": un equipo que solo lee en la nube no lee; con los ajustes en "Automático", lee en la nube sin recargar (M1)', async () => {
    h.session = { ...(h.session as object), settingsLoaded: false };
    const { result, rerender } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    const deps = depsOf(0);
    expect(deps.routing().preference).toBe('devices_only');
    expect(recipeNow(deps)).toBe('none');
    expect(result.current.routing.preference).toBe('devices_only');
    const { poke } = h.engines[0];
    poke.mockClear();

    h.session = { ...(h.session as object), settingsLoaded: true };
    rerender();
    expect(deps.routing().preference).toBe('auto');
    expect(recipeNow(deps)).toBe('cloud');
    expect(result.current.routing.preference).toBe('auto');
    expect(poke).toHaveBeenCalled();
    expect(h.engines).toHaveLength(1);
  });

  it('una falla de red del motor que la sonda confirma deja la sesión sin conexión, y el enrutador del motor lo ve enseguida; una llamada que responde la enciende', async () => {
    const { result } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    const deps = depsOf(0);
    expect(deps.routing().online).toBe(true);
    // La sonda pide /__/firebase/init.json: acá, la red no responde.
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    try {
      expect(await deps.confirmUnreachable()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(isOnline()).toBe(false);
    expect(deps.routing().online).toBe(false);
    expect(recipeNow(deps)).toBe('wait');
    deps.onReached();
    expect(isOnline()).toBe(true);
    expect(deps.routing().online).toBe(true);
  });

  it('al salir de la cuenta, el motor para', async () => {
    const { result, rerender } = renderHook(() => useEngine());
    await waitFor(() => expect(result.current.engine).toBe('running'));
    h.session = { ...(h.session as object), user: null };
    rerender();
    expect(h.engines[0].stop).toHaveBeenCalled();
    expect(result.current.engine).toBe('off');
  });
});
