import type { BoxState, ConsensusPolicy } from '@tiza/shared';
import { ticketSlips } from '../reading/ticketSlips';
import { deleteExpiredImages, getAllSlips, getReadings, getTicket, scheduleImagesDeletion } from './repo';
import type { Entry, ScheduleResult } from './repo';
import type { ReadingBatchDoc, SlipDoc, TicketDoc } from './schema';
import { isOffline } from './writes';

/*
 * La retención de las imágenes de las tiras (spec §8). Cuando todos los casilleros de una tira quedan resueltos, sus
 * imágenes se pueden borrar desde `retentionDays` días después: se fija `deleteAfter` en el documento de imágenes (si
 * todavía no tiene una fecha y es de la captura vigente). Una captura nueva reemplaza ese documento, con
 * `deleteAfter: null`. El borrado lo hacen las apps al abrirse: una política de vencimiento de Firestore necesitaría
 * un campo Timestamp, y `deleteAfter` es un número.
 *
 * Fijar la fecha es una transacción que baja el documento de imágenes entero (hasta 1 MiB). Por eso este equipo
 * recuerda, por usuario, las capturas ya programadas o que ya no tienen imágenes (`slipId@captureId`), y la próxima
 * vez no las vuelve a pedir. Lo recordado de una tira que ya no está, o de una captura anterior, se olvida.
 */

/** Un día, en milisegundos. */
export const DAY_MS = 86_400_000;

/** Si la tira queda resuelta para la retención: todos sus casilleros aceptados, en blanco, desempatados o revisados. */
export function resolvedForRetention(states: BoxState[]): boolean {
  return states.length > 0 && states.every((s) => s.status === 'accepted' || s.status === 'blank' || s.status === 'arbitrated' || s.status === 'reviewed');
}

/** Lo que la retención necesita de los datos: `firestoreRetentionStore` sobre el repositorio; las pruebas, uno falso. */
export interface RetentionStore {
  slips(): Promise<Entry<SlipDoc>[]>; // las tiras del usuario, solo los metadatos
  ticket(ticketId: string): Promise<TicketDoc | null>;
  readings(ticketId: string): Promise<ReadingBatchDoc[]>;
  schedule(slipId: string, captureId: string, when: number): Promise<ScheduleResult>;
  deleteExpired(now: number): Promise<number>;
}

/** Las capturas que este equipo ya no tiene que volver a mirar, como `slipId@captureId`. */
export interface RetentionMemo {
  load(): string[];
  save(keys: string[]): void;
}

export interface RetentionOptions {
  retentionDays: number;
  policy: ConsensusPolicy;
}

const memoKey = (slipId: string, captureId: string) => `${slipId}@${captureId}`;

/** Lo que basta recordar: ya tiene fecha (de este equipo o de otro) o ya no tiene imágenes. */
const SETTLED: readonly ScheduleResult[] = ['scheduled', 'already_scheduled', 'missing'];

/**
 * Las tiras de un ticket cuya captura vigente quedó resuelta. Los estados son los de `ticketSlips`, la misma función
 * de las pantallas: nunca se programa el borrado de una tira que las pantallas muestran sin resolver.
 */
function resolvedSlips(ticket: TicketDoc, slips: readonly Entry<SlipDoc>[], batches: readonly ReadingBatchDoc[], policy: ConsensusPolicy): Entry<SlipDoc>[] {
  return ticketSlips(ticket, slips, batches, policy)
    .filter((s) => resolvedForRetention(s.states))
    .map(({ id, doc }) => ({ id, doc }));
}

/**
 * Una pasada de retención: a cada tira resuelta que este equipo no recuerda le fija la fecha de borrado `now +
 * retentionDays` días (solo si falta), recuerda lo resuelto y después borra las imágenes vencidas. Devuelve cuántas
 * borró. Cada ticket se lee una vez, y solo si tiene tiras por mirar. Una falla con un ticket o una tira va a la
 * consola y no corta el resto.
 */
export async function applyRetention(store: RetentionStore, memo: RetentionMemo, now: number, opts: RetentionOptions): Promise<number> {
  const slips = await store.slips();
  const current = new Set(slips.map((s) => memoKey(s.id, s.doc.captureId)));
  const done = new Set(memo.load().filter((key) => current.has(key)));
  const when = now + opts.retentionDays * DAY_MS;

  const byTicket = new Map<string, Entry<SlipDoc>[]>();
  for (const s of slips) {
    if (done.has(memoKey(s.id, s.doc.captureId))) continue;
    const list = byTicket.get(s.doc.ticketId);
    if (list) list.push(s);
    else byTicket.set(s.doc.ticketId, [s]);
  }

  try {
    for (const [ticketId, list] of byTicket) {
      let resolved: Entry<SlipDoc>[];
      try {
        const ticket = await store.ticket(ticketId);
        if (!ticket) continue;
        resolved = resolvedSlips(ticket, list, await store.readings(ticketId), opts.policy);
      } catch (error) {
        console.error(`Retención: no se pudo leer el ticket ${ticketId}`, error);
        continue;
      }
      for (const { id, doc } of resolved) {
        try {
          if (SETTLED.includes(await store.schedule(id, doc.captureId, when))) done.add(memoKey(id, doc.captureId));
        } catch (error) {
          console.error(`Retención: no se pudo fijar la fecha de borrado de ${id}`, error);
        }
      }
    }
  } finally {
    memo.save([...done]);
  }
  return store.deleteExpired(now);
}

/** Lo recordado en este equipo para el usuario, en localStorage. Sin localStorage, o si está roto, se empieza de cero. */
export function retentionMemo(uid: string): RetentionMemo {
  const key = `tiza.retention.${uid}`;
  return {
    load() {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
        return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      } catch {
        return [];
      }
    },
    save(keys) {
      try {
        localStorage.setItem(key, JSON.stringify(keys));
      } catch {
        // Sin localStorage: la próxima vez se vuelve a mirar, y la fecha ya fijada no se corre.
      }
    },
  };
}

function firestoreRetentionStore(uid: string): RetentionStore {
  return {
    slips: () => getAllSlips(uid),
    ticket: (ticketId) => getTicket(uid, ticketId),
    readings: (ticketId) => getReadings(uid, ticketId),
    schedule: (slipId, captureId, when) => scheduleImagesDeletion(uid, slipId, captureId, when),
    deleteExpired: (at) => deleteExpiredImages(uid, at),
  };
}

/**
 * La retención del usuario al ingresar, sobre Firestore, con lo recordado en este equipo. Quien la llama pasa los días
 * y la política de la configuración de la sesión. Sin conexión no hace nada. Devuelve cuántas imágenes borró.
 */
export async function runRetention(uid: string, now: number, opts: RetentionOptions): Promise<number> {
  if (isOffline()) return 0;
  return applyRetention(firestoreRetentionStore(uid), retentionMemo(uid), now, opts);
}
