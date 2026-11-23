import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FieldPath, FirestoreError } from 'firebase/firestore';
import type { AttemptLog } from '@tiza/shared';
import {
  NeedsConnectionError,
  PENDING_WRITES_TIMEOUT_MS,
  USAGE_TIMEOUT_MS,
  UsageTimeoutError,
  addMisconception,
  claimSlip,
  createClass,
  incrementUsage,
  releaseClaim,
  renewClaim,
  saveAttempts,
  saveSettings,
  scheduleImagesDeletion,
  setImagesDeleteAfter,
  subscribeSettings,
  subscribeWriteErrors,
  type WriteError,
} from '../src/data/repo';
import { markReachable, markUnreachable } from '../src/data/connectivity';

// Cómo el repositorio usa el SDK, con Firestore simulado: qué lee de la caché antes de una transacción, cómo traduce
// lo que ve, y adónde van los rechazos del servidor. La conexión real se comprueba en el navegador (tarea 6).
const sdk = vi.hoisted(() => ({
  doc: vi.fn(),
  getDocFromCache: vi.fn(),
  runTransaction: vi.fn(),
  waitForPendingWrites: vi.fn(),
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  onSnapshot: vi.fn(),
}));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  ...sdk,
}));
vi.mock('../src/firebase', () => ({ getTizaDb: () => ({ fake: 'db' }) }));

type Data = Record<string, unknown>;

/** Una foto de documento como las que devuelve el SDK: null es "no existe". */
function snap(data: Data | null, hasPendingWrites = false) {
  return {
    exists: () => data !== null,
    data: () => data ?? undefined,
    get: (field: string) => data?.[field],
    metadata: { hasPendingWrites, fromCache: true },
  };
}

/** La caché local tiene este documento (o, con `missing`, no lo tiene). */
function cacheHas(data: Data | 'missing', hasPendingWrites = false) {
  if (data === 'missing') sdk.getDocFromCache.mockRejectedValue(firestoreError('unavailable'));
  else sdk.getDocFromCache.mockResolvedValue(snap(data, hasPendingWrites));
}

/** El servidor tiene este documento; la transacción simulada corre la función de verdad sobre él. */
function serverHas(data: Data | null) {
  const tx = { get: vi.fn(async () => snap(data)), update: vi.fn(), set: vi.fn(), delete: vi.fn() };
  sdk.runTransaction.mockImplementation(async (_db: unknown, update: (t: typeof tx) => Promise<unknown>) => update(tx));
  return tx;
}

