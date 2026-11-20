// Código de recuperación impreso de la clave del curso, en el alfabeto de Crockford.
// Los 256 bits de la clave, del más significativo al menos significativo, con 4 bits en cero al final,
// dan 52 símbolos; les siguen 2 de control, los primeros 10 bits de SHA-256 de la clave.
// 54 símbolos en 9 grupos de 6 separados por '-'. Los vectores de shared/vectors/crypto.json lo fijan.
import { KEY_BYTES } from './envelope';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DATA_SYMBOLS = 52; // ceil(256 / 5): 260 bits, los 4 últimos en cero
const CODE_SYMBOLS = DATA_SYMBOLS + 2;
const GROUP = 6;
// Valor de cada símbolo que se acepta al leer: el alfabeto, y las letras que se confunden con dígitos al copiar.
const SYMBOL_VALUES = new Map<string, number>([...ALPHABET].map((symbol, value) => [symbol, value]));
SYMBOL_VALUES.set('O', 0).set('I', 1).set('L', 1);

/** Los primeros 10 bits de SHA-256 de la clave. */
async function checkBits(key: Uint8Array): Promise<number> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(key)));
  return (digest[0] << 2) | (digest[1] >> 6);
}

export async function encodeRecoveryCode(key: Uint8Array): Promise<string> {
  if (key.length !== KEY_BYTES) throw new RangeError(`La clave del curso tiene ${KEY_BYTES} bytes, no ${key.length}`);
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
  values.push(acc << (5 - bits)); // 256 = 51 · 5 + 1: el último bit de la clave y 4 de relleno en cero
  const check = await checkBits(key);
  values.push(check >> 5, check & 31);
  const symbols = values.map((v) => ALPHABET[v]).join('');
  const groups: string[] = [];
  for (let i = 0; i < CODE_SYMBOLS; i += GROUP) groups.push(symbols.slice(i, i + GROUP));
  return groups.join('-');
}

/**
 * La clave del código, o `null`. Ignora guiones y espacios, no distingue mayúsculas (solo ASCII),
 * lee `O` como `0` e `I` y `L` como `1`. Cualquier otro carácter, otro largo, relleno distinto de cero
 * o un control que no coincide dan `null`.
 */
export async function decodeRecoveryCode(code: string): Promise<Uint8Array | null> {
  const values: number[] = [];
  for (const ch of code) {
    if (ch === '-' || ch === ' ') continue;
    // Solo a-z pasa a mayúsculas: toUpperCase sobre todo Unicode convertiría 'ı' en 'I' y 'ß' en 'SS'.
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
  if (acc !== 0) return null; // los 4 bits de relleno
  const check = (values[DATA_SYMBOLS] << 5) | values[DATA_SYMBOLS + 1];
  return check === (await checkBits(key)) ? key : null;
}
