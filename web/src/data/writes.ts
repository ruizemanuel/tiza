import { getDocFromCache, onSnapshot, waitForPendingWrites } from 'firebase/firestore';
import type { DocumentReference, DocumentSnapshot } from 'firebase/firestore';
import { getTizaDb } from '../firebase';
import { isOnline } from './connectivity';

/*
 * How the repository writes and what it looks at before a transaction. repo.ts uses these functions and re-exports
 * what is public (WriteError, subscribeWriteErrors, NeedsConnectionError, PENDING_WRITES_TIMEOUT_MS).
 *
 * - A simple write is fulfilled when it is in the local cache (writtenLocally). A later rejection from the server
 *   goes to subscribeWriteErrors, or to console.error if nobody is listening.
 * - A transaction reads the server, which does not have what this device wrote and has not yet confirmed: before it,
 *   the cache is looked at (cachedSnapshot) or it waits for those writes to arrive, with a cap
 *   (localWritesReachedServer).
 */

/** A write that the server rejected after its promise had already been fulfilled. */
export interface WriteError {
  op: string; // the repository function: 'putCapture', 'saveTicket'…
  path: string; // the document written; in a batch, the first one (in putCapture, the slip)
  code: string; // the FirestoreError code ('permission-denied', 'not-found'…), or 'unknown'
  message: string;
}

/** An operation that needs the server and did not reach it: offline, or without a response within the cap. */
export class NeedsConnectionError extends Error {
  constructor(op: string) {
    super(`${op} necesita conexión con el servidor; probá de nuevo con conexión`);
    this.name = 'NeedsConnectionError';
  }
}

/** How long a transaction waits for its document's pending writes to reach the server. */
export const PENDING_WRITES_TIMEOUT_MS = 30_000;

const writeErrorListeners = new Set<(e: WriteError) => void>();

/**
 * Reports each simple write (or batch) that the server rejected after its promise was fulfilled. While someone is
 * listening, those rejections no longer go to the console. Returns the function to cancel.
 */
export function subscribeWriteErrors(cb: (e: WriteError) => void): () => void {
  writeErrorListeners.add(cb);
  return () => {
    writeErrorListeners.delete(cb);
  };
}

function reportServerRejection(op: string, path: string, error: unknown): void {
  if (writeErrorListeners.size === 0) {
    console.error(`${op}: the server rejected the write of ${path}`, error);
    return;
  }
  const writeError: WriteError = { op, path, code: errorCode(error), message: error instanceof Error ? error.message : String(error) };
  for (const listener of [...writeErrorListeners]) {
    try {
      listener(writeError);
    } catch (listenerError) {
      console.error('subscribeWriteErrors: a listener failed', listenerError);
    }
  }
}

/**
 * Waits for `write` to be in the local cache, not for the server's acknowledgement. Firestore runs its local operations
 * in order, so a cache read requested after the write finishes when the write has already been applied (or has already
 * failed). A failure on the device arrives before that read and is thrown, without further notice. One that arrives
 * later is from the server (its response comes over the network, later) and goes to reportServerRejection.
 */
export async function writtenLocally(write: Promise<void>, probe: DocumentReference, op: string): Promise<void> {
  const local: { done: boolean; failed: boolean; error: unknown } = { done: false, failed: false, error: undefined };
  write.catch((error: unknown) => {
    if (local.done) {
      reportServerRejection(op, probe.path, error);
    } else {
      local.failed = true;
      local.error = error;
    }
  });
  await getDocFromCache(probe).catch(() => undefined);
  local.done = true;
  if (local.failed) throw local.error;
}

/** Offline, per the app's single signal (connectivity.ts): `navigator.onLine` and what the session saw on the network. */
export function isOffline(): boolean {
  return !isOnline();
}

/**
 * The code of a Firestore error ('unavailable', 'permission-denied'…), or 'unknown'. The field is read: the SDK's
 * errors are not `instanceof FirestoreError`, because FirebaseError's constructor sets its own prototype on them.
 */
function errorCode(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : 'unknown';
}

export function isUnavailable(error: unknown): boolean {
  return errorCode(error) === 'unavailable';
}

/** The document as the local cache sees it, or null if it is not in it. */
export function cachedSnapshot(ref: DocumentReference): Promise<DocumentSnapshot | null> {
  return getDocFromCache(ref).catch(() => null);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no response in ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Before a transaction on `ref`: if the cache shows this device's writes on `ref` that the server has not yet
 * confirmed, it waits for them to arrive, and only those. It listens to the document with `includeMetadataChanges`
 * until a snapshot without `hasPendingWrites`, which the SDK sends when the server confirms them. At most `timeoutMs`
 * (by default PENDING_WRITES_TIMEOUT_MS), and the listener is always closed. It returns false offline, if the listener
 * fails or if the cap is reached.
 */
export async function docWritesReachedServer(ref: DocumentReference, timeoutMs: number = PENDING_WRITES_TIMEOUT_MS): Promise<boolean> {
  if (isOffline()) return false;
  const cached = await cachedSnapshot(ref);
  if (!cached?.metadata.hasPendingWrites) return true;
  return new Promise<boolean>((resolve) => {
    let done = false;
    let stop: (() => void) | null = null;
    const finish = (reached: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop?.();
      resolve(reached);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    stop = onSnapshot(
      ref,
      { includeMetadataChanges: true },
      (snap) => {
        if (!snap.metadata.hasPendingWrites) finish(true);
      },
      () => finish(false),
    );
    // If the listener reported before returning its close function, it is closed now.
    if (done) stop();
  });
}

/**
 * Like docWritesReachedServer, but it waits for all of the device's pending writes (waitForPendingWrites), not just
 * those of `ref`: before a transaction on `ref`, if the cache shows this device's writes on `ref` that the server has
 * not yet confirmed, it waits, at most PENDING_WRITES_TIMEOUT_MS. It returns false offline, if the wait fails or if
 * the cap is reached; it never waits forever.
 */
export async function localWritesReachedServer(ref: DocumentReference): Promise<boolean> {
  if (isOffline()) return false;
  const cached = await cachedSnapshot(ref);
  if (!cached?.metadata.hasPendingWrites) return true;
  try {
    await withTimeout(waitForPendingWrites(getTizaDb()), PENDING_WRITES_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}
