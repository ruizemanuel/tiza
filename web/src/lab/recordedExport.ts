import type { Reading } from '@tiza/shared';
import type { ReadingBatchDoc, SlipDoc } from '../data/schema';
import type { RecordedReadings } from '../reading/recorded';

/*
 * "Export recorded reading" of /lab (task 16): from the demo slips read through the cloud, the `recorded.json` that
 * the demo uses when the quota runs out (demoAssets.loadRecordedReadings validates it again when it loads it).
 */

type BoxReading = Reading & { box: number };

const VIEWS: readonly Reading['readerId'][] = ['cloud:boxes_view', 'cloud:boxes_view_reversed'];

/**
 * The recorded reading of the ticket: by seat number (as text), the cloud readings (`IN_CLOUD`) of the two views of
 * the current capture of each slip, in the order of the batches. The arbiter, the teacher, the local readings, the
 * already recorded ones and those of other captures are left out. A slip with none does not appear.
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
  complete: number; // boxes with both views
  models: string[]; // in the order of the readings
}

/**
 * To check the export: per recorded slip, how many of its boxes have both views and with which models;
 * `missing`, the numbers in `seats` without recorded readings (or without a slip), and `incomplete`, those that have
 * some but not both views of every box.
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
