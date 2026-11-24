import { appendReadings } from '../../data/repo';
import { teacherReading } from './reviewQueue';
import type { ReviewItem } from './reviewQueue';

/**
 * The teacher's answer for a box, that of the review and that of the evidence grid: a new batch with a teacher's
 * reading (`teacherReading`), tied to the slip's current capture and to this device. It is fulfilled when the batch is
 * in the local cache; if it could not be written on the device, it throws.
 */
export function saveTeacherReading(
  uid: string,
  ticketId: string,
  deviceId: string,
  item: Pick<ReviewItem, 'seat' | 'captureId' | 'question'>,
  raw: string,
  mark: 'illegible' | null,
): Promise<void> {
  return appendReadings(uid, {
    ticketId,
    seat: item.seat,
    captureId: item.captureId,
    deviceId,
    readings: [{ ...teacherReading(raw, mark, Date.now()), box: item.question }],
  });
}
