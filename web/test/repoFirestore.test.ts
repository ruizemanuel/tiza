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

// How the repository uses the SDK, with Firestore mocked: what it reads from the cache before a transaction, how it
// translates what it sees, and where the server rejections go. The real connection is checked in the browser (task 6).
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

/** A document snapshot like the ones the SDK returns: null is "does not exist". */
function snap(data: Data | null, hasPendingWrites = false) {
  return {
    exists: () => data !== null,
    data: () => data ?? undefined,
    get: (field: string) => data?.[field],
    metadata: { hasPendingWrites, fromCache: true },
  };
}

/** The local cache has this document (or, with `missing`, does not have it). */
function cacheHas(data: Data | 'missing', hasPendingWrites = false) {
  if (data === 'missing') sdk.getDocFromCache.mockRejectedValue(firestoreError('unavailable'));
  else sdk.getDocFromCache.mockResolvedValue(snap(data, hasPendingWrites));
}

/** The server has this document; the mocked transaction runs the real function on it. */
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
/**
 * How long claimSlip waits for the own capture: what firestoreStore passes (CLAIM_TIMEOUT_MS − LEASE_RETRY_RESERVE_MS).
 */
const OWN_WAIT = 17_000;
/** No deadline to wait for it (like renewClaim): with the cache ahead, offline right away. */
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

