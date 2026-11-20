// Sobre de la clave del curso: 0x01 ‖ nonce (12 B) ‖ cifrado AES-256-GCM ‖ etiqueta (16 B).
// Sin el byte de versión es el `combined` de CryptoKit, así iOS lo abre sin conversión.
// Los vectores de shared/vectors/crypto.json fijan el formato para los dos lados.

export const ENVELOPE_VERSION = 0x01;
export const KEY_BYTES = 32, NONCE_BYTES = 12, TAG_BYTES = 16;

const MIN_ENVELOPE_BYTES = 1 + NONCE_BYTES + TAG_BYTES; // texto vacío: 29

export type EnvelopeError = 'too_short' | 'bad_version' | 'auth_failed';

export class EnvelopeOpenError extends Error {
  readonly code: EnvelopeError;
  constructor(code: EnvelopeError) {
    super(`No se pudo abrir el sobre: ${code}`);
    this.name = 'EnvelopeOpenError';
    this.code = code;
  }
}

const encoder = new TextEncoder();
// `fatal`: un texto que no es UTF-8 válido falla en vez de llenarse de U+FFFD.
// `ignoreBOM`: una marca de orden de bytes al principio se conserva, así open(seal(t)) da t.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Copia en un ArrayBuffer propio: WebCrypto pide `BufferSource`, que en los tipos del DOM
 * no acepta un `Uint8Array` sobre un `SharedArrayBuffer`. Y así un cambio del arreglo de afuera,
 * mientras la operación espera, no la alcanza.
 */
function ownBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

/** Lanza `RangeError` si la clave del curso no tiene 32 bytes. La usan el sobre, el código de recuperación y el QR. */
export function assertClassKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) throw new RangeError(`La clave del curso tiene ${KEY_BYTES} bytes, no ${key.length}`);
}

function importKey(key: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  assertClassKey(key);
  return crypto.subtle.importKey('raw', ownBytes(key), { name: 'AES-GCM' }, false, [usage]);
}

/** 32 bytes al azar del generador del sistema. */
export function generateClassKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(KEY_BYTES));
}

/**
 * Cifra `plaintext` (UTF-8) atado a `aad`. Cada llamada sortea un nonce nuevo:
 * el parámetro `nonce` existe solo para las pruebas y los vectores.
 */
export async function seal(key: Uint8Array, plaintext: string, aad: string, nonce?: Uint8Array): Promise<Uint8Array> {
  const iv = nonce ? ownBytes(nonce) : crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  if (iv.length !== NONCE_BYTES) throw new RangeError(`El nonce tiene ${NONCE_BYTES} bytes, no ${iv.length}`);
  const cryptoKey = await importKey(key, 'encrypt');
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(aad), tagLength: TAG_BYTES * 8 },
    cryptoKey,
    encoder.encode(plaintext),
  );
  const envelope = new Uint8Array(1 + NONCE_BYTES + sealed.byteLength);
  envelope[0] = ENVELOPE_VERSION;
  envelope.set(iv, 1);
  envelope.set(new Uint8Array(sealed), 1 + NONCE_BYTES);
  return envelope;
}

/**
 * Abre un sobre de `seal`. Comprueba en este orden: largo (`too_short`), versión (`bad_version`),
 * y clave, datos asociados y bytes intactos (`auth_failed`). Lanza `EnvelopeOpenError`.
 */
export async function open(key: Uint8Array, envelope: Uint8Array, aad: string): Promise<string> {
  if (envelope.length < MIN_ENVELOPE_BYTES) throw new EnvelopeOpenError('too_short');
  if (envelope[0] !== ENVELOPE_VERSION) throw new EnvelopeOpenError('bad_version');
  const cryptoKey = await importKey(key, 'decrypt');
  const iv = ownBytes(envelope.subarray(1, 1 + NONCE_BYTES));
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(aad), tagLength: TAG_BYTES * 8 },
      cryptoKey,
      ownBytes(envelope.subarray(1 + NONCE_BYTES)),
    );
  } catch {
    throw new EnvelopeOpenError('auth_failed');
  }
  return decoder.decode(plain);
}

export function rosterAad(classId: string): string {
  return `tiza:roster:v1:${classId}`;
}

/** `seat` es un entero seguro positivo: así el `Int` de Swift escribe el mismo texto (sin `1.5`, `NaN` ni `1e+21`). */
export function noteAad(classId: string, ticketId: string, seat: number): string {
  if (!(Number.isSafeInteger(seat) && seat > 0)) throw new RangeError('El número de lista es un entero positivo');
  return `tiza:note:v1:${classId}:${ticketId}:${seat}`;
}

/** Nombres de la lista del curso. Clave: número de lista en texto ("1", "2", …). */
export interface Roster {
  names: Record<string, string>;
}

const SEAT_KEY = /^[1-9][0-9]*$/;

/** JSON `{"names":{…}}` con las claves en orden numérico ascendente, escrito a mano para fijar el orden. */
function rosterJson(roster: Roster): string {
  const entries = Object.entries(roster.names);
  for (const [seat] of entries) {
    // Sin repetir la clave: un llamador que invirtió el mapa pondría el nombre de un alumno en el mensaje.
    if (!SEAT_KEY.test(seat)) throw new RangeError('Cada clave de la lista es un número de lista: un entero positivo sin ceros a la izquierda');
  }
  entries.sort(([a], [b]) => Number(a) - Number(b));
  const body = entries.map(([seat, name]) => `${JSON.stringify(seat)}:${JSON.stringify(name)}`).join(',');
  return `{"names":{${body}}}`;
}

function isRoster(value: unknown): value is Roster {
  if (typeof value !== 'object' || value === null || !('names' in value)) return false;
  const { names } = value;
  return typeof names === 'object' && names !== null && !Array.isArray(names) && Object.values(names).every((n) => typeof n === 'string');
}

export async function sealRoster(key: Uint8Array, classId: string, roster: Roster): Promise<Uint8Array> {
  return seal(key, rosterJson(roster), rosterAad(classId));
}

export async function openRoster(key: Uint8Array, classId: string, envelope: Uint8Array): Promise<Roster> {
  const parsed: unknown = JSON.parse(await open(key, envelope, rosterAad(classId)));
  if (!isRoster(parsed)) throw new TypeError('El sobre abrió, pero no trae una lista');
  return { names: parsed.names };
}
