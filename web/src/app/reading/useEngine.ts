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
 * This device's reading (D15), for the whole product: the local capability, the device's heartbeat and the engine.
 *
 * - With the first user, `restoreLocalReading` finds out the capability, which belongs to the browser and not to the
 *   account. The heartbeat and the engine start only once it is known (`ready` or `unavailable`): so the computer does
 *   not end up waiting for itself with rule 5 of the router. Turning on reading afterwards does not put it back to
 *   `checking`: the engine goes on and the heartbeat announces the change right away.
 * - A single engine per browser: it runs in the tab that holds the `tiza-reading-engine` lock (a queued request: when
 *   that tab closes, the next one takes it). Without `navigator.locks`, the tab runs the engine without a lock. On
 *   signing out or unmounting, the engine stops and releases the lock. The engine code (with the reading tasks) is
 *   loaded only when it starts, outside the main chunk.
 * - The heartbeat is also only that tab's: otherwise, another tab of the same device would write its own capability
 *   over it. It writes when taking the lock and on each capability change even if the tab is hidden (`writeNow`).
 * - For the router, this device's record says what this tab knows (`canReadLocal` = capability `ready`), not the last
 *   thing written: an old record with `canReadLocal: true` does not leave it waiting for itself (rules 5 and 6).
 * - The engine looks at the queue again (`poke`) when the connection returns, with each new capture in the queue and
 *   with each change of what the recipe decides (preference, Remote Config, capability, devices, connection).
 * - The connection is the app's (connectivity.ts): a cloud call that fails because of the network turns it off if the
 *   probe does not reach the origin either (`confirmUnreachable`), and one that answers turns it on (`onReached`). The
 *   engine reads it on each round, the one of that moment.
 * - Three local failures in a row erase the mark and leave the capability `unavailable`; the router decides again.
 *   Those of the engine count, and those that other local tasks report (`reportLocalFailure`: the notes, the class
 *   message).
 * - "Read now in the cloud" marks a ticket, in memory, for as long as the session lasts. The reading page also re-arms
 *   the exhausted cloud readings of its slips (reading/rearm.ts), and that one is saved.
 * - With the anonymous account, the engine is the demo's: each cloud call counts in the visitor's daily cap
 *   (`demoDailyCallLimit` of the configuration when the engine starts) and, if that cap or the cloud's daily quota runs
 *   out, the slips of "Use sample photos" receive the recorded reading (/demo/recorded.json, if present).
 */

/** The Web Locks lock held by the tab that runs the engine. */
export const ENGINE_LOCK = 'tiza-reading-engine';

/** Where the engine runs: `starting` while it waits for the lock; `other_tab`, if another tab of this browser has it. */
export type EngineHolder = 'off' | 'starting' | 'running' | 'other_tab';

export type Routing = Omit<RoutingInput, 'forceCloud'>;

