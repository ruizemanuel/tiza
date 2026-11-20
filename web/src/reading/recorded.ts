import type { Reading } from '@tiza/shared';
import type { ReadingBatchDoc, SlipDoc } from '../data/schema';

/** Las lecturas grabadas de la demo (spec §9), por número de lista. */
export interface RecordedReadings {
  ticketId: string;
  slips: Record<string, (Reading & { box: number })[]>; // clave: número de lista
}

/**
 * El lote de lecturas grabadas para la tira, o null si la tira no es del ticket grabado, no salió de "Usar fotos de
 * ejemplo" (`sample`; así una tira propia nunca recibe los valores grabados) o no hay lecturas para su número de lista.
 * Cada lectura conserva rol, `kind`, modelo, `raw`, la marca y `ms`, con `source: 'RECORDED'`, la captura vigente y
 * `at` desde `now` en adelante, en el orden de sus `at` originales (iguales siguen iguales). Las del docente no se
 * graban: no entran.
 */
export function recordedBatch(rec: RecordedReadings, slip: SlipDoc, deviceId: string, now: number): ReadingBatchDoc | null {
  if (slip.ticketId !== rec.ticketId || slip.sample !== true) return null;
  const recorded = (Object.hasOwn(rec.slips, String(slip.seat)) ? rec.slips[String(slip.seat)] : []).filter((r) => r.kind !== 'teacher');
  if (recorded.length === 0) return null;
  const times = [...new Set(recorded.map((r) => r.at))].sort((a, b) => a - b);
  return {
    ticketId: slip.ticketId,
    seat: slip.seat,
    captureId: slip.captureId,
    deviceId,
    readings: recorded.map((r) => ({ ...r, source: 'RECORDED', at: now + times.indexOf(r.at) })),
  };
}
