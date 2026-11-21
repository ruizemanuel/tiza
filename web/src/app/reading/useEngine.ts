import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { RoutingInput } from '@tiza/shared';
import type { ModelClient } from '../../ai/modelClient';
import { localReaderActiveWithin24h, startHeartbeat } from '../../data/device';
import { subscribeDevices } from '../../data/repo';
import type { DeviceDoc, SettingsDoc } from '../../data/schema';
import type { TizaConfig } from '../../data/remoteConfig';
import type { EngineProgress } from '../../reading/engine';
import type { ReadingStore } from '../../reading/store';
import { useSession } from '../session';
import { enableLocalReading, localFailureCounter, restoreLocalReading } from './capability';
import type { LocalCapability } from './capability';

/*
 * La lectura de este equipo (D15), para todo el producto: la capacidad local, el latido del equipo y el motor.
 *
 * - Con el primer usuario, `restoreLocalReading` averigua la capacidad, que es del navegador y no de la cuenta. El
 *   latido y el motor arrancan recién cuando se conoce (`ready` o `unavailable`): así la compu no queda esperándose a
 *   sí misma con la regla 5 del enrutador. Activar la lectura después no la vuelve a `checking`: el motor sigue y el
 *   latido avisa enseguida el cambio.
 * - Un solo motor por navegador: corre en la pestaña que tiene el lock `tiza-reading-engine` (un pedido en cola: al
 *   cerrarse esa pestaña, la siguiente lo toma). Sin `navigator.locks`, la pestaña corre el motor sin lock. Al salir de
 *   la cuenta o desmontar, el motor para y suelta el lock. El código del motor (con las tareas de lectura) se carga
 *   recién al arrancarlo, fuera del chunk principal.
 * - El motor vuelve a mirar la cola (`poke`) al volver la conexión, con cada captura nueva de la cola y con cada
 *   cambio de lo que decide la receta (preferencia, Remote Config, capacidad, equipos).
 * - Tres fallas locales seguidas borran la marca y dejan la capacidad `unavailable`; el enrutador decide de nuevo.
 * - "Leer ahora en la nube" marca un ticket, en memoria, mientras dure la sesión.
 */

/** El lock de Web Locks que tiene la pestaña que corre el motor. */
export const ENGINE_LOCK = 'tiza-reading-engine';

/** Dónde corre el motor: `starting` mientras espera el lock; `other_tab`, si lo tiene otra pestaña de este navegador. */
export type EngineHolder = 'off' | 'starting' | 'running' | 'other_tab';

export type Routing = Omit<RoutingInput, 'forceCloud'>;

export interface ReadingSession {
  capability: LocalCapability;
  enabling: number | null; // la fracción descargada mientras se activa la lectura local; null si no se está activando
  enableFailed: boolean; // el último "Activar la lectura en este equipo" no pudo
  enable(): void; // solo tras un gesto del docente
  engine: EngineHolder;
  progress: EngineProgress | null; // del motor de esta pestaña
  routing: Routing; // lo que este equipo le pasa al enrutador ahora, sin forceCloud
  isForced(ticketId: string): boolean;
  forceCloud(ticketId: string): void;
}

const NO_READING: ReadingSession = {
  capability: 'unknown',
  enabling: null,
  enableFailed: false,
  enable: () => {},
  engine: 'off',
  progress: null,
  routing: { preference: 'auto', cloudImagesEnabled: false, localReading2: 'nano', deviceCanReadLocal: false, localReaderActiveWithin24h: false, online: false },
  isForced: () => false,
  forceCloud: () => {},
};

/** La lectura de este equipo, para las páginas. Fuera del Shell, todo apagado. */
export const ReadingContext = createContext<ReadingSession>(NO_READING);

export function useReading(): ReadingSession {
  return useContext(ReadingContext);
}

// ---------------------------------------------------------------------------------------------------------------
// El cliente de AI Logic de la lectura

let loadedClient: Promise<ModelClient> | null = null;

/** Carga Firebase AI una sola vez; si el módulo no carga, el próximo pedido lo vuelve a intentar. */
function loadClient(): Promise<ModelClient> {
  loadedClient ??= import('../../ai/firebaseModelClient').then(
    (m) => m.createFirebaseModelClient(),
    (error: unknown) => {
      loadedClient = null;
      throw error;
    },
  );
  return loadedClient;
}

/** El cliente del motor y de la lectura local: Firebase AI entra recién en el primer uso, no en la carga de la página. */
const readingClient: ModelClient = {
  initDeviceModel: async (onProgress) => (await loadClient()).initDeviceModel(onProgress),
  generate: async (call) => (await loadClient()).generate(call),
};

