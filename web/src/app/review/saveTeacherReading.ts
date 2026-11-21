import { appendReadings } from '../../data/repo';
import { teacherReading } from './reviewQueue';
import type { ReviewItem } from './reviewQueue';

/**
 * La respuesta del docente para un casillero, la de la revisión y la de la grilla de evidencia: un lote nuevo con una
 * lectura del docente (`teacherReading`), atado a la captura vigente de la tira y a este equipo. Se cumple cuando el
 * lote quedó en la caché local; si no se pudo escribir en el equipo, lanza.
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
