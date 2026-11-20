import { describe, expect, it } from 'vitest';
import vectors from '../../shared/vectors/crypto.json';
import {
  ENVELOPE_VERSION,
  EnvelopeOpenError,
  KEY_BYTES,
  NONCE_BYTES,
  TAG_BYTES,
  assertClassKey,
  generateClassKey,
  noteAad,
  open,
  openRoster,
  rosterAad,
  seal,
  sealRoster,
  type Roster,
} from '../src/crypto/envelope';
import { fromHex, toHex } from './helpers';

// El curso de los vectores: la lista va atada a él, y las notas a él, al ticket y al número de lista.
const CLASS_ID = 'q7Hc2LmX9vRt4KpN8sWd';
const rosterVector = vectors.envelopes[0]; // lista con nombres no ASCII

/** El error con el que falla `open`, o `undefined` si abre. */
async function openError(key: Uint8Array, envelope: Uint8Array, aad: string): Promise<unknown> {
  try {
    await open(key, envelope, aad);
    return undefined;
  } catch (e) {
    return e;
  }
}

describe('vectores compartidos', () => {
  it.each(vectors.envelopes)('seal con el nonce fijo: $name', async (v) => {
    const envelope = await seal(fromHex(v.keyHex), v.plaintext, v.aad, fromHex(v.nonceHex));
    expect(toHex(envelope)).toBe(v.envelopeHex);
  });
  it.each(vectors.envelopes)('open: $name', async (v) => {
    expect(await open(fromHex(v.keyHex), fromHex(v.envelopeHex), v.aad)).toBe(v.plaintext);
  });
  it.each(vectors.tampered)('open rechaza: $name', async (v) => {
    const error = await openError(fromHex(v.keyHex), fromHex(v.envelopeHex), v.aad);
    expect(error).toBeInstanceOf(EnvelopeOpenError);
    expect(error).toMatchObject({ name: 'EnvelopeOpenError', code: v.expectError });
  });
  it('los datos asociados de los vectores salen de rosterAad y noteAad', () => {
    expect(rosterAad(CLASS_ID)).toBe(rosterVector.aad);
    expect(noteAad(CLASS_ID, 'K3F9X2A7', 17)).toBe(vectors.envelopes[1].aad);
  });
});

describe('seal y open', () => {
  it('el sobre es versión, nonce nuevo, cifrado y etiqueta', async () => {
    const key = generateClassKey();
    const a = await seal(key, 'hola', 'tiza:test');
    const b = await seal(key, 'hola', 'tiza:test');
    expect(a.length).toBe(1 + NONCE_BYTES + 4 + TAG_BYTES);
    expect(a[0]).toBe(ENVELOPE_VERSION);
    expect(toHex(a.subarray(1, 1 + NONCE_BYTES))).not.toBe(toHex(b.subarray(1, 1 + NONCE_BYTES)));
    expect(await open(key, a, 'tiza:test')).toBe('hola');
    expect(await open(key, b, 'tiza:test')).toBe('hola');
  });
  it('conserva el texto tal cual, con una marca de orden de bytes al principio', async () => {
    const key = generateClassKey();
    const text = `${String.fromCharCode(0xfeff)}hola`;
    expect(await open(key, await seal(key, text, 'tiza:test'), 'tiza:test')).toBe(text);
  });
  it('generateClassKey da 32 bytes distintos cada vez', () => {
    const a = generateClassKey();
    expect(a.length).toBe(KEY_BYTES);
    expect(toHex(a)).not.toBe(toHex(generateClassKey()));
  });
  it('rechaza una clave que no es de 32 bytes y un nonce que no es de 12', async () => {
    const envelope = fromHex(rosterVector.envelopeHex);
    await expect(seal(new Uint8Array(16), 'x', 'tiza:test')).rejects.toThrow(RangeError);
    await expect(seal(generateClassKey(), 'x', 'tiza:test', new Uint8Array(11))).rejects.toThrow(RangeError);
    await expect(open(new Uint8Array(16), envelope, rosterVector.aad)).rejects.toThrow(RangeError);
    expect(() => assertClassKey(new Uint8Array(31))).toThrow(RangeError);
    expect(() => assertClassKey(generateClassKey())).not.toThrow();
  });
  it('arma los datos asociados de la lista y de las notas', () => {
    expect(rosterAad('abc')).toBe('tiza:roster:v1:abc');
    expect(noteAad('abc', 'TEST0001', 5)).toBe('tiza:note:v1:abc:TEST0001:5');
    expect(noteAad('abc', 'TEST0001', 3)).toBe('tiza:note:v1:abc:TEST0001:3');
  });
  it.each([0, -1, 1.5, NaN, Infinity, 2 ** 53])('noteAad rechaza el número de lista %s', (seat) => {
    expect(() => noteAad('abc', 'TEST0001', seat)).toThrow(RangeError);
  });
});

describe('lista', () => {
  it('openRoster abre la lista del vector', async () => {
    const roster = await openRoster(fromHex(rosterVector.keyHex), CLASS_ID, fromHex(rosterVector.envelopeHex));
    expect(roster).toEqual(JSON.parse(rosterVector.plaintext));
  });
  it('ida y vuelta, con el JSON del vector: claves en orden numérico', async () => {
    const key = generateClassKey();
    const names: Record<string, string> = JSON.parse(rosterVector.plaintext).names;
    const shuffled: Roster = { names: { '10': names['10'], '2': names['2'], '1': names['1'] } };
    const envelope = await sealRoster(key, CLASS_ID, shuffled);
    expect(await openRoster(key, CLASS_ID, envelope)).toEqual({ names });
    expect(await open(key, envelope, rosterAad(CLASS_ID))).toBe(rosterVector.plaintext);
  });
  it('la lista vacía también va y vuelve', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, CLASS_ID, { names: {} });
    expect(await open(key, envelope, rosterAad(CLASS_ID))).toBe('{"names":{}}');
    expect(await openRoster(key, CLASS_ID, envelope)).toEqual({ names: {} });
  });
  it('la lista de un curso no abre con otro curso', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, CLASS_ID, { names: { '1': 'Ana' } });
    await expect(openRoster(key, 'otroCurso', envelope)).rejects.toMatchObject({ code: 'auth_failed' });
  });
  it('sealRoster rechaza claves que no son números de lista', async () => {
    const key = generateClassKey();
    await expect(sealRoster(key, CLASS_ID, { names: { '07': 'Ana' } })).rejects.toThrow(RangeError);
    await expect(sealRoster(key, CLASS_ID, { names: { a: 'Ana' } })).rejects.toThrow(RangeError);
    await expect(sealRoster(key, CLASS_ID, { names: { '0': 'Ana' } })).rejects.toThrow(RangeError);
  });
  it('el error de sealRoster no repite la clave mala: puede ser un nombre', async () => {
    const error: unknown = await sealRoster(generateClassKey(), CLASS_ID, { names: { 'Ana María': '1' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RangeError);
    expect((error as RangeError).message).not.toContain('Ana');
  });
  it('openRoster rechaza un sobre que abre pero no trae una lista', async () => {
    const key = generateClassKey();
    const sealed = (plaintext: string) => seal(key, plaintext, rosterAad(CLASS_ID));
    await expect(openRoster(key, CLASS_ID, await sealed('[]'))).rejects.toThrow(TypeError);
    await expect(openRoster(key, CLASS_ID, await sealed('{"names":{"1":2}}'))).rejects.toThrow(TypeError);
    await expect(openRoster(key, CLASS_ID, await sealed('{"names":'))).rejects.toThrow(SyntaxError);
  });
});
