// Texto del QR que lleva la clave del curso al teléfono: `TIZAKEY1:<classId>:<clave en base64url sin relleno>`.
// Los vectores de shared/vectors/crypto.json lo fijan, para que Swift acepte y rechace lo mismo.
import { KEY_BYTES } from './envelope';

const PREFIX = 'TIZAKEY1';
const CLASS_ID = /^[A-Za-z0-9]{1,64}$/;
// 43 caracteres = ceil(256 / 6): 258 bits, los 2 últimos en cero.
// Sin la bandera `m`, `$` es el final del texto: un salto de línea al final no pasa.
const PAYLOAD = /^TIZAKEY1:([A-Za-z0-9]{1,64}):([A-Za-z0-9_-]{43})$/;
const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function toBase64Url(key: Uint8Array): string {
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of key) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += BASE64URL[(acc >> bits) & 63];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE64URL[acc << (6 - bits)];
  return out;
}

/** Los 32 bytes de 43 caracteres base64url ya validados, o `null` si los 2 bits sobrantes no son cero. */
function fromBase64Url(text: string): Uint8Array | null {
  const key = new Uint8Array(KEY_BYTES);
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (const ch of text) {
    acc = (acc << 6) | BASE64URL.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      key[at++] = (acc >> bits) & 0xff;
    }
    acc &= (1 << bits) - 1;
  }
  return acc === 0 ? key : null;
}

export function encodeLinkPayload(classId: string, key: Uint8Array): string {
  if (!CLASS_ID.test(classId)) throw new RangeError('classId: de 1 a 64 caracteres alfanuméricos');
  if (key.length !== KEY_BYTES) throw new RangeError(`La clave del curso tiene ${KEY_BYTES} bytes, no ${key.length}`);
  return `${PREFIX}:${classId}:${toBase64Url(key)}`;
}

/** Curso y clave del texto, o `null` si no tiene exactamente el formato, con el último carácter canónico. */
export function decodeLinkPayload(text: string): { classId: string; key: Uint8Array } | null {
  const match = PAYLOAD.exec(text);
  if (!match) return null;
  const key = fromBase64Url(match[2]);
  return key && { classId: match[1], key };
}
