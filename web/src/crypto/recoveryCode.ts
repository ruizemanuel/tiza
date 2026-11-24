// Printed recovery code for the class key, in the Crockford alphabet.
// The key's 256 bits, from most to least significant, with 4 zero bits at the end,
// give 52 symbols; 2 check symbols follow, the first 10 bits of the key's SHA-256.
// 54 symbols in 9 groups of 6 separated by '-'. The vectors in shared/vectors/crypto.json fix it.
import { KEY_BYTES, assertClassKey } from './envelope';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DATA_SYMBOLS = 52; // ceil(256 / 5): 260 bits, the last 4 zero
const CODE_SYMBOLS = DATA_SYMBOLS + 2;
const GROUP = 6;
// Value of each symbol accepted when reading: the alphabet, and the letters that get confused with digits when copying.
const SYMBOL_VALUES = new Map<string, number>([...ALPHABET].map((symbol, value) => [symbol, value]));
SYMBOL_VALUES.set('O', 0).set('I', 1).set('L', 1);

/** The first 10 bits of the key's SHA-256. */
async function checkBits(key: Uint8Array): Promise<number> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(key)));
  return (digest[0] << 2) | (digest[1] >> 6);
}

export async function encodeRecoveryCode(key: Uint8Array): Promise<string> {
  assertClassKey(key);
  const values: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const byte of key) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      values.push((acc >> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  values.push(acc << (5 - bits)); // 256 = 51 · 5 + 1: the key's last bit and 4 zero padding bits
  const check = await checkBits(key);
  values.push(check >> 5, check & 31);
  const symbols = values.map((v) => ALPHABET[v]).join('');
  const groups: string[] = [];
  for (let i = 0; i < CODE_SYMBOLS; i += GROUP) groups.push(symbols.slice(i, i + GROUP));
  return groups.join('-');
}

/**
 * The key from the code, or `null`. It ignores hyphens and spaces, is case-insensitive (ASCII only),
 * reads `O` as `0` and `I` and `L` as `1`. Any other character, another length, non-zero padding
 * or a check that does not match give `null`.
 */
export async function decodeRecoveryCode(code: string): Promise<Uint8Array | null> {
  const values: number[] = [];
  for (const ch of code) {
    if (ch === '-' || ch === ' ') continue;
    // Only a-z is uppercased: toUpperCase over all of Unicode would turn 'ı' into 'I' and 'ß' into 'SS'.
    const value = SYMBOL_VALUES.get(ch >= 'a' && ch <= 'z' ? ch.toUpperCase() : ch);
    if (value === undefined) return null;
    values.push(value);
  }
  if (values.length !== CODE_SYMBOLS) return null;

  const key = new Uint8Array(KEY_BYTES);
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (const value of values.slice(0, DATA_SYMBOLS)) {
    acc = (acc << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[at++] = (acc >> bits) & 0xff;
    }
    acc &= (1 << bits) - 1;
  }
  if (acc !== 0) return null; // the 4 padding bits
  const check = (values[DATA_SYMBOLS] << 5) | values[DATA_SYMBOLS + 1];
  return check === (await checkBits(key)) ? key : null;
}
