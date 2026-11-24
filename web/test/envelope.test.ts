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

// The class of the vectors: the roster is bound to it, and the notes to it, the ticket and the seat number.
const CLASS_ID = 'q7Hc2LmX9vRt4KpN8sWd';
const rosterVector = vectors.envelopes[0]; // roster with non-ASCII names

/** The error that `open` fails with, or `undefined` if it opens. */
async function openError(key: Uint8Array, envelope: Uint8Array, aad: string): Promise<unknown> {
  try {
    await open(key, envelope, aad);
    return undefined;
  } catch (e) {
    return e;
  }
}

describe('shared vectors', () => {
  it.each(vectors.envelopes)('seal with the fixed nonce: $name', async (v) => {
    const envelope = await seal(fromHex(v.keyHex), v.plaintext, v.aad, fromHex(v.nonceHex));
    expect(toHex(envelope)).toBe(v.envelopeHex);
  });
  it.each(vectors.envelopes)('open: $name', async (v) => {
    expect(await open(fromHex(v.keyHex), fromHex(v.envelopeHex), v.aad)).toBe(v.plaintext);
  });
  it.each(vectors.tampered)('open rejects: $name', async (v) => {
    const error = await openError(fromHex(v.keyHex), fromHex(v.envelopeHex), v.aad);
    expect(error).toBeInstanceOf(EnvelopeOpenError);
    expect(error).toMatchObject({ name: 'EnvelopeOpenError', code: v.expectError });
  });
  it('the associated data of the vectors come from rosterAad and noteAad', () => {
    expect(rosterAad(CLASS_ID)).toBe(rosterVector.aad);
    expect(noteAad(CLASS_ID, 'K3F9X2A7', 17)).toBe(vectors.envelopes[1].aad);
  });
});

describe('seal and open', () => {
  it('the envelope is version, fresh nonce, ciphertext and tag', async () => {
    const key = generateClassKey();
    const a = await seal(key, 'hola', 'tiza:test');
    const b = await seal(key, 'hola', 'tiza:test');
    expect(a.length).toBe(1 + NONCE_BYTES + 4 + TAG_BYTES);
    expect(a[0]).toBe(ENVELOPE_VERSION);
    expect(toHex(a.subarray(1, 1 + NONCE_BYTES))).not.toBe(toHex(b.subarray(1, 1 + NONCE_BYTES)));
    expect(await open(key, a, 'tiza:test')).toBe('hola');
    expect(await open(key, b, 'tiza:test')).toBe('hola');
  });
  it('keeps the text as is, with a byte order mark at the start', async () => {
    const key = generateClassKey();
    const text = `${String.fromCharCode(0xfeff)}hola`;
    expect(await open(key, await seal(key, text, 'tiza:test'), 'tiza:test')).toBe(text);
  });
  it('generateClassKey gives 32 different bytes every time', () => {
    const a = generateClassKey();
    expect(a.length).toBe(KEY_BYTES);
    expect(toHex(a)).not.toBe(toHex(generateClassKey()));
  });
  it('rejects a key that is not 32 bytes and a nonce that is not 12', async () => {
    const envelope = fromHex(rosterVector.envelopeHex);
    await expect(seal(new Uint8Array(16), 'x', 'tiza:test')).rejects.toThrow(RangeError);
    await expect(seal(generateClassKey(), 'x', 'tiza:test', new Uint8Array(11))).rejects.toThrow(RangeError);
    await expect(open(new Uint8Array(16), envelope, rosterVector.aad)).rejects.toThrow(RangeError);
    expect(() => assertClassKey(new Uint8Array(31))).toThrow(RangeError);
    expect(() => assertClassKey(generateClassKey())).not.toThrow();
  });
  it('builds the associated data of the roster and of the notes', () => {
    expect(rosterAad('abc')).toBe('tiza:roster:v1:abc');
    expect(noteAad('abc', 'TEST0001', 5)).toBe('tiza:note:v1:abc:TEST0001:5');
    expect(noteAad('abc', 'TEST0001', 3)).toBe('tiza:note:v1:abc:TEST0001:3');
  });
  it.each([0, -1, 1.5, NaN, Infinity, 2 ** 53])('noteAad rejects the seat number %s', (seat) => {
    expect(() => noteAad('abc', 'TEST0001', seat)).toThrow(RangeError);
  });
});

describe('roster', () => {
  it('openRoster opens the roster of the vector', async () => {
    const roster = await openRoster(fromHex(rosterVector.keyHex), CLASS_ID, fromHex(rosterVector.envelopeHex));
    expect(roster).toEqual(JSON.parse(rosterVector.plaintext));
  });
  it('round trip, with the vector JSON: keys in numeric order', async () => {
    const key = generateClassKey();
    const names: Record<string, string> = JSON.parse(rosterVector.plaintext).names;
    const shuffled: Roster = { names: { '10': names['10'], '2': names['2'], '1': names['1'] } };
    const envelope = await sealRoster(key, CLASS_ID, shuffled);
    expect(await openRoster(key, CLASS_ID, envelope)).toEqual({ names });
    expect(await open(key, envelope, rosterAad(CLASS_ID))).toBe(rosterVector.plaintext);
  });
  it('the empty roster also goes and comes back', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, CLASS_ID, { names: {} });
    expect(await open(key, envelope, rosterAad(CLASS_ID))).toBe('{"names":{}}');
    expect(await openRoster(key, CLASS_ID, envelope)).toEqual({ names: {} });
  });
  it('the roster of one class does not open with another class', async () => {
    const key = generateClassKey();
    const envelope = await sealRoster(key, CLASS_ID, { names: { '1': 'Ana' } });
    await expect(openRoster(key, 'otherClass', envelope)).rejects.toMatchObject({ code: 'auth_failed' });
  });
  it('sealRoster rejects keys that are not seat numbers', async () => {
    const key = generateClassKey();
    await expect(sealRoster(key, CLASS_ID, { names: { '07': 'Ana' } })).rejects.toThrow(RangeError);
    await expect(sealRoster(key, CLASS_ID, { names: { a: 'Ana' } })).rejects.toThrow(RangeError);
    await expect(sealRoster(key, CLASS_ID, { names: { '0': 'Ana' } })).rejects.toThrow(RangeError);
  });
  it('the error of sealRoster does not repeat the bad key: it can be a name', async () => {
    const error: unknown = await sealRoster(generateClassKey(), CLASS_ID, { names: { 'Ana María': '1' } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RangeError);
    expect((error as RangeError).message).not.toContain('Ana');
  });
  it('openRoster rejects an envelope that opens but does not carry a roster', async () => {
    const key = generateClassKey();
    const sealed = (plaintext: string) => seal(key, plaintext, rosterAad(CLASS_ID));
    await expect(openRoster(key, CLASS_ID, await sealed('[]'))).rejects.toThrow(TypeError);
    await expect(openRoster(key, CLASS_ID, await sealed('{"names":{"1":2}}'))).rejects.toThrow(TypeError);
    await expect(openRoster(key, CLASS_ID, await sealed('{"names":'))).rejects.toThrow(SyntaxError);
  });
});
