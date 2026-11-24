// Envelope for the class key: 0x01 ‖ nonce (12 B) ‖ AES-256-GCM ciphertext ‖ tag (16 B).
// Without the version byte it is CryptoKit's `combined`, so iOS opens it without conversion.
// The vectors in shared/vectors/crypto.json fix the format for both sides.

export const ENVELOPE_VERSION = 0x01;
export const KEY_BYTES = 32, NONCE_BYTES = 12, TAG_BYTES = 16;

const MIN_ENVELOPE_BYTES = 1 + NONCE_BYTES + TAG_BYTES; // empty text: 29

export type EnvelopeError = 'too_short' | 'bad_version' | 'auth_failed';

export class EnvelopeOpenError extends Error {
  readonly code: EnvelopeError;
  constructor(code: EnvelopeError) {
    super(`Could not open the envelope: ${code}`);
    this.name = 'EnvelopeOpenError';
    this.code = code;
  }
}

const encoder = new TextEncoder();
// `fatal`: a text that is not valid UTF-8 fails instead of filling up with U+FFFD.
// `ignoreBOM`: a byte order mark at the start is kept, so open(seal(t)) gives t.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Copies into its own ArrayBuffer: WebCrypto asks for `BufferSource`, which in the DOM types
 * does not accept a `Uint8Array` over a `SharedArrayBuffer`. And so a change to the outside array,
 * while the operation waits, does not reach it.
 */
function ownBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

/** Throws `RangeError` if the class key is not 32 bytes. The envelope, the recovery code and the QR use it. */
export function assertClassKey(key: Uint8Array): void {
  if (key.length !== KEY_BYTES) throw new RangeError(`The class key must have ${KEY_BYTES} bytes, not ${key.length}`);
}

function importKey(key: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  assertClassKey(key);
  return crypto.subtle.importKey('raw', ownBytes(key), { name: 'AES-GCM' }, false, [usage]);
}

/** 32 random bytes from the system generator. */
export function generateClassKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(KEY_BYTES));
}

/**
 * Encrypts `plaintext` (UTF-8) bound to `aad`. Each call draws a new nonce:
 * the `nonce` parameter exists only for tests and vectors.
 */
export async function seal(key: Uint8Array, plaintext: string, aad: string, nonce?: Uint8Array): Promise<Uint8Array> {
  const iv = nonce ? ownBytes(nonce) : crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  if (iv.length !== NONCE_BYTES) throw new RangeError(`The nonce must have ${NONCE_BYTES} bytes, not ${iv.length}`);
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
 * Opens an envelope from `seal`. It checks in this order: length (`too_short`), version (`bad_version`),
 * and key, associated data and intact bytes (`auth_failed`). Throws `EnvelopeOpenError`.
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

/** `seat` is a positive safe integer: that way Swift's `Int` writes the same text (no `1.5`, `NaN` or `1e+21`). */
export function noteAad(classId: string, ticketId: string, seat: number): string {
  if (!(Number.isSafeInteger(seat) && seat > 0)) throw new RangeError('The seat number is a positive integer');
  return `tiza:note:v1:${classId}:${ticketId}:${seat}`;
}

/** Names of the class roster. Key: seat number as text ("1", "2", …). */
export interface Roster {
  names: Record<string, string>;
}

const SEAT_KEY = /^[1-9][0-9]*$/;

/** JSON `{"names":{…}}` with the keys in ascending numeric order, written by hand to fix the order. */
function rosterJson(roster: Roster): string {
  const entries = Object.entries(roster.names);
  for (const [seat] of entries) {
    // Without repeating the key: a caller that inverted the map would put a student's name in the message.
    if (!SEAT_KEY.test(seat)) throw new RangeError('Each key of the roster is a seat number: a positive integer without leading zeros');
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
  if (!isRoster(parsed)) throw new TypeError('The envelope opened, but it does not hold a roster');
  return { names: parsed.names };
}
