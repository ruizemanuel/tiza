import { getDocFromCache, onSnapshot, waitForPendingWrites } from 'firebase/firestore';
import type { DocumentReference, DocumentSnapshot } from 'firebase/firestore';
import { getTizaDb } from '../firebase';
import { isOnline } from './connectivity';

/*
 * Cómo escribe el repositorio y qué mira antes de una transacción. repo.ts usa estas funciones y vuelve a exportar
 * lo público (WriteError, subscribeWriteErrors, NeedsConnectionError, PENDING_WRITES_TIMEOUT_MS).
 *
 * - Una escritura simple se cumple cuando quedó en la caché local (writtenLocally). Un rechazo posterior del servidor
 *   llega a subscribeWriteErrors, o a console.error si nadie escucha.
 * - Una transacción lee el servidor, que no tiene lo que este equipo escribió y todavía no confirmó: antes, se mira la
 *   caché (cachedSnapshot) o se espera a que esas escrituras lleguen, con un tope (localWritesReachedServer).
 */

/** Una escritura que el servidor rechazó después de que su promesa ya se había cumplido. */
export interface WriteError {
  op: string; // la función del repositorio: 'putCapture', 'saveTicket'…
  path: string; // el documento escrito; en un lote, el primero (en putCapture, la tira)
  code: string; // el código de FirestoreError ('permission-denied', 'not-found'…), o 'unknown'
  message: string;
}

/** Una operación que necesita el servidor y no lo alcanzó: sin conexión, o sin respuesta dentro del tope. */
export class NeedsConnectionError extends Error {
  constructor(op: string) {
    super(`${op} necesita conexión con el servidor; probá de nuevo con conexión`);
    this.name = 'NeedsConnectionError';
  }
}

/** Cuánto espera una transacción a que lleguen al servidor las escrituras pendientes de su documento. */
export const PENDING_WRITES_TIMEOUT_MS = 30_000;

const writeErrorListeners = new Set<(e: WriteError) => void>();

/**
 * Avisa cada escritura simple (o lote) que el servidor rechazó después de que su promesa se cumplió. Mientras haya
 * alguien escuchando, esos rechazos ya no van a la consola. Devuelve la función para cancelar.
 */
export function subscribeWriteErrors(cb: (e: WriteError) => void): () => void {
  writeErrorListeners.add(cb);
  return () => {
    writeErrorListeners.delete(cb);
  };
}

function reportServerRejection(op: string, path: string, error: unknown): void {
  if (writeErrorListeners.size === 0) {
    console.error(`${op}: el servidor rechazó la escritura de ${path}`, error);
    return;
  }
  const writeError: WriteError = { op, path, code: errorCode(error), message: error instanceof Error ? error.message : String(error) };
  for (const listener of [...writeErrorListeners]) {
    try {
      listener(writeError);
    } catch (listenerError) {
      console.error('subscribeWriteErrors: falló quien escuchaba', listenerError);
    }
  }
}

/**
 * Espera a que `write` quede en la caché local, no el acuse del servidor. Firestore ejecuta sus operaciones locales en
 * orden, así que una lectura de la caché pedida después de la escritura termina cuando la escritura ya se aplicó (o
 * ya falló). Una falla en el equipo llega antes que esa lectura y se lanza, sin más aviso. Una que llega después es
 * del servidor (su respuesta llega por la red, más tarde) y va a reportServerRejection.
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

/** Sin conexión, según la señal única de la app (connectivity.ts): `navigator.onLine` y lo que la sesión vio de la red. */
export function isOffline(): boolean {
  return !isOnline();
}

/**
 * El código de un error de Firestore ('unavailable', 'permission-denied'…), o 'unknown'. Se lee el campo: los errores
 * del SDK no son `instanceof FirestoreError`, porque el constructor de FirebaseError les fija su propio prototipo.
 */
function errorCode(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' ? code : 'unknown';
}

export function isUnavailable(error: unknown): boolean {
  return errorCode(error) === 'unavailable';
}

/** El documento tal como lo ve la caché local, o null si no está en ella. */
export function cachedSnapshot(ref: DocumentReference): Promise<DocumentSnapshot | null> {
  return getDocFromCache(ref).catch(() => null);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`sin respuesta en ${ms} ms`)), ms);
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
 * Antes de una transacción sobre `ref`: si la caché muestra escrituras de este equipo en `ref` que el servidor todavía
 * no confirmó, espera a que lleguen, y solo esas. Escucha el documento con `includeMetadataChanges` hasta una foto sin
 * `hasPendingWrites`, que el SDK manda cuando el servidor las confirma. Como mucho `timeoutMs` (por defecto
 * PENDING_WRITES_TIMEOUT_MS), y el oyente se cierra siempre. Devuelve false sin conexión, si el oyente falla o si se
 * cumple el tope.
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
    // Si el oyente avisó antes de devolver su función de cierre, se cierra ahora.
    if (done) stop();
  });
}

/**
 * Como docWritesReachedServer, pero espera todas las escrituras pendientes del equipo (waitForPendingWrites), no solo
 * las de `ref`: antes de una transacción sobre `ref`, si la caché muestra escrituras de este equipo en `ref` que el
 * servidor todavía no confirmó, espera, como mucho PENDING_WRITES_TIMEOUT_MS. Devuelve false sin conexión, si la
 * espera falla o si se cumple el tope; nunca queda esperando para siempre.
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