/**
 * Carga el cliente antes de que haga falta. La página de lectura lo llama al abrirse: así "Activar la lectura" llega a
 * `initDeviceModel` dentro del gesto, sin esperar la descarga del módulo.
 */
export function preloadReadingClient(): void {
  loadClient().catch((error: unknown) => console.error('No se pudo cargar Firebase AI', error));
}

// ---------------------------------------------------------------------------------------------------------------
// El motor

const CLOCK = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };

interface RoutingInputs {
  settings: SettingsDoc;
  config: TizaConfig;
  online: boolean;
  devices: readonly DeviceDoc[];
}

function routingOf({ settings, config, online, devices }: RoutingInputs, capability: LocalCapability, now: number): Routing {
  return {
    preference: settings.imagePreference,
    cloudImagesEnabled: config.cloudImagesEnabled,
    localReading2: config.localReading2,
    deviceCanReadLocal: capability === 'ready',
    localReaderActiveWithin24h: localReaderActiveWithin24h(devices, now),
    online,
  };
}

/** Solo el Shell: arranca la lectura de este equipo para el usuario de la sesión y la ofrece en ReadingContext. */
export function useEngine(): ReadingSession {
  const { user, config, settings, online, deviceId } = useSession();
  const uid = user?.uid ?? null;
  const signedIn = uid !== null;

  // `unknown` hasta que termina restoreLocalReading; mientras corre, con un usuario, se muestra `checking`.
  const [capability, setCapability] = useState<LocalCapability>('unknown');
  const [enabling, setEnabling] = useState<number | null>(null);
  const [enableFailed, setEnableFailed] = useState(false);
  // `off` hasta que el motor arranca o se sabe que corre en otra pestaña; mientras espera el lock, `starting`.
  const [holder, setHolder] = useState<EngineHolder>('off');
  const [progress, setProgress] = useState<EngineProgress | null>(null);
  // `at`: cuándo llegó la lista, la hora de referencia de las 24 h en pantalla. El motor usa la hora de cada vuelta.
  const [devices, setDevices] = useState<{ uid: string; list: DeviceDoc[]; at: number } | null>(null);
  const [forced, setForced] = useState<{ uid: string | null; tickets: ReadonlySet<string> }>({ uid: null, tickets: new Set() });

  // Lo que el motor consulta en cada vuelta: siempre lo último, sin volver a arrancarlo.
  const mine = devices && devices.uid === uid ? devices : null;
  const deviceList = useMemo(() => mine?.list ?? [], [mine]);
  const latest = useRef<RoutingInputs>({ settings, config, online, devices: deviceList });
  const capRef = useRef(capability);
  const forcedRef = useRef<ReadonlySet<string>>(new Set());
  const engineRef = useRef<{ stop(): void; poke(): void } | null>(null);
  const enablingRef = useRef(false);
  const restoring = useRef(false);

  useEffect(() => {
    latest.current = { settings, config, online, devices: deviceList };
    capRef.current = capability;
  });

  /** El cambio de capacidad lo ven enseguida el motor (capRef) y la pantalla. */
  const changeCapability = useCallback((next: LocalCapability) => {
    capRef.current = next;
    setCapability(next);
  }, []);

  const known = capability === 'ready' || capability === 'unavailable';

  // La capacidad es del navegador, no de la cuenta: se averigua una vez, con el primer usuario (antes no hace falta
  // cargar Firebase AI). El resultado vale aunque el componente ya no esté: no hay nada que limpiar.
  useEffect(() => {
    if (!signedIn || restoring.current) return;
    restoring.current = true;
    void restoreLocalReading(readingClient).then(changeCapability);
  }, [signedIn, changeCapability]);

  useEffect(() => (uid ? subscribeDevices(uid, (list) => setDevices({ uid, list: list.map((e) => e.doc), at: Date.now() })) : undefined), [uid]);

  // Arranca de nuevo con cada cambio de capacidad: el primer latido sale enseguida con el valor nuevo.
  useEffect(() => (uid && known ? startHeartbeat(uid, () => capability === 'ready') : undefined), [uid, known, capability]);

  // Lo marcado con "Leer ahora en la nube" es de un usuario.
  useEffect(() => {
    forcedRef.current = new Set();
  }, [uid]);

  useEffect(() => {
    if (!uid || !known) return undefined;
    let closed = false;
    let engine: { stop(): void; poke(): void } | null = null;
    let granted = false; // esta pestaña tiene el lock, aunque el motor todavía se esté cargando
    let release = () => {};
    const ticketOf = new Map<string, string>(); // tira → ticket, de la cola
    const failures = localFailureCounter(() => {
      changeCapability('unavailable');
      engine?.poke();
    });

    /** Carga el motor y lo arranca, salvo que esta corrida haya terminado mientras se cargaba. */
    const run = async () => {
      const [{ startEngine }, { createFirestoreStore }] = await Promise.all([import('../../reading/engine'), import('../../reading/firestoreStore')]);
      if (closed) return;
      const base = createFirestoreStore(uid, deviceId);
      let captures = '';
      const store: ReadingStore = {
        ...base,
        subscribeQueue: (cb) =>
          base.subscribeQueue((slips) => {
            for (const q of slips) ticketOf.set(q.id, q.slip.ticketId);
            cb(slips);
            const now = slips
              .map((q) => `${q.id}:${q.slip.captureId}`)
              .sort()
              .join(' ');
            if (now === captures) return;
            captures = now;
            engine?.poke();
          }),
      };
      engine = startEngine({
        store,
        client: readingClient,
        clock: CLOCK,
        config: () => latest.current.config,
        routing: () => routingOf(latest.current, capRef.current, Date.now()),
        forceCloud: (slipId) => forcedRef.current.has(ticketOf.get(slipId) ?? ''),
        deviceId,
        isDemo: false,
        recorded: null,
        onProgress: setProgress,
        onLocalFailure: () => failures.failure(),
        onLocalSuccess: () => failures.success(),
      });
      engineRef.current = engine;
      setHolder('running');
    };

    const onOnline = () => engine?.poke();
    window.addEventListener('online', onOnline);

    const locks: LockManager | null | undefined = navigator.locks;
    const abort = new AbortController();
    if (locks) {
      locks
        .request(ENGINE_LOCK, { signal: abort.signal }, async () => {
          granted = true;
          if (closed) return;
          await run();
          if (closed) return;
          // El lock dura lo que esta promesa: se suelta al parar.
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        })
        .catch((error: unknown) => {
          if (!closed) console.error('El motor de lectura no pudo arrancar', error);
        });
      // Mientras el pedido espera: si el lock ya lo tiene otra pestaña, la lectura corre allá.
      locks.query().then(
        (state) => {
          if (!closed && !granted && state.held?.some((lock) => lock.name === ENGINE_LOCK)) setHolder('other_tab');
        },
        () => {},
      );
    } else {
      run().catch((error: unknown) => console.error('El motor de lectura no pudo arrancar', error));
    }

    return () => {
      closed = true;
      abort.abort();
      window.removeEventListener('online', onOnline);
      engine?.stop();
      if (engineRef.current === engine) engineRef.current = null;
      release();
      setHolder('off');
      setProgress(null);
    };
  }, [uid, known, deviceId, changeCapability]);

  const at = mine?.at ?? 0;
  const routing = useMemo(() => routingOf({ settings, config, online, devices: deviceList }, capability, at), [settings, config, online, deviceList, capability, at]);

  // Cambió lo que decide la receta: el motor vuelve a planear (latest y capRef ya están al día).
  const routingKey = JSON.stringify(routing);
  useEffect(() => {
    engineRef.current?.poke();
  }, [routingKey]);

  const enable = useCallback(() => {
    if (enablingRef.current) return;
    enablingRef.current = true;
    setEnabling(0);
    setEnableFailed(false);
    void enableLocalReading(readingClient, (fraction) => setEnabling(fraction)).then((result) => {
      enablingRef.current = false;
      setEnabling(null);
      setEnableFailed(result !== 'ready');
      changeCapability(result);
      engineRef.current?.poke();
    });
  }, [changeCapability]);

  const forceCloud = useCallback(
    (ticketId: string) => {
      const tickets = new Set(forcedRef.current).add(ticketId);
      forcedRef.current = tickets;
      setForced({ uid, tickets });
      engineRef.current?.poke();
    },
    [uid],
  );

  const isForced = useCallback((ticketId: string) => forced.uid === uid && forced.tickets.has(ticketId), [forced, uid]);

  const shownCapability: LocalCapability = capability === 'unknown' && signedIn ? 'checking' : capability;
  const engine: EngineHolder = uid && known && holder === 'off' ? 'starting' : holder;
  return useMemo(
    () => ({ capability: shownCapability, enabling, enableFailed, enable, engine, progress, routing, isForced, forceCloud }),
    [shownCapability, enabling, enableFailed, enable, engine, progress, routing, isForced, forceCloud],
  );
}