export interface ReadingSession {
  capability: LocalCapability;
  enabling: number | null; // the fraction downloaded while local reading is turned on; null if it is not being turned on
  enableFailed: boolean; // the last "Turn on reading on this device" failed
  enable(): void; // only after a teacher's gesture
  engine: EngineHolder;
  progress: EngineProgress | null; // from this tab's engine
  routing: Routing; // what this device passes to the router now, without forceCloud
  isForced(ticketId: string): boolean;
  forceCloud(ticketId: string): void;
  reportLocalFailure(): void; // a non-engine local task (the notes) failed: it counts in the same consecutive failures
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

/** This device's reading, for the pages. Outside the Shell, everything off. */
export const ReadingContext = createContext<ReadingSession>(NO_READING);

export function useReading(): ReadingSession {
  return useContext(ReadingContext);
}

// ---------------------------------------------------------------------------------------------------------------
// The engine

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
 * What this device passes to the router. The devices count this one too ("this one included"), but with its current
 * `canReadLocal` and not the one in its record, which may be old. Until the saved settings arrive (or if their
 * listener fails), the preference is "Only my devices": no image goes to the cloud because of an assumed preference.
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

/** Only the Shell: starts this device's reading for the session's user and offers it in ReadingContext. */
export function useEngine(): ReadingSession {
  const { user, config, settings, settingsLoaded, online, deviceId } = useSession();
  const uid = user?.uid ?? null;
  const signedIn = uid !== null;
  const demo = user?.isAnonymous === true;

  // `unknown` until restoreLocalReading ends; while it runs, with a user, `checking` is shown.
  const [capability, setCapability] = useState<LocalCapability>('unknown');
  const [enabling, setEnabling] = useState<number | null>(null);
  const [enableFailed, setEnableFailed] = useState(false);
  // `off` until the engine starts or it is known to run in another tab; while it waits for the lock, `starting`.
  const [holder, setHolder] = useState<EngineHolder>('off');
  const [progress, setProgress] = useState<EngineProgress | null>(null);
  // Whether this tab is the engine's (it holds the lock, or there are no Web Locks): only it beats.
  const [holding, setHolding] = useState(false);
  // `at`: when the list arrived, the reference time for the on-screen 24 h. The engine uses the time of each round.
  const [devices, setDevices] = useState<{ uid: string; list: Entry<DeviceDoc>[]; at: number } | null>(null);
  const [forced, setForced] = useState<{ uid: string | null; tickets: ReadonlySet<string> }>({ uid: null, tickets: new Set() });

  // What the engine consults on each round: always the latest, without restarting it.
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

  /** The capability change is seen right away by the engine (capRef) and by the screen. */
  const changeCapability = useCallback((next: LocalCapability) => {
    capRef.current = next;
    setCapability(next);
  }, []);

  const known = capability === 'ready' || capability === 'unavailable';

  // The capability belongs to the browser, not to the account: it is found out once, with the first user (before that,
  // there is no need to load Firebase AI). The result holds even if the component is no longer there: nothing to
  // clean up.
  useEffect(() => {
    if (!signedIn || restoring.current) return;
    restoring.current = true;
    void restoreLocalReading(lazyAppClient).then(changeCapability);
  }, [signedIn, changeCapability]);

  useEffect(() => (uid ? subscribeDevices(uid, (list) => setDevices({ uid, list, at: Date.now() })) : undefined), [uid]);

  // Only in the engine's tab. It starts again with each capability change: the first beat writes the new value right
  // away, even if the tab is hidden.
  useEffect(
    () => (uid && known && holding ? startHeartbeat(uid, () => capability === 'ready', { writeNow: true }) : undefined),
    [uid, known, holding, capability],
  );

  // What was marked with "Read now in the cloud" belongs to one user.
  useEffect(() => {
    forcedRef.current = new Set();
  }, [uid]);

  useEffect(() => {
    if (!uid || !known) return undefined;
    let closed = false;
    let engine: { stop(): void; poke(): void } | null = null;
    let granted = false; // this tab holds the lock, even if the engine is still loading
    let release = () => {};
    const ticketOf = new Map<string, string>(); // slip → ticket, from the queue
    const failures = localFailureCounter(() => {
      changeCapability('unavailable');
      engine?.poke();
    });
    failuresRef.current = failures;

    /** Loads the engine and starts it, unless this run ended while it was loading. */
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
        // The connection, that of this moment: after a confirmed outage the engine stops planning the cloud without
        // waiting for another round.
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

    /** This tab becomes the engine's: it starts beating while the engine loads. */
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
          // The lock lasts as long as this promise: it is released on stopping.
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        })
        .catch((error: unknown) => {
          if (!closed) console.error('reading engine: could not start', error);
        });
      // While the request waits: if another tab already holds the lock, reading runs there.
      locks.query().then(
        (state) => {
          if (!closed && !granted && state.held?.some((lock) => lock.name === ENGINE_LOCK)) setHolder('other_tab');
        },
        () => {},
      );
    } else {
      take();
      run().catch((error: unknown) => console.error('reading engine: could not start', error));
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

  // What the recipe decides changed: the engine plans again (latest and capRef are already up to date).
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
