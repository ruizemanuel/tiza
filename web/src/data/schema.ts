import { parseReading } from '@tiza/shared';
import type { AttemptLog, GroupKey, ImagePreference, Misconception, Reading, TicketContent } from '@tiza/shared';

/*
 * Los documentos de Firestore, todos bajo `users/{uid}/`. Las fechas son milisegundos desde la época, con el reloj
 * del cliente. Los bytes se ven acá como Uint8Array: el repositorio los convierte a `Bytes` y de vuelta.
 *
 *   classes/{id automático}      ClassDoc
 *   tickets/{ticketId}           TicketDoc (el id de 8 caracteres del QR)
 *   slips/{slipId}               SlipDoc
 *   slipImages/{slipId}          SlipImagesDoc
 *   readings/{id automático}     ReadingBatchDoc
 *   devices/{deviceId}           DeviceDoc
 *   suggestions/{id automático}  SuggestionDoc
 *   plans/{ticketId}             PlanDoc
 *   notes/{ticketId}-{seat}      NoteDoc
 *   meta/settings                SettingsDoc
 *   meta/usage                   UsageDoc
 */

/** El id de la tira (y de su documento de imágenes) de un alumno en un ticket. */
export function slipId(ticketId: string, seat: number): string {
  return `${ticketId}-${seat}`;
}

export interface ClassDoc {
  name: string;
  grade: string;
  language: 'es' | 'en';
  seatCount: number;
  roster: Uint8Array | null; // la lista número ↔ nombre, cifrada con la clave del curso
  createdAt: number;
  demo: boolean;
}

export interface TicketDoc extends TicketContent {
  classId: string;
  status: 'draft' | 'approved';
  layoutId: 'T1';
  createdAt: number;
  approvedAt: number | null;
  generatedBy: { source: 'IN_CLOUD' | 'RECORDED'; model: string } | null;
  groupOverrides: Record<string, GroupKey>; // número de lista → grupo al que lo movió el docente
  demo: boolean;
}

export interface SlipDoc {
  ticketId: string;
  seat: number;
  captureId: string;
  capturedAt: number;
  capturedBy: string; // deviceId
  boxCount: number;
  refined: boolean;
  cropFlags: boolean[];
  boxFit: ('box' | 'slip')[];
  sample: boolean; // capturada con "Usar fotos de ejemplo" (tarea 16)
  claim: { deviceId: string; until: number } | null;
  attempts: { captureId: string; log: AttemptLog; exhaustedBoxes: number[] }; // de otra captura: se descarta
  cloudRearm?: CloudRearm | null; // el último "Leer ahora en la nube" (reading/rearm.ts); ausente en las tiras de antes
}

/**
 * Lo que vuelve a armar un "Leer ahora en la nube": cada clave de nube agotada de la captura `captureId` en el momento
 * del pedido, con su cuenta y su `nextAt` (la hora del intento que la agotó). Lo escribe la página; el motor lo aplica.
 */
export interface CloudRearm {
  captureId: string;
  keys: Record<string, { count: number; nextAt: number }>;
}

export interface SlipImagesDoc {
  ticketId: string;
  seat: number;
  captureId: string;
  boxesView: Uint8Array;
  boxesViewReversed: Uint8Array;
  boxes: Uint8Array[];
  deleteAfter: number | null;
}

export interface ReadingBatchDoc {
  ticketId: string;
  seat: number;
  captureId: string;
  deviceId: string;
  readings: (Reading & { box: number })[];
}

export interface DeviceDoc {
  kind: 'web_desktop' | 'web_mobile' | 'ios';
  canReadLocal: boolean;
  lastActiveAt: number;
}

/** Se guarda con merge (`saveSettings`): el documento puede tener solo los campos que el docente cambió. */
export interface SettingsDoc {
  imagePreference: ImagePreference;
  uiLanguage: 'en' | 'es';
}

export interface SuggestionDoc {
  ticketId: string;
  question: number;
  answer: string;
  misconceptionId: string | null;
  newMisconception: Omit<Misconception, 'id'> | null;
  status: 'suggested' | 'confirmed' | 'rejected';
  source: 'IN_CLOUD';
  model: string;
}

export interface PlanDoc {
  ticketId: string;
  plan: unknown; // la salida de plan_reteach (PlanReteachOutput); quien la lee la pasa por su parser
  source: 'IN_CLOUD';
  model: string;
  createdAt: number;
}

export interface NoteDoc {
  ticketId: string;
  classId: string;
  seat: number;
  sealed: Uint8Array; // el texto cifrado con la clave del curso
  kind: 'personal' | 'template';
  source: 'ON_DEVICE' | 'IN_CLOUD';
  createdAt: number;
}

export interface UsageDoc {
  day: string;
  calls: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * Un lote de lecturas tal como llega de Firestore (de este equipo o de otro), o null si le falta `ticketId`, `seat`,
 * `captureId`, `deviceId` o la lista `readings`. Cada lectura pasa por `parseReading` y necesita un `box` entero
 * mayor o igual a 1; las que no cumplen se descartan y se cuentan en `dropped`. Devuelve objetos nuevos con solo los
 * campos del contrato.
 */
export function parseReadingBatch(data: unknown): { batch: ReadingBatchDoc; dropped: number } | null {
  if (!isObject(data)) return null;
  const { ticketId, seat, captureId, deviceId, readings } = data;
  if (!isText(ticketId) || !isPositiveInteger(seat) || !isText(captureId) || !isText(deviceId)) return null;
  if (!Array.isArray(readings)) return null;

  const kept: ReadingBatchDoc['readings'] = [];
  for (const value of readings) {
    const reading = parseBoxReading(value);
    if (reading) kept.push(reading);
  }
  return { batch: { ticketId, seat, captureId, deviceId, readings: kept }, dropped: readings.length - kept.length };
}

function parseBoxReading(value: unknown): (Reading & { box: number }) | null {
  if (!isObject(value) || !isPositiveInteger(value.box)) return null;
  const reading = parseReading(value);
  return reading ? { ...reading, box: value.box } : null;
}

/**
 * Las lecturas de la captura vigente de la tira, por casillero y en orden ascendente de casillero. Descarta las de
 * otras capturas, otros alumnos u otros tickets. Dentro de un casillero quedan en el orden de los lotes; `resolveBox`
 * las ordena por su cuenta. Las lecturas van sin `box`.
 */
export function currentReadings(slip: SlipDoc, batches: readonly ReadingBatchDoc[]): Map<number, Reading[]> {
  const byBox = new Map<number, Reading[]>();
  for (const batch of batches) {
    if (batch.ticketId !== slip.ticketId || batch.seat !== slip.seat || batch.captureId !== slip.captureId) continue;
    for (const { box, ...reading } of batch.readings) {
      const list = byBox.get(box);
      if (list) list.push(reading);
      else byBox.set(box, [reading]);
    }
  }
  return new Map([...byBox.entries()].sort(([a], [b]) => a - b));
}

/**
 * Si este equipo puede reclamar la tira para leerla: `stale` si `captureId` ya no es la captura vigente; `taken` si
 * otro equipo la tiene con un plazo que vence después de `now`; si no, `claim` (sin reclamo, con uno propio o con
 * uno vencido).
 */
export function claimDecision(slip: SlipDoc, captureId: string, deviceId: string, now: number): 'claim' | 'taken' | 'stale' {
  if (slip.captureId !== captureId) return 'stale';
  const claim = slip.claim;
  if (claim && claim.deviceId !== deviceId && claim.until > now) return 'taken';
  return 'claim';
}
