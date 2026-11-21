import { parseReading } from '@tiza/shared';
import type { Reading } from '@tiza/shared';
import type { RecordedReadings } from '../reading/recorded';
import { DEMO_TICKET_ID } from './demoTicket';

/*
 * Lo que la demo baja de Hosting: las fotos de las 12 tiras de la clase demo (eval/sets/D, reducidas) y la lectura
 * grabada de esas mismas tiras. Los archivos los agrega el controlador en web/public/demo/ (tarea 16, paso 6); nada de
 * acá necesita que existan: una foto que no llega es una tarjeta fallida, y sin la lectura grabada la demo lee solo en
 * vivo.
 */

/**
 * Las fotos de ejemplo, en orden de lista del 1 al 12. Del iPhone 16, salvo las de la 4 y la 7, del Moto g32: los
 * recortes del iPhone de esas dos no refinan.
 */
export const DEMO_PHOTOS: string[] = Array.from({ length: 12 }, (_, i) => {
  const seat = i + 1;
  return `/demo/photos/${seat === 4 || seat === 7 ? 'motog32' : 'iphone16'}-${seat}.jpg`;
});

/** Dónde está la lectura grabada (RecordedReadings, exportada desde /lab). */
export const RECORDED_URL = '/demo/recorded.json';

/** Cuánto se espera la lectura grabada: el motor de la demo arranca recién con ella (o sin ella). */
export const RECORDED_TIMEOUT_MS = 10_000;

/** Las lecturas que se graban: las de nube de las dos vistas. El árbitro y el docente no. */
const RECORDED_ROLES: readonly Reading['readerId'][] = ['cloud:boxes_view', 'cloud:boxes_view_reversed'];

const SEAT_KEY = /^[1-9][0-9]*$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Una lectura grabada que cumple el contrato (parseReading), de un rol grabado y con `box` entero ≥ 1; si no, null. */
function recordedReading(value: unknown): (Reading & { box: number }) | null {
  if (!isObject(value)) return null;
  const { box } = value;
  if (typeof box !== 'number' || !Number.isInteger(box) || box < 1) return null;
  const reading = parseReading(value);
  return reading && RECORDED_ROLES.includes(reading.readerId) ? { ...reading, box } : null;
}

/** El archivo, validado lectura por lectura: null si no es del ticket de la demo o no trae ninguna lectura válida. */
function parseRecorded(json: unknown): RecordedReadings | null {
  if (!isObject(json) || json.ticketId !== DEMO_TICKET_ID || !isObject(json.slips)) return null;
  const slips: RecordedReadings['slips'] = {};
  for (const [seat, list] of Object.entries(json.slips)) {
    if (!SEAT_KEY.test(seat) || !Array.isArray(list)) continue;
    const readings = list.map(recordedReading).filter((r) => r !== null);
    if (readings.length > 0) slips[seat] = readings;
  }
  return Object.keys(slips).length > 0 ? { ticketId: DEMO_TICKET_ID, slips } : null;
}

/**
 * La lectura grabada de la demo, de /demo/recorded.json; null si no está (404), no hay red, no llega en
 * RECORDED_TIMEOUT_MS, no es JSON (sin el archivo, Hosting y el servidor de desarrollo devuelven la página de la app),
 * es de otro ticket o no trae ninguna lectura válida. Cada lectura inválida se descarta. El motor la usa solo con
 * tiras de "Usar fotos de ejemplo".
 */
export async function loadRecordedReadings(): Promise<RecordedReadings | null> {
  try {
    const response = await fetch(RECORDED_URL, { signal: AbortSignal.timeout(RECORDED_TIMEOUT_MS) });
    if (!response.ok) return null;
    return parseRecorded(JSON.parse(await response.text()));
  } catch {
    return null; // sin red, a destiempo o no es JSON: la demo lee solo en vivo
  }
}
