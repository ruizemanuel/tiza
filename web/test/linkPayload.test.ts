import { describe, expect, it } from 'vitest';
import vectors from '../../shared/vectors/crypto.json';
import { generateClassKey } from '../src/crypto/envelope';
import { decodeLinkPayload, encodeLinkPayload } from '../src/crypto/linkPayload';
import { fromHex, toHex } from './helpers';

/** El resultado de decodeLinkPayload con la clave en hexadecimal, para comparar. */
function decodedHex(text: string): { classId: string; keyHex: string | null } | null {
  const link = decodeLinkPayload(text);
  return link && { classId: link.classId, keyHex: toHex(link.key) };
}

describe('vectores compartidos', () => {
  it.each(vectors.link)('encode: $name', (v) => {
    expect(encodeLinkPayload(v.classId, fromHex(v.keyHex))).toBe(v.payload);
  });
  it.each(vectors.link)('decode: $name', (v) => {
    expect(decodedHex(v.payload)).toEqual({ classId: v.classId, keyHex: v.keyHex });
  });
  it.each(vectors.badLink)('null: $name', (v) => {
    expect(decodeLinkPayload(v.text)).toBeNull();
  });
});

describe('ida y vuelta', () => {
  it('con claves al azar', () => {
    for (let i = 0; i < 100; i++) {
      const key = generateClassKey();
      const payload = encodeLinkPayload('q7Hc2LmX9vRt4KpN8sWd', key);
      expect(payload).toMatch(/^TIZAKEY1:q7Hc2LmX9vRt4KpN8sWd:[A-Za-z0-9_-]{43}$/);
      expect(decodedHex(payload)).toEqual({ classId: 'q7Hc2LmX9vRt4KpN8sWd', keyHex: toHex(key) });
    }
  });
  it('prefijo, largo o caracteres inválidos dan null', () => {
    const payload = encodeLinkPayload('abc', generateClassKey());
    expect(decodeLinkPayload(payload.replace('TIZAKEY1', 'TIZAKEY0'))).toBeNull();
    expect(decodeLinkPayload(payload.slice(0, -1))).toBeNull();
    expect(decodeLinkPayload(`${payload}A`)).toBeNull();
    expect(decodeLinkPayload(`${payload.slice(0, -2)}.${payload.at(-1)}`)).toBeNull();
    expect(decodeLinkPayload(payload.replace('abc', 'a.c'))).toBeNull();
  });
  it('encode rechaza un classId o una clave fuera de formato', () => {
    const key = generateClassKey();
    expect(() => encodeLinkPayload('', key)).toThrow(RangeError);
    expect(() => encodeLinkPayload('a-b', key)).toThrow(RangeError);
    expect(() => encodeLinkPayload('a'.repeat(65), key)).toThrow(RangeError);
    expect(() => encodeLinkPayload('abc', new Uint8Array(31))).toThrow(RangeError);
  });
});
