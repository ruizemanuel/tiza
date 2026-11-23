import type { AnswerType, AttemptKey, AttemptLog, Reading } from '@tiza/shared';
import type { ReadingBatchDoc, SlipDoc, SlipImagesDoc, TicketDoc } from '../data/schema';

/** Una tira de la cola de lectura: el documento, los tipos de sus casilleros (1..n) y las lecturas de su captura vigente. */
export interface QueueSlip {
  id: string;
  slip: SlipDoc;
  types: AnswerType[];
  language: 'es' | 'en';
  readings: (Reading & { box: number })[]; // solo la captura vigente
}

/**
 * Lo que el motor necesita de los datos. `firestoreStore` lo implementa sobre el repositorio; las pruebas, en memoria.
 *
 * - `subscribeQueue` avisa enseguida y en cada cambio las tiras de los tickets aprobados del usuario, también los
 *   cambios que hace este equipo (la caché local de Firestore los muestra antes del acuse del servidor).
 * - Las escrituras (`append`, `saveAttempts`) se cumplen al quedar en la caché local: sin conexión no esperan al
 *   servidor. `saveAttempts` recibe el registro entero y, en `touched`, las claves que anotó la lectura que lo guarda:
 *   las que escribe cuando puede escribir por clave (ver el `saveAttempts` del repositorio).
 * - `claim` devuelve lo mismo que `claimSlip`; `renew` extiende el reclamo tomado con `claim` y `release` lo suelta.
 */
export interface ReadingStore {
  subscribeQueue(cb: (slips: QueueSlip[]) => void): () => void; // tiras de los tickets aprobados del usuario
  loadImages(slipId: string, captureId: string): Promise<SlipImagesDoc | null>;
  claim(slipId: string, captureId: string, now: number): Promise<'claimed' | 'taken' | 'stale' | 'offline'>;
  renew(slipId: string, now: number): Promise<void>;
  release(slipId: string): Promise<void>;
  append(batch: ReadingBatchDoc): Promise<void>;
  saveAttempts(slipId: string, captureId: string, log: AttemptLog, exhaustedBoxes: number[], touched: readonly AttemptKey[]): Promise<void>;
  countCloudCall(): Promise<boolean>; // false: se pasó el límite diario de la demo; fuera de la demo, siempre true
}

/** Cuánto dura un reclamo. */
export const LEASE_MS = 120_000;
/** Cada cuánto el motor renueva el reclamo de la tira que está leyendo. */
export const RENEW_MS = 30_000;
/** Cuánto espera el motor la transacción de un reclamo: si no termina, cuenta como `offline` (ver el motor, attempt). */
export const CLAIM_TIMEOUT_MS = 20_000;
/**
 * Lo que el reclamo deja del plazo del motor para su segunda transacción: espera la captura propia que el servidor
 * todavía no tiene como mucho CLAIM_TIMEOUT_MS − LEASE_RETRY_RESERVE_MS (claimSlip), y así responde dentro del plazo.
 */
export const LEASE_RETRY_RESERVE_MS = 3_000;
/**
 * Cuándo el motor vuelve a reclamar una tira con llamadas de nube cuyo reclamo dio `offline` con conexión (y la sonda
 * llegó al origen): pronto, para que una captura cuyo lote llega apenas después de la espera se lea en segundos; y como
 * cada reclamo tiene su plazo, nunca es un giro apretado.
 */
export const UNCLAIMED_RETRY_MS = 5_000;

/**
 * La tira tal como la ve la cola: los tipos en el orden de las preguntas del ticket, el idioma del ticket y las
 * lecturas de los lotes de su captura vigente (mismo ticket, número de lista y captura), con su casillero, en el
 * orden de los lotes.
 */
export function queueSlip(
  id: string,
  slip: SlipDoc,
  ticket: Pick<TicketDoc, 'questions' | 'language'>,
  batches: readonly ReadingBatchDoc[],
): QueueSlip {
  const types = [...ticket.questions].sort((a, b) => a.n - b.n).map((q) => q.type);
  const readings = batches
    .filter((b) => b.ticketId === slip.ticketId && b.seat === slip.seat && b.captureId === slip.captureId)
    .flatMap((b) => b.readings);
  return { id, slip, types, language: ticket.language, readings };
}
