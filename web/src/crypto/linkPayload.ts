// Text of the QR that carries the class key to the phone: `TIZAKEY1:<classId>:<key in base64url without padding>`.
// The vectors in shared/vectors/crypto.json fix it, so Swift accepts and rejects the same things.
import { KEY_BYTES, assertClassKey } from './envelope';

const PREFIX = 'TIZAKEY1';
const CLASS_ID_PATTERN = '[A-Za-z0-9]{1,64}';
const CLASS_ID = new RegExp(`^${CLASS_ID_PATTERN}$`);
// 43 characters = ceil(256 / 6): 258 bits, the last 2 zero.
// Without the `m` flag, `$` is the end of the text: a trailing line break does not pass.
const PAYLOAD = new RegExp(`^${PREFIX}:(${CLASS_ID_PATTERN}):([A-Za-z0-9_-]{43})$`);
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

/** The 32 bytes from 43 already validated base64url characters, or `null` if the 2 leftover bits are not zero. */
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
  if (!CLASS_ID.test(classId)) throw new RangeError('classId: 1 to 64 alphanumeric characters');
  assertClassKey(key);
  return `${PREFIX}:${classId}:${toBase64Url(key)}`;
}

/** Class and key from the text, or `null` if it does not have exactly the format, with the last character canonical. */
export function decodeLinkPayload(text: string): { classId: string; key: Uint8Array } | null {
  const match = PAYLOAD.exec(text);
  if (!match) return null;
  const key = fromBase64Url(match[2]);
  return key && { classId: match[1], key };
}