describe('claimSlip: the cache before the transaction', () => {
  it('with no connection: offline, without touching Firestore', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
    expect(sdk.getDocFromCache).not.toHaveBeenCalled();
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('with navigator.onLine true but the session offline (a call failed because of the network): offline, without touching Firestore', async () => {
    markUnreachable();
    try {
      expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
      expect(sdk.getDocFromCache).not.toHaveBeenCalled();
      expect(sdk.runTransaction).not.toHaveBeenCalled();
    } finally {
      markReachable();
    }
  });

  it('with pending writes (an unconfirmed saveAttempts) and the same capture on the server: claimed', async () => {
    cacheHas(slip('c2'), true);
    const tx = serverHas(slip('c2'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('claimed');
    expect(sdk.getDocFromCache).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }));
    expect(sdk.onSnapshot).not.toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });

  it('with pending writes and the new capture that the server does not have yet: offline', async () => {
    cacheHas(slip('c2'), true);
    const tx = serverHas(slip('c1'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, NO_WAIT)).toBe('offline');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('the cache already shows the capture and the server does not have the slip: offline, not stale', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(null);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, NO_WAIT)).toBe('offline');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('the cache already shows the capture and the server has the previous one: offline, not stale', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(slip('c1'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, NO_WAIT)).toBe('offline');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('without the slip in the cache and the server with another capture: stale', async () => {
    cacheHas('missing');
    serverHas(slip('c3'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('stale');
  });

  it('without the slip in the cache or on the server: stale', async () => {
    cacheHas('missing');
    serverHas(null);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('stale');
  });

  it('the cache and the server with another capture, without pending writes: stale', async () => {
    cacheHas(slip('c3'));
    serverHas(slip('c3'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('stale');
  });

  it('the cache and the server with the capture, without a claim: claimed, with the deadline written', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(slip('c2'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('claimed');
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });

  it('the server with a live claim of another device: taken', async () => {
    cacheHas(slip('c2'));
    const tx = serverHas(slip('c2', { deviceId: 'other', until: NOW + 1 }));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('taken');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('the transaction fails with unavailable: offline', async () => {
    cacheHas(slip('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
  });

  it('another transaction error propagates', async () => {
    cacheHas(slip('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('permission-denied'));
    await expect(claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('renewClaim follows the same rules', async () => {
    cacheHas(slip('c2'));
    serverHas(slip('c1'));
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('offline');
    cacheHas(slip('c2'));
    serverHas(slip('c2', { deviceId: 'me', until: NOW + 10 }));
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('claimed');
  });

  it('renewClaim with an unconfirmed saveAttempts still renews the own deadline', async () => {
    cacheHas(slip('c2', { deviceId: 'me', until: NOW + 10 }), true);
    const tx = serverHas(slip('c2', { deviceId: 'me', until: NOW + 10 }));
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('claimed');
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      claim: { deviceId: 'me', until: NOW + LEASE },
    });
  });
});

describe('claimSlip: waits for the own capture that the server does not have yet (D2)', () => {
  type Next = (s: ReturnType<typeof snap>) => void;

  /**
   * The capture c2 of this device, on its way to the server. The cache shows it with pending writes until they arrive;
   * the slip listener reports a snapshot with pending writes and, with `arrives`, then one without them, like the SDK
   * with includeMetadataChanges when the server confirms the batch. Each transaction sees the next document of `server`
   * (the last one repeats).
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

  it('claimSlip: the own capture has not arrived yet; it waits for its writes and retries once: claimed', async () => {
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

  it('claimSlip: the own capture does not arrive within ownCaptureWaitMs: offline, no second transaction, with the listener closed', async () => {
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

  it('the deadline counts from when the claim started: if the first transaction took 5 s, it waits 12 s for the capture', async () => {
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

  it('claimSlip: it arrived, but the server still has another capture: offline after the second transaction', async () => {
    const { tx } = ownCaptureInFlight([slip('c1')], true);
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(2);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('the cache shows the capture without pending writes and the server another: offline right away, without listening or retrying', async () => {
    cacheHas(slip('c2'));
    serverHas(slip('c1'));
    expect(await claimSlip('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE, OWN_WAIT)).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
    expect(sdk.onSnapshot).not.toHaveBeenCalled();
  });

  it('renewClaim with the cache ahead: offline right away, without waiting', async () => {
    ownCaptureInFlight([slip('c1')], true);
    expect(await renewClaim('u1', 'TICKET01-3', 'c2', 'me', NOW, LEASE)).toBe('offline');
    expect(sdk.runTransaction).toHaveBeenCalledTimes(1);
    expect(sdk.onSnapshot).not.toHaveBeenCalled();
  });
});

describe('releaseClaim: waits only for the pending writes of the slip before the transaction (task 18, F4)', () => {
  const mine = { deviceId: 'me', until: NOW + 10 };
  type Next = (s: ReturnType<typeof snap>) => void;

  /**
   * The order of the slip listener and the transaction, with the transaction on `server`. The listener reports, like
   * the SDK with includeMetadataChanges, the snapshots of `pendings` (true: with unconfirmed writes), one per task.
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

  it('with an unconfirmed saveAttempts: it listens to the slip until it arrives, and then releases the own claim', async () => {
    cacheHas(slip('c2', mine), true);
    const { order, tx } = track(slip('c2', mine), [true, false]);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(order).toEqual(['listen', 'stop', 'transaction']);
    expect(sdk.onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { includeMetadataChanges: true }, expect.any(Function), expect.any(Function));
    // Only those of the slip: it never waits for all the pending writes of the device.
    expect(sdk.waitForPendingWrites).not.toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { claim: null });
  });

  it('without pending writes it does not listen, and releases the own claim', async () => {
    cacheHas(slip('c2', mine));
    const { order, tx } = track(slip('c2', mine), []);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(order).toEqual(['transaction']);
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), { claim: null });
  });

  it('the claim is of another device, or there is none: it does not touch it', async () => {
    cacheHas(slip('c2', { deviceId: 'other', until: NOW + 10 }), true);
    const other = track(slip('c2', { deviceId: 'other', until: NOW + 10 }), [false]);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(other.tx.update).not.toHaveBeenCalled();
    cacheHas(slip('c3'));
    const none = track(slip('c3'), []);
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(none.tx.update).not.toHaveBeenCalled();
  });

  it('if the writes of the slip do not arrive within the cap: no transaction, the listener closes and the claim expires by itself', async () => {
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

  it('if the listener fails: no transaction', async () => {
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

  it('with no connection it does nothing', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    await releaseClaim('u1', 'TICKET01-3', 'me');
    expect(sdk.getDocFromCache).not.toHaveBeenCalled();
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('the transaction fails with unavailable: it does not throw; another error propagates', async () => {
    cacheHas(slip('c2', mine));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    await expect(releaseClaim('u1', 'TICKET01-3', 'me')).resolves.toBeUndefined();
    sdk.runTransaction.mockRejectedValue(firestoreError('permission-denied'));
    await expect(releaseClaim('u1', 'TICKET01-3', 'me')).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('saveAttempts: by key when the cache has the record of the same capture or none (D3)', () => {
  const entry = (model: string) => ({ count: 1, failures: 0, nextAt: NOW + 60_000, exhausted: false, lastFailure: null, models: [model] });
  // The record of this reading: the cloud key was noted by another device and arrived with the queue; the Nano one,
  // this reading.
  const log: AttemptLog = { 'cloud:boxes_view': entry('gemini-3.1-flash-lite'), 'nano:boxes_view': entry('gemini-nano') };
  const withAttempts = (captureId: string): Data => ({
    ...slip('c2'),
    attempts: { captureId, log: { 'cloud:boxes_view': entry('gemini-3.1-flash-lite') }, exhaustedBoxes: [] },
  });

  /** The field → value pairs of the single call to updateDoc, which has to be by fields, on the slip. */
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

  it('saveAttempts: with the record of the same capture in the cache, it writes only the touched keys', async () => {
    cacheHas(withAttempts('c2'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    const writes = fieldWrites();
    expect(writes).toEqual(perKey);
    expect(writes.some(([field]) => field.isEqual(new FieldPath('attempts', 'log', 'cloud:boxes_view')))).toBe(false);
  });

  it('saveAttempts: without attempts in the cache, also by key', async () => {
    cacheHas(slip('c2'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(fieldWrites()).toEqual(perKey);
  });

  it('saveAttempts: with the record of another capture in the cache, it replaces the whole field', async () => {
    cacheHas(withAttempts('c1'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(sdk.updateDoc).toHaveBeenCalledTimes(1);
    expect(sdk.updateDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      attempts: { captureId: 'c2', log, exhaustedBoxes: [2] },
    });
  });

  it('saveAttempts: without the slip in the cache, it replaces the whole field, as today', async () => {
    cacheHas('missing');
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(sdk.updateDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slips/TICKET01-3' }), {
      attempts: { captureId: 'c2', log, exhaustedBoxes: [2] },
    });
  });

  it('saveAttempts with no connection still writes, in the local cache', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    cacheHas(withAttempts('c2'));
    await saveAttempts('u1', 'TICKET01-3', 'c2', log, [2], ['nano:boxes_view']);
    expect(fieldWrites()).toEqual(perKey);
  });
});

describe('setImagesDeleteAfter: waits for the pending writes, without hanging', () => {
  const images = (captureId: string): Data => ({ ticketId: 'TICKET01', seat: 3, captureId, deleteAfter: null });

  it('with no connection: false right away, no transaction', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('with the capture pending in the cache: waits for it to arrive and then sets the date', async () => {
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

  it('without pending writes it does not wait', async () => {
    cacheHas(images('c2'));
    serverHas(images('c2'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(true);
    expect(sdk.waitForPendingWrites).not.toHaveBeenCalled();
  });

  it('if the wait fails: false, no transaction', async () => {
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockRejectedValue(new Error('the user changed'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('if the writes do not arrive within the cap: false, no transaction', async () => {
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

  it('the images are of another capture: false', async () => {
    cacheHas(images('c3'));
    const tx = serverHas(images('c3'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('the transaction fails with unavailable: false', async () => {
    cacheHas(images('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    expect(await setImagesDeleteAfter('u1', 'TICKET01-3', 'c2', 5000)).toBe(false);
  });
});

describe('scheduleImagesDeletion: sets the date only if it is missing, like setImagesDeleteAfter', () => {
  const images = (captureId: string, deleteAfter: number | null = null): Data => ({ ticketId: 'TICKET01', seat: 3, captureId, deleteAfter });

  it('without a date and of the requested capture: it sets it', async () => {
    cacheHas(images('c2'));
    const tx = serverHas(images('c2'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('scheduled');
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/slipImages/TICKET01-3' }), { deleteAfter: 5000 });
  });

  it('with a date already set (another device): it does not move it', async () => {
    cacheHas(images('c2', 9000));
    const tx = serverHas(images('c2', 9000));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('already_scheduled');
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('without images, or of another capture: it does not write', async () => {
    cacheHas('missing');
    const none = serverHas(null);
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('missing');
    expect(none.update).not.toHaveBeenCalled();
    cacheHas(images('c3'));
    const other = serverHas(images('c3'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('other_capture');
    expect(other.update).not.toHaveBeenCalled();
  });

  it('with no connection, with the capture pending that does not arrive, or with unavailable: not_now', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('not_now');
    expect(sdk.runTransaction).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockRejectedValue(new Error('the user changed'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('not_now');
    expect(sdk.runTransaction).not.toHaveBeenCalled();
    cacheHas(images('c2'));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('not_now');
  });

  it('with the capture pending in the cache: waits for it to arrive and then sets the date', async () => {
    cacheHas(images('c2'), true);
    sdk.waitForPendingWrites.mockResolvedValue(undefined);
    serverHas(images('c2'));
    expect(await scheduleImagesDeletion('u1', 'TICKET01-3', 'c2', 5000)).toBe('scheduled');
    expect(sdk.waitForPendingWrites).toHaveBeenCalled();
  });
});

describe('addMisconception: waits for the ticket just saved, and says so when there is no connection', () => {
  const fresh = { name: 'Suma los denominadores', explanation: 'Suma arriba y abajo.', hint: 'Mirá el denominador.' };
  const ticket = (n: number): Data => ({
    classId: 'class-1',
    misconceptions: Array.from({ length: n }, (_, i) => ({ id: `m${i + 1}`, name: 'n', explanation: 'e', hint: 'h' })),
  });

  it('with no connection: NeedsConnectionError, no transaction', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const error = await addMisconception('u1', 'TICKET01', fresh).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NeedsConnectionError);
    expect((error as Error).message).toMatch(/needs a connection/);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('with the ticket pending in the cache: waits and adds m1 to the ticket already on the server', async () => {
    cacheHas(ticket(0), true);
    sdk.waitForPendingWrites.mockResolvedValue(undefined);
    const tx = serverHas(ticket(0));
    expect(await addMisconception('u1', 'TICKET01', fresh)).toBe('m1');
    expect(sdk.waitForPendingWrites).toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/tickets/TICKET01' }), {
      misconceptions: [{ id: 'm1', ...fresh }],
    });
  });

  it('if the pending writes do not arrive: NeedsConnectionError', async () => {
    cacheHas(ticket(0), true);
    sdk.waitForPendingWrites.mockRejectedValue(new Error('the user changed'));
    await expect(addMisconception('u1', 'TICKET01', fresh)).rejects.toBeInstanceOf(NeedsConnectionError);
    expect(sdk.runTransaction).not.toHaveBeenCalled();
  });

  it('the transaction fails with unavailable: NeedsConnectionError', async () => {
    cacheHas(ticket(0));
    sdk.runTransaction.mockRejectedValue(firestoreError('unavailable'));
    await expect(addMisconception('u1', 'TICKET01', fresh)).rejects.toBeInstanceOf(NeedsConnectionError);
  });

  it('with 8 misconceptions it throws the cap and does not write', async () => {
    cacheHas(ticket(8));
    const tx = serverHas(ticket(8));
    await expect(addMisconception('u1', 'TICKET01', fresh)).rejects.toThrow(/8/);
    expect(tx.update).not.toHaveBeenCalled();
  });
});

describe('incrementUsage: the demo count has a deadline (D7)', () => {
  it('incrementUsage: if the transaction does not finish in 10 s, it rejects with UsageTimeoutError', async () => {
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

  it('a transaction that finishes in time returns the calls of the day', async () => {
    const tx = serverHas({ day: '2026-11-23', calls: 4 });
    expect(await incrementUsage('u1', '2026-11-23')).toBe(5);
    expect(tx.set).toHaveBeenCalledWith(expect.objectContaining({ path: 'users/u1/meta/usage' }), { day: '2026-11-23', calls: 5 });
  });
});

describe('createClass', () => {
  it('with the given id (that of newClassId, to which the envelope is tied): writes in that document, with the list as bytes', async () => {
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
  it('writes only the given fields, with merge: does not overwrite the other saved field', async () => {
    sdk.setDoc.mockResolvedValue(undefined);
    cacheHas({ imagePreference: 'devices_only', uiLanguage: 'es' });
    await saveSettings('u1', { uiLanguage: 'en' });
    expect(sdk.setDoc).toHaveBeenCalledWith({ path: 'users/u1/meta/settings', id: 'settings' }, { uiLanguage: 'en' }, { merge: true });
  });
});

describe('subscribeSettings: says whether the snapshot comes from the cache', () => {
  // Without includeMetadataChanges, the SDK does not report the server snapshot that only confirms the "does not exist"
  // that the cache already showed (only fromCache changes), and the settings would never count as loaded.
  it('also listens to metadata changes, and reports each snapshot with fromCache', () => {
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

describe('subscribeWriteErrors: the server rejections', () => {
  const settings = { imagePreference: 'auto', uiLanguage: 'es' } as const;

  /** setDoc returns a promise that the test rejects when it wants, like the server acknowledgment. */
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

  it('a rejection after the promise is fulfilled reaches whoever listens, and not the console', async () => {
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

  it('with nobody listening, it goes to console.error once', async () => {
    const ack = serverAck();
    await saveSettings('u1', settings);
    ack.reject(firestoreError('not-found'));
    await flush();
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(String(consoleError.mock.calls[0][0])).toContain('saveSettings');
  });

  it('after cancelling, it goes back to the console', async () => {
    const ack = serverAck();
    const listener = vi.fn();
    subscribeWriteErrors(listener)();
    await saveSettings('u1', settings);
    ack.reject(firestoreError('not-found'));
    await flush();
    expect(listener).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledTimes(1);
  });

  it('an error that is not from Firestore arrives with code unknown', async () => {
    const ack = serverAck();
    const received: WriteError[] = [];
    const stop = subscribeWriteErrors((e) => received.push(e));
    await saveSettings('u1', settings);
    ack.reject(new Error('raro'));
    await flush();
    stop();
    expect(received).toEqual([{ op: 'saveSettings', path: 'users/u1/meta/settings', code: 'unknown', message: 'raro' }]);
  });

  it('a failure on the device is thrown, without notice to the channel or the console', async () => {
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