function firestoreError(code: string): FirestoreError {
  const Ctor = FirestoreError as unknown as new (code: string, message: string) => FirestoreError;
  return new Ctor(code, `${code} (prueba)`);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

const NOW = 1_000_000;
const LEASE = 120_000;
/** Cuánto espera claimSlip la captura propia: lo que pasa firestoreStore (CLAIM_TIMEOUT_MS − LEASE_RETRY_RESERVE_MS). */
const OWN_WAIT = 17_000;
/** Sin plazo para esperarla (como renewClaim): con la caché adelantada, offline enseguida. */
const NO_WAIT = 0;
const slip = (captureId: string, claim: { deviceId: string; until: number } | null = null): Data => ({
  ticketId: 'TICKET01',
  seat: 3,
  captureId,
  claim,
});

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetAllMocks();
  sdk.doc.mockImplementation((_db: unknown, ...segments: string[]) => ({ path: segments.join('/'), id: segments.at(-1) }));
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('claimSlip: la caché antes de la transacción', () => {
  it('sin conexión: offline, sin tocar Firestore', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
    expect(sdk.getDocFromCache).not.toHaveBeenCalled();
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('con navigator.onLine en true pero la sesión sin conexión (una llamada falló por la red): offline, sin tocar Firestore', async () => {
    markUnreachable();
    try {
      expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
      expect(sdk.getDocFromCache).not.toHaveBeenCalled();
      expect(sdk.runTransaction).not.toHaveBeenCalled();
    } finally {
      markReachable();
    }
  });

  it('con escrituras pendientes (un saveAttempts sin confirmar) y la misma captura en el servidor: claimed', async () => {
    cacheHas(slip('c2'), true);
    const tx = serverHas(slip('c2'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('claimed');
    expect(sdk.getDocFromCache).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }));
    expect(sdk.onSnapshot).not.toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });

  it('con escrituras pendientes y la captura nueva que el servidor todavía no tiene: offline', async () => {
    cacheHas(slip('c2'), true);
    const tx = serverHas(slip('c1'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, NO_WAIT)).toBe('offline');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('la caché ya muestra la captura y el servidor no tiene la tira: offline, no stale', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(null);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, NO_WAIT)).toBe('offline');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('la caché ya muestra la captura y el servidor tiene la anterior: offline, no stale', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(slip('c1'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, NO_WAIT)).toBe('offline');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('sin la tira en la caché y el servidor con otra captura: stale', async () => {
    cacheHas('missing');
    serverHas(slip('c3'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('stale');
  });

  it('sin la tira en la caché ni en el servidor: stale', async () => {
    cacheHas('missing');
    serverHas(null);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('stale');
  });

  it('la caché y el servidor con otra captura, sin pendientes: stale', async () => {
    cacheHas(slip('c3'));
    serverHas(slip('c3'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('stale');
  });

  it('la caché y el servidor con la captura, sin reclamo: claimed, con el plazo escrito', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(slip('c2'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('claimed');
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });

  it('el servidor con un reclamo vigente de otro equipo: taken', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(slip('c2', { deviceId: 'other', until: NOW + 1 }));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('taken');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('la transacción falla por unavailable: offline', async () => {
    cacheHas(slip('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
  });

  it('otro error de la transacción se propaga', async () => {
    cacheHas(slip('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('permission-denied'));
    await expect(claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('renewClaim sigue las mismas reglas', async () => {
    cacheHas(slip('c2'));
    serverHas(slip('c1'));
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('offline');
    cacheHas(slip('c2'));
    serverHas(slip('c2', { deviceId: 'me', until: NOW + 10 }));
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('claimed');
  });

  it('renewClaim con un saveAttempts sin confirmar renueva igual el plazo propio', async () => {
    cacheHas(slip('c2', { deviceId: 'me', until: NOW + 10 }), true);
    const tx = serverHas(slip('c2', { deviceId: 'me', until: NOW + 10 }));
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('claimed');
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });
});

describe('claimSlip: espera la captura propia que el servidor todavía no tiene (D2)', () => {
  type Next = (s: ReturnType<typeof snap>) => void;

  /**
   * La captura c2 de este equipo, en camino al servidor. La caché la muestra con escrituras pendientes hasta que
   * llegan; el oyente de la tira avisa una foto con pendientes y, con `arrives`, después una sin ellas, como el SDK con
   * includeMetadataChanges cuando el servidor confirma el lote. Cada transacción ve el documento siguiente de `server`
   * (el último se repite).
   */
  function ownCaptureInFlight(server: Data[], arrives: boolean) {
    let pending = true;
    sdk.getDocFromCache.mockImplementation(async () => snap(slip('c2'), pending));
    const stop = vi.fn();
    sdk.onSnapshot.mockImplementation((_ref: unknown, _opts: unknown, next: Next) => {
      void (async () => {
        await Promise.resolve();
        next(snap(slip('c2'), true));
        if (!arrives) return;
        await Promise.resolve();
        pending = false;
        next(snap(slip('c2'), false));
      })();
      return stop;
    });
    const tx = { get: vi.fn(), update: vi.fn(), set: vi.fn(), delete: vi.fn() };
    let runs = 0;
    sdk.runTransaction.mockImplementation(async (_db: unknown, update: (t: typeof tx) => Promise<unknown>) => {
      tx.get.mockResolvedValue(snap(server[Math.min(runs++, server.length - 1)]));
      return update(tx);
    });
    return { tx, stop };
  }

  it('claimSlip: la captura propia todavía no llegó; espera sus escrituras y reintenta una vez: claimed', async () => {
    const { tx, stop } = ownCaptureInFlight([slip('c1'), slip('c2')], true);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('claimed');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(2);
    expect(sdk.onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { includeMetadataChanges: true }, expect.any(Function), expect.any(Function));
    expect(stop).toHaveBeenCalledTimes(1);
    expect(tx.update).toHaveBeenCalledTimes(1);
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });

  it('claimSlip: la captura propia no llega dentro de ownCaptureWaitMs: offline, sin segunda transacción, con el oyente cerrado', async () => {
    vi.useFakeTimers();
    const { tx, stop } = ownCaptureInFlight([slip('c1'), slip('c2')], false);
    const result = claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT);
    await flush();
    expect(sdk.onSnapshot).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(OWN_WAIT - 1);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('el plazo cuenta desde que empezó el reclamo: si la primera transacción tardó 5 s, espera la captura 12 s', async () => {
    vi.useFakeTimers();
    const { stop } = ownCaptureInFlight([slip('c1'), slip('c2')], false);
    const run = sdk.runTransaction.getMockImplementation()!;
    sdk.runTransaction.mockImplementationOnce(async (db: unknown, update: unknown) => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return run(db, update);
    });
    const result = claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT);
    await vi.advanceTimersByTimeAsync(5_000);
    await flush();
    expect(sdk.onSnapshot).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(OWN_WAIT - 5_000 - 1);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe('offline');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('claimSlip: llegó, pero el servidor sigue con otra captura: offline después de la segunda transacción', async () => {
    const { tx } = ownCaptureInFlight([slip('c1')], true);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(2);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('la caché muestra la captura sin escrituras pendientes y el servidor otra: offline enseguida, sin escuchar ni reintentar', async () => {
    cacheHas(slip('c2'));
    serverHas(slip('c1'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
    expect(sdk.onSnapshot).not.toHaveBeenCalled();
  });

  it('renewClaim con la caché adelantada: offline enseguida, sin esperar', async () => {
    ownCaptureInFlight([slip('c1')], true);
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
    expect(sdk.onSnapshot).not.toHaveBeenCalled();
  });
});

describe('releaseClaim: espera solo las escrituras pendientes de la tira antes de la transacción (tarea 18, F4)', () => {
  const mine = { deviceId: 'me', until: NOW + 10 };
  type Next = (s: ReturnType<typeof snap>) => void;

  /**
   * El orden del oyente de la tira y la transacción, con la transacción sobre `server`. El oyente avisa, como el SDK
   * con includeMetadataChanges, las fotos de `pendings` (true: con escrituras sin confirmar) de a una por tarea.
   */
  function track(server: Data | null, pendings: boolean[]) {
    const order: string[] = [];
    const stop = vi.fn(() => order.push('stop'));
    sdk.onSnapshot.mockImplementation((_ref: unknown, _opts: unknown, next: Next) => {
      order.push('listen');
      void (async () => {
        for (const pending of pendings) {
          await Promise.resolve();
          next(snap(server, pending));
        }
      })();
      return stop;
    });
    const tx = serverHas(server);
    sdk.runTransaction.mockImplementation(async (_db: unknown, update: (t: typeof tx) => Promise<unknown>) => {
      order.push('transaction');
      return update(tx);
    });
    return { order, tx, stop };
  }

  it('con un saveAttempts sin confirmar: escucha la tira hasta que llega, y después suelta el reclamo propio', async () => {
    cacheHas(slip('c2', mine), true);
    const { order, tx } = track(slip('c2', mine), [true, false]);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(order).toEqual(['listen', 'stop', 'transaction']);
    expect(sdk.onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { includeMetadataChanges: true }, expect.any(Function), expect.any(Function));
    // Solo las de la tira: nunca espera todas las escrituras pendientes del equipo.
    expect(sdk.waitForPendingWrites).not.toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { claim: null });
  });

  it('sin escrituras pendientes no escucha, y suelta el reclamo propio', async () => {
    cacheHas(slip('c2', mine));
    const { order, tx } = track(slip('c2', mine), []);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(order).toEqual(['transaction']);
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { claim: null });
  });

  it('el reclamo es de otro equipo, o no hay: no lo toca', async () => {
    cacheHas(slip('c2', { deviceId: 'other', until: NOW + 10 }), true);
    const other = track(slip('c2', { deviceId: 'other', until: NOW + 10 }), [false]);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(other.tx.update).not.toHaveBeenCalled();
    cacheHas(slip('c3'));
    const none = track(slip('c3'), []);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(none.tx.update).not.toHaveBeenCalled();
  });

  it('si las escrituras de la tira no llegan en el tope: sin transacción, el oyente se cierra y el reclamo vence solo', async () => {
    vi.useFakeTimers();
    cacheHas(slip('c2', mine), true);
    const { stop } = track(slip('c2', mine), [true]);
    const result = releaseClaim('u1', 'TICKET01-3', 'me');
    await flush();
    expect(sdk.onSnapshot).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PENDING_WRITES_TIMEOUT_MS - 1);
    expect(stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('si el oyente falla: sin transacción', async () => {
    cacheHas(slip('c2', mine), true);
    const stop = vi.fn();
    sdk.onSnapshot.mockImplementation((_ref: unknown, _opts: unknown, _next: Next, error: (e: unknown) => void) => {
      queueMicrotask(() => error(firestoreError('permission-denied')));
      return stop;
    });
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('sin conexión no hace nada', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(sdk.getDocFromCache).not.toHaveBeenCalled();
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('la transacción falla por unavailable: no lanza; otro error se propaga', async () => {
    cacheHas(slip('c2', mine));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    await expect(releaseClaim('u1', 'TICKET01-3', 'me')).resolves.toBeUndefined();
    sdk.runTransaction.mockRejectedValue(firestoreError('permission-denied'));
    await expect(releaseClaim('u1', 'TICKET01-3', 'me')).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('saveAttempts: por clave cuando la caché tiene el registro de la misma captura o ninguno (D3)', () => {
  const entry = (model: string) => ({ count: 1, failures: 0, nextAt: NOW + 60_000, exhausted: false, lastFailure: null, models: [model] });
  // El registro de esta lectura: la clave de nube la anotó otro equipo y llegó con la cola; la de Nano, esta lectura.
  const log: AttemptLog = { 'cloud:boxes_view': entry('gemini-3.1-flash-lite'), 'nano:boxes_view': entry('gemini-nano') };
  const withAttempts = (captureId: string): Data => ({
    ...slip('c2'),
    attempts: { captureId, log: { 'cloud:boxes_view': entry('gemini-3.1-flash-lite') }, exhaustedBoxes: [] },
  });

  /** Los pares campo → valor de la única llamada a updateDoc, que tiene que ser por campos, en la tira. */
  function fieldWrites(): [FieldPath, unknown][] {
    expect(sdk.updateDoc).toHaveBeenCalledTimes(1);
    const [ref, ...rest] = sdk.updateDoc.mock.calls[0] as unknown[];
    expect(ref).toMatchObject({ path: 'users/u1/slips/TICKET01-3' });
    const pairs: [FieldPath, unknown][] = [];
    for (let i = 0; i < rest.length; i += 2) {
      expect(rest[i]).toBeInstanceOf(FieldPath);
      pairs.push([rest[i] as FieldPath, rest[i + 1]]);
    }
    return pairs;
  }

  const perKey: [FieldPath, unknown][] = [
    [new FieldPath('attempts', 'captureId'), 'c2'],
    [new FieldPath('attempts', 'exhaustedBoxes'), [2]],
    [new FieldPath('attempts', 'log', 'nano:boxes_view'), log['nano:boxes_view']],
  ];

  beforeEach(() => {
    sdk.updateDoc.mockResolvedValue(undefined);
  });

  it('saveAttempts: con el registro de la misma captura en la caché, escribe solo las claves tocadas', async () => {
    cacheHas(withAttempts('c2'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    const writes = fieldWrites();
    expect(writes).toEqual(perKey);
    expect(writes.some(([field]) => field.isEqual(new FieldPath('attempts', 'log', 'cloud:boxes_view')))).toBe(false);
  });

  it('saveAttempts: sin attempts en la caché, también por clave', async () => {
    cacheHas(slip('c2'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(fieldWrites()).toEqual(perKey);
  });

  it('saveAttempts: con el registro de otra captura en la caché, reemplaza el campo entero', async () => {
    cacheHas(withAttempts('c1'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(sdk.updateDoc).toHaveBeenCalledTimes(1);
    expect(sdk.updateDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      attempts: { captureId: 'c2', log, exhaustedBoxes: [2] },
    });
  });

  it('saveAttempts: sin la tira en la caché, reemplaza el campo entero, como hoy', async () => {
    cacheHas('missing');
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(sdk.updateDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      attempts: { captureId: 'c2', log, exhaustedBoxes: [2] },
    });
  });

  it('saveAttempts sin conexión escribe igual, en la caché local', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    cacheHas(withAttempts('c2'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(fieldWrites()).toEqual(perKey);
  });
});

describe('setImagesDeleteAfter: espera las escrituras pendientes, sin colgarse', () => {
  const images = (captureId: string): Data => ({ ticketId: 'TICKET01', seat: 3, captureId, deleteAfter: null });

  it('sin conexión: false enseguida, sin transacción', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('con la captura pendiente en la caché: espera que llegue y después fija la fecha', async () => {
    cacheHas(images('c2'), true);
    const order: string[] = [];
    sdk.waitForPendingWrites.mockImplementation(async () => {
      order.push('wait');
    });
    const tx = serverHas(images('c2'));
    sdk.runTransaction.mockImplementation(async (_db: unknown, update: (t: typeof tx) => Promise<unknown>) => {
      order.push('transaction');
      return update(tx);
    });
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(true);
    expect(order).toEqual(['wait', 'transaction']);
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slipImages/TICKET01-3' }), { deleteAfter: 5000 });
  });

  it('sin escrituras pendientes no espera', async () => {
    cacheHas(images('c2'));
    serverHas(images('c2'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(true);
    expect(sdk.waitForPendingWrites).not.toHaveBeenCalled();
  });

  it('si la espera falla: false, sin transacción', async () => {
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockRejectedValue(new Error('cambió el usuario'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('si las escrituras no llegan en el tope: false, sin transacción', async () => {
    vi.useFakeTimers();
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockReturnValue(new Promise(() => {}));
    const result = setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000);
    await flush();
    expect(sdk.waitForPendingWrites).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PENDING_WRITES_TIMEOUT_MS);
    expect(await result).toBe(false);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('las imágenes son de otra captura: false', async () => {
    cacheHas(images('c3'));
    const tx = serverHas(images('c3'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('la transacción falla por unavailable: false', async () => {
    cacheHas(images('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
  });
});

describe('scheduleImagesDeletion: fija la fecha solo si falta, como setImagesDeleteAfter', () => {
  const images = (captureId: string, deleteAfter: number | null = null): Data => ({ ticketId: 'TICKET01', seat: 3, captureId, deleteAfter });

  it('sin fecha y de la captura pedida: la fija', async () => {
    cacheHas(images('c2'));
    const tx = serverHas(images('c2'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('scheduled');
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slipImages/TICKET01-3' }), { deleteAfter: 5000 });
  });

  it('con una fecha ya fijada (otro equipo): no la corre', async () => {
    cacheHas(images('c2', 9000));
    const tx = serverHas(images('c2', 9000));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('already_scheduled');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('sin imágenes, o de otra captura: no escribe', async () => {
    cacheHas('missing');
    const none = serverHas(null);
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('missing');
    expect(none.update).not.toHaveBeenCalled();
    cacheHas(images('c3'));
    const other = serverHas(images('c3'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('other_capture');
    expect(other.update).not.toHaveBeenCalled();
  });

  it('sin conexión, con la captura pendiente que no llega, o con unavailable: not_now', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('not_now');
    expect(sdk.runTransaction).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockRejectedValue(new Error('cambió el usuario'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('not_now');
    expect(sdk.runTransaction).not.toHaveBeenCalled();
    cacheHas(images('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('not_now');
  });

  it('con la captura pendiente en la caché: espera que llegue y después fija la fecha', async () => {
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockResolvedValue(undefined);
    serverHas(images('c2'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('scheduled');
    expect(sdk.waitForPendingWrites).toHaveBeenCalled();
  });
});

describe('addMisconception: espera el ticket recién guardado, y sin conexión lo dice', () => {
  const fresh = { name: 'Suma los denominadores', explanation: 'Suma arriba y abajo.', hint: 'Mirá el denominador.' };
  const ticket = (n: number): Data => ({
    classId: 'class-1',
    misconceptions: Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, name: 'n', explanation: 'e', hint: 'h' })),
  });

  it('sin conexión: NeedsConnectionError, sin transacción', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const error = await addMisconception('u1', 'TICKET01', fresh).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NeedsConnectionError);
    expect((error as Error).message).toMatch(/conexión/);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('con el ticket pendiente en la caché: espera y agrega m1 al ticket que ya está en el servidor', async () => {
    cacheHas(ticket(0), true);
    sdk.waitForPendingWrites.mockResolvedValue(undefined);
    const tx = serverHas(ticket(0));
    expect(await addMisconception('u1', 'TICKET01', fresh)).toBe('m1');
    expect(sdk.waitForPendingWrites).toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/tickets/TICKET01' }), {
      misconceptions: [{ id: 'm1', ...fresh }],
    });
  });

  it('si las escrituras pendientes no llegan: NeedsConnectionError', async () => {
    cacheHas(ticket(0), true);
    sdk.waitForPendingWrites.mockRejectedValue(new Error('cambió el usuario'));
    await expect(addMisconception('u1', 'TICKET01', fresh)).rejects.toBeInstanceOf(NeedsConnectionError);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('la transacción falla por unavailable: NeedsConnectionError', async () => {
    cacheHas(ticket(0));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    await expect(addMisconception('u1', 'TICKET01', fresh)).rejects.toBeInstanceOf(NeedsConnectionError);
  });

  it('con 8 errores lanza el tope y no escribe', async () => {
    cacheHas(ticket(8));
    const tx = serverHas(ticket(8));
    await expect(addMisconception('u1', 'TICKET01', fresh)).rejects.toThrow(/8/);
    expect(tx.update).not.toHaveBeenCalled();
  });
});

describe('incrementUsage: la cuenta de la demo tiene un plazo (D7)', () => {
  it('incrementUsage: si la transacción no termina en 10 s, rechaza con UsageTimeoutError', async () => {
    expect(USAGE_TIMEOUT_MS).toBe(10_000);
    vi.useFakeTimers();
    sdk.runTransaction.mockReturnValue(new Promise(() => {}));
    let outcome: unknown = 'pending';
    incrementUsage('u1', '2026-11-23').then(
      (calls) => (outcome = calls),
      (error: unknown) => (outcome = error),
    );
    await vi.advanceTimersByTimeAsync(USAGE_TIMEOUT_MS - 1);
    expect(outcome).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toBeInstanceOf(UsageTimeoutError);
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
  });

  it('una transacción que termina a tiempo devuelve las llamadas del día', async () => {
    const tx = serverHas({ day: '2026-11-23', calls: 4 });
    expect(await incrementUsage('u1', '2026-11-23')).toBe(5);
    expect(tx.set).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/meta/usage' }), { day: '2026-11-23', calls: 5 });
  });
});

describe('createClass', () => {
  it('con el id dado (el de newClassId, al que va atado el sobre): escribe en ese documento, con la lista como bytes', async () => {
    sdk.setDoc.mockResolvedValue(undefined);
    cacheHas('missing');
    const roster = new Uint8Array([1, 2, 3]);
    const c = { name: '5.º B', grade: '5', language: 'es', seatCount: 3, roster, createdAt: 1, demo: false } as const;
    expect(await createClass('u1', c, 'CLASS123')).toBe('CLASS123');
    const [ref, data] = sdk.setDoc.mock.calls[0] as [{ path: string }, { roster: { toUint8Array(): Uint8Array } }];
    expect(ref.path).toBe('users/u1/classes/CLASS123');
    expect([...data.roster.toUint8Array()]).toEqual([1, 2, 3]);
  });
});

describe('saveSettings', () => {
  it('escribe solo los campos dados, con merge: no pisa el otro campo guardado', async () => {
    sdk.setDoc.mockResolvedValue(undefined);
    cacheHas({ imagePreference: 'devices_only', uiLanguage: 'es' });
    await saveSettings('u1', { uiLanguage: 'en' });
    expect(sdk.setDoc).toHaveBeenCalledWith({ path: 'users/u1/meta/settings', id: 'settings' }, { uiLanguage: 'en' }, { merge: true });
  });
});

describe('subscribeSettings: dice si la foto viene de la caché', () => {
  // Sin includeMetadataChanges, el SDK no avisa la foto del servidor que solo confirma el "no existe" que la caché ya
  // mostró (cambia fromCache y nada más), y los ajustes no se darían nunca por cargados.
  it('escucha también los cambios de metadatos, y avisa cada foto con fromCache', () => {
    let next: (s: ReturnType<typeof snap>) => void = () => {};
    sdk.onSnapshot.mockImplementation((_ref: unknown, _opts: unknown, n: typeof next) => {
      next = n;
      return () => {};
    });
    const seen: unknown[] = [];
    subscribeSettings('u1', (settings, fromCache) => seen.push([settings, fromCache]));
    expect(sdk.onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/meta/settings' }), { includeMetadataChanges: true }, expect.any(Function), expect.any(Function));
    const fromServer = (data: Data | null) => ({ ...snap(data), metadata: { hasPendingWrites: false, fromCache: false } });
    next(snap(null));
    next(fromServer(null));
    next(fromServer({ imagePreference: 'cloud' }));
    expect(seen).toEqual([
      [null, true],
      [null, false],
      [{ imagePreference: 'cloud' }, false],
    ]);
  });
});

describe('subscribeWriteErrors: los rechazos del servidor', () => {
  const settings = { imagePreference: 'auto', uiLanguage: 'es' } as const;

  /** setDoc devuelve una promesa que la prueba rechaza cuando quiere, como el acuse del servidor. */
  function serverAck() {
    let reject: (error: unknown) => void = () => {};
    sdk.setDoc.mockReturnValue(
      new Promise<void>((_, r) => {
        reject = r;
      }),
    );
    cacheHas(settings);
    return { reject: (error: unknown) => reject(error) };
  }

  it('un rechazo después de cumplirse la promesa llega a quien escucha, y no a la consola', async () => {
    const ack = serverAck();
    const received: WriteError[] = [];
    const stop = subscribeWriteErrors((e) => received.push(e));
    await saveSettings('u1', settings);
    ack.reject(firestoreError('permission-denied'));
    await flush();
    stop();
    expect(received).toEqual([
      { op: 'saveSettings', path: 'users/u1/meta/settings', code: 'permission-denied', message: 'permission-denied (prueba)' },
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('sin nadie escuchando, va a console.error una vez', async () => {
    const ack = serverAck();
    await saveSettings('u1', settings);
    ack.reject(firestoreError('not-found'));
    await flush();
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(String(consoleError.mock.calls[0][0])).toContain('saveSettings');
  });

  it('después de cancelar, vuelve a la consola', async () => {
    const ack = serverAck();
    const listener = vi.fn();
    subscribeWriteErrors(listener)();
    await saveSettings('u1', settings);
    ack.reject(firestoreError('not-found'));
    await flush();
    expect(listener).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it('un error que no es de Firestore llega con code unknown', async () => {
    const ack = serverAck();
    const received: WriteError[] = [];
    const stop = subscribeWriteErrors((e) => received.push(e));
    await saveSettings('u1', settings);
    ack.reject(new Error('raro'));
    await flush();
    stop();
    expect(received).toEqual([{ op: 'saveSettings', path: 'users/u1/meta/settings', code: 'unknown', message: 'raro' }]);
  });

  it('una falla en el equipo se lanza, sin aviso al canal ni a la consola', async () => {
    const local = firestoreError('resource-exhausted');
    sdk.setDoc.mockReturnValue(Promise.reject(local));
    cacheHas(settings);
    const listener = vi.fn();
    const stop = subscribeWriteErrors(listener);
    await expect(saveSettings('u1', settings)).rejects.toBe(local);
    await flush();
    stop();
    expect(listener).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });
});
