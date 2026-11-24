import type { Reading } from '@tiza/shared';
import type { ReadingBatchDoc, SlipDoc } from '../data/schema';

/** The demo's recorded readings (spec §9), by seat number. */
export interface RecordedReadings {
  ticketId: string;
  slips: Record<string, (Reading & { box: number })[]>; // key: seat number
}

/**
 * The batch of recorded readings for the slip, or null if the slip is not from the recorded ticket, did not come from
 * "Use sample photos" (`sample`; that way an own slip never receives the recorded values) or there are no readings for
 * its seat number. Each reading keeps role, `kind`, model, `raw`, the mark and `ms`, with `source: 'RECORDED'`, the
 * current capture and `at` from `now` on, in the order of their original `at` (equal ones stay equal). The teacher's
 * are not recorded: they do not enter.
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
