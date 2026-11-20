import { describe, expect, it } from 'vitest';
import vectors from '../../shared/vectors/crypto.json';
import { generateClassKey } from '../src/crypto/envelope';
import { decodeRecoveryCode, encodeRecoveryCode } from '../src/crypto/recoveryCode';
import { fromHex, toHex } from './helpers';

// 54 símbolos de Crockford en 9 grupos de 6.
const SHAPE = /^[0-9A-HJKMNP-TV-Z]{6}(-[0-9A-HJKMNP-TV-Z]{6}){8}$/;

describe('vectores compartidos', () => {
  it.each(vectors.recovery)('encode: $name', async (v) => {
    expect(await encodeRecoveryCode(fromHex(v.keyHex))).toBe(v.code);
  });
  it.each(vectors.recovery)('decode: $name', async (v) => {
    expect(toHex(await decodeRecoveryCode(v.code))).toBe(v.keyHex);
  });
  it.each(vectors.recoveryAliases)('decode también: $name', async (v) => {
    expect(toHex(await decodeRecoveryCode(v.input))).toBe(v.keyHex);
  });
  it.each(vectors.badRecovery)('null: $name', async (v) => {
    expect(await decodeRecoveryCode(v.code)).toBeNull();
  });
});

describe('claves al azar', () => {
  it('100 claves van y vuelven, también en minúsculas y con O, I y L', async () => {
    for (let i = 0; i < 100; i++) {
      const key = generateClassKey();
      const code = await encodeRecoveryCode(key);
      expect(code).toMatch(SHAPE);
      expect(toHex(await decodeRecoveryCode(code))).toBe(toHex(key));
      expect(toHex(await decodeRecoveryCode(code.toLowerCase()))).toBe(toHex(key));
      const aliased = code.replace(/0/g, 'O').replace(/1/g, (_, at: number) => (at % 2 ? 'I' : 'L'));
      expect(toHex(await decodeRecoveryCode(aliased))).toBe(toHex(key));
    }
  });
  it('control equivocado, una U o un largo distinto dan null', async () => {
    for (let i = 0; i < 100; i++) {
      const code = await encodeRecoveryCode(generateClassKey());
      const last = code.at(-1) === 'Z' ? 'Y' : 'Z';
      expect(await decodeRecoveryCode(code.slice(0, -1) + last)).toBeNull();
      expect(await decodeRecoveryCode(`U${code.slice(1)}`)).toBeNull();
      expect(await decodeRecoveryCode(code.slice(0, -1))).toBeNull();
      expect(await decodeRecoveryCode(`${code}0`)).toBeNull();
    }
  });
  it('rechaza codificar una clave que no es de 32 bytes', async () => {
    await expect(encodeRecoveryCode(new Uint8Array(31))).rejects.toThrow(RangeError);
  });
});
