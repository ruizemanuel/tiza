import type { Reading } from '@tiza/shared';
import type { ReadingBatchDoc, SlipDoc } from '../data/schema';
import type { RecordedReadings } from '../reading/recorded';

/*
 * "Exportar lectura grabada" de /lab (tarea 16): de las tiras de la demo leídas por la nube, el `recorded.json` que
 * la demo usa cuando se agota la cuota (demoAssets.loadRecordedReadings lo vuelve a validar al cargarlo).
 */

type BoxReading = Reading & { box: number };

const VIEWS: readonly Reading['readerId'][] = ['cloud:boxes_view', 'cloud:boxes_view_reversed'];

/**
 * La lectura grabada del ticket: por número de lista (en texto), las lecturas de nube (`IN_CLOUD`) de las dos vistas
 * de la captura vigente de cada tira, en el orden de los lotes. El árbitro, el docente, las lecturas locales, las ya
 * grabadas y las de otras capturas no entran. Una tira sin ninguna no aparece.
 */
export function recordedFromBatches(ticketId: string, slips: readonly SlipDoc[], batches: readonly ReadingBatchDoc[]): RecordedReadings {
  const out: RecordedReadings['slips'] = {};
  for (const slip of [...slips].sort((a, b) => a.seat - b.seat)) {
    const readings = batches
      .filter((b) => b.ticketId === ticketId && b.seat === slip.seat && b.captureId === slip.captureId)
      .flatMap((b) => b.readings)
      .filter((r) => r.source === 'IN_CLOUD' && VIEWS.includes(r.readerId));
    if (readings.length > 0) out[String(slip.seat)] = readings;
  }
  return { ticketId, slips: out };
}

export interface RecordedRow {
  seat: number;
  boxCount: number;
  complete: number; // casilleros con las dos vistas
  models: string[]; // en el orden de las lecturas
}

/**
 * Para revisar la exportación: por tira grabada, cuántos de sus casilleros tienen las dos vistas y con qué modelos;
 * `missing`, los números de `seats` sin lecturas grabadas (o sin tira), e `incomplete`, los que tienen alguna pero no
 * las dos vistas de cada casillero.
 */
export function recordedSummary(rec: RecordedReadings, slips: readonly SlipDoc[], seats: readonly number[]): { rows: RecordedRow[]; missing: number[]; incomplete: number[] } {
  const rows: RecordedRow[] = [];
  for (const slip of [...slips].sort((a, b) => a.seat - b.seat)) {
    const readings: BoxReading[] = rec.slips[String(slip.seat)] ?? [];
    if (readings.length === 0) continue;
    let complete = 0;
    for (let box = 1; box <= slip.boxCount; box++) {
      if (VIEWS.every((view) => readings.some((r) => r.box === box && r.readerId === view))) complete++;
    }
    rows.push({ seat: slip.seat, boxCount: slip.boxCount, complete, models: [...new Set(readings.map((r) => r.model))] });
  }
  const recorded = new Set(rows.map((r) => r.seat));
  return {
    rows,
    missing: seats.filter((seat) => !recorded.has(seat)),
    incomplete: rows.filter((r) => r.complete < r.boxCount).map((r) => r.seat),
  };
}
