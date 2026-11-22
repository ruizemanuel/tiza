import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { RoutingInput } from '@tiza/shared';
import { lazyAppClient } from '../../ai/appClient';
import { confirmUnreachable, isOnline, markReachable } from '../../data/connectivity';
import { localReaderActiveWithin24h, startHeartbeat } from '../../data/device';
import { subscribeDevices } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { DeviceDoc, SettingsDoc } from '../../data/schema';
import type { TizaConfig } from '../../data/remoteConfig';
import { loadRecordedReadings } from '../../demo/demoAssets';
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
 * - El latido también es solo de esa pestaña: si no, otra pestaña del mismo equipo escribiría su propia capacidad
 *   encima. Escribe al tomar el lock y con cada cambio de capacidad aunque la pestaña esté oculta (`writeNow`).
 * - Para el enrutador, la ficha de este equipo dice lo que sabe esta pestaña (`canReadLocal` = capacidad `ready`), no
 *   lo último escrito: una ficha vieja con `canReadLocal: true` no lo deja esperándose a sí mismo (reglas 5 y 6).
 * - El motor vuelve a mirar la cola (`poke`) al volver la conexión, con cada captura nueva de la cola y con cada
 *   cambio de lo que decide la receta (preferencia, Remote Config, capacidad, equipos, conexión).
 * - La conexión es la de la app (connectivity.ts): una llamada de nube que falla por la red la apaga si la sonda
 *   tampoco llega al origen (`confirmUnreachable`), y una que responde la enciende (`onReached`). El motor la lee en
 *   cada vuelta, la de ese momento.
 * - Tres fallas locales seguidas borran la marca y dejan la capacidad `unavailable`; el enrutador decide de nuevo. Cuentan
 *   las del motor y las que avisan otras tareas locales (`reportLocalFailure`: las notas, el mensaje del curso).
 * - "Leer ahora en la nube" marca un ticket, en memoria, mientras dure la sesión. La página de lectura, además, vuelve a
 *   armar las lecturas de nube agotadas de sus tiras (reading/rearm.ts), y eso sí queda guardado.
 * - Con la cuenta anónima, el motor es el de la demo: cada llamada de nube cuenta en el tope diario del visitante
 *   (`demoDailyCallLimit` de la configuración al arrancar el motor) y, si se agota ese tope o la cuota diaria de la
 *   nube, las tiras de "Usar fotos de ejemplo" reciben la lectura grabada (/demo/recorded.json, si está).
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
  reportLocalFailure(): void; // una tarea local que no es del motor (las notas) falló: cuenta en las mismas fallas seguidas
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
  reportLocalFailure: () => {},
};

/** La lectura de este equipo, para las páginas. Fuera del Shell, todo apagado. */
export const ReadingContext = createContext<ReadingSession>(NO_READING);

export function useReading(): ReadingSession {
  return useContext(ReadingContext);
}

// ---------------------------------------------------------------------------------------------------------------
// El motor

const CLOCK = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) };

interface RoutingInputs {
  settings: SettingsDoc;
  settingsLoaded: boolean;
  config: TizaConfig;
  online: boolean;
  deviceId: string;
  devices: readonly Entry<DeviceDoc>[];
}

/**
 * Lo que este equipo le pasa al enrutador. Los equipos cuentan este también ("este incluido"), pero con su
 * `canReadLocal` de ahora y no con el de su ficha, que puede ser viejo. Hasta que llegan los ajustes guardados (o si su
 * oyente falla), la preferencia es "Solo mis dispositivos": ninguna imagen va a la nube por una preferencia supuesta.
 */
function routingOf({ settings, settingsLoaded, config, online, deviceId, devices }: RoutingInputs, capability: LocalCapability, now: number): Routing {
  const deviceCanReadLocal = capability === 'ready';
  const docs = devices.map((d) => (d.id === deviceId ? { ...d.doc, canReadLocal: deviceCanReadLocal } : d.doc));
  return {
    preference: settingsLoaded ? settings.imagePreference : 'devices_only',
    cloudImagesEnabled: config.cloudImagesEnabled,
    localReading2: config.localReading2,
    deviceCanReadLocal,
    localReaderActiveWithin24h: localReaderActiveWithin24h(docs, now),
    online,
  };
}

/** Solo el Shell: arranca la lectura de este equipo para el usuario de la sesión y la ofrece en ReadingContext. */
export function useEngine(): ReadingSession {
  const { user, config, settings, settingsLoaded, online, deviceId } = useSession();
  const uid = user?.uid ?? null;
  const signedIn = uid !== null;
  const demo = user?.isAnonymous === true;

  // `unknown` hasta que termina restoreLocalReading; mientras corre, con un usuario, se muestra `checking`.
  const [capability, setCapability] = useState<LocalCapability>('unknown');
  const [enabling, setEnabling] = useState<number | null>(null);
  const [enableFailed, setEnableFailed] = useState(false);
  // `off` hasta que el motor arranca o se sabe que corre en otra pestaña; mientras espera el lock, `starting`.
  const [holder, setHolder] = useState<EngineHolder>('off');
  const [progress, setProgress] = useState<EngineProgress | null>(null);
  // Si esta pestaña es la del motor (tiene el lock, o no hay Web Locks): solo ella late.
  const [holding, setHolding] = useState(false);
  // `at`: cuándo llegó la lista, la hora de referencia de las 24 h en pantalla. El motor usa la hora de cada vuelta.
  const [devices, setDevices] = useState<{ uid: string; list: Entry<DeviceDoc>[]; at: number } | null>(null);
  const [forced, setForced] = useState<{ uid: string | null; tickets: ReadonlySet<string> }>({ uid: null, tickets: new Set() });

  // Lo que el motor consulta en cada vuelta: siempre lo último, sin volver a arrancarlo.
  const mine = devices && devices.uid === uid ? devices : null;
  const deviceList = useMemo(() => mine?.list ?? [], [mine]);
  const latest = useRef<RoutingInputs>({ settings, settingsLoaded, config, online, deviceId, devices: deviceList });
  const capRef = useRef(capability);
  const forcedRef = useRef<ReadonlySet<string>>(new Set());
  const engineRef = useRef<{ stop(): void; poke(): void } | null>(null);
  const failuresRef = useRef<{ failure(): void; success(): void } | null>(null);
  const enablingRef = useRef(false);
  const restoring = useRef(false);

  useEffect(() => {
    latest.current = { settings, settingsLoaded, config, online, deviceId, devices: deviceList };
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
    void restoreLocalReading(lazyAppClient).then(changeCapability);
  }, [signedIn, changeCapability]);

  useEffect(() => (uid ? subscribeDevices(uid, (list) => setDevices({ uid, list, at: Date.now() })) : undefined), [uid]);

  // Solo en la pestaña del motor. Arranca de nuevo con cada cambio de capacidad: el primer latido escribe enseguida el
  // valor nuevo, aunque la pestaña esté oculta.
  useEffect(
    () => (uid && known && holding ? startHeartbeat(uid, () => capability === 'ready', { writeNow: true }) : undefined),
    [uid, known, holding, capability],
  );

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
    failuresRef.current = failures;

    /** Carga el motor y lo arranca, salvo que esta corrida haya terminado mientras se cargaba. */
    const run = async () => {
      const [{ startEngine }, { createFirestoreStore }] = await Promise.all([import('../../reading/engine'), import('../../reading/firestoreStore')]);
      const recorded = demo ? await loadRecordedReadings() : null;
      if (closed) return;
      const base = createFirestoreStore(uid, deviceId, demo ? { demo: { limit: latest.current.config.demoDailyCallLimit } } : {});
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
        client: lazyAppClient,
        clock: CLOCK,
        config: () => latest.current.config,
        // La conexión, la de este momento: tras un corte confirmado el motor deja de planear la nube sin esperar otra vuelta.
        routing: () => routingOf({ ...latest.current, online: isOnline() }, capRef.current, Date.now()),
        forceCloud: (slipId) => forcedRef.current.has(ticketOf.get(slipId) ?? ''),
        deviceId,
        isDemo: demo,
        recorded,
        onProgress: setProgress,
        onLocalFailure: () => failures.failure(),
        onLocalSuccess: () => failures.success(),
        confirmUnreachable,
        onReached: markReachable,
      });
      engineRef.current = engine;
      setHolder('running');
    };

    /** Esta pestaña pasa a ser la del motor: empieza a latir mientras el motor se carga. */
    const take = () => {
      granted = true;
      setHolding(true);
    };

    const onOnline = () => engine?.poke();
    window.addEventListener('online', onOnline);

    const locks: LockManager | null | undefined = navigator.locks;
    const abort = new AbortController();
    if (locks) {
      locks
        .request(ENGINE_LOCK, { signal: abort.signal }, async () => {
          if (closed) return;
          take();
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
      take();
      run().catch((error: unknown) => console.error('El motor de lectura no pudo arrancar', error));
    }

    return () => {
      closed = true;
      abort.abort();
      window.removeEventListener('online', onOnline);
      engine?.stop();
      if (engineRef.current === engine) engineRef.current = null;
      if (failuresRef.current === failures) failuresRef.current = null;
      release();
      setHolder('off');
      setHolding(false);
      setProgress(null);
    };
  }, [uid, demo, known, deviceId, changeCapability]);

  const at = mine?.at ?? 0;
  const routing = useMemo(
    () => routingOf({ settings, settingsLoaded, config, online, deviceId, devices: deviceList }, capability, at),
    [settings, settingsLoaded, config, online, deviceId, deviceList, capability, at],
  );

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
    void enableLocalReading(lazyAppClient, (fraction) => setEnabling(fraction)).then((result) => {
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

  const reportLocalFailure = useCallback(() => failuresRef.current?.failure(), []);

  const shownCapability: LocalCapability = capability === 'unknown' && signedIn ? 'checking' : capability;
  const engine: EngineHolder = uid && known && holder === 'off' ? 'starting' : holder;
  return useMemo(
    () => ({ capability: shownCapability, enabling, enableFailed, enable, engine, progress, routing, isForced, forceCloud, reportLocalFailure }),
    [shownCapability, enabling, enableFailed, enable, engine, progress, routing, isForced, forceCloud, reportLocalFailure],
  );
}
