import { describe, expect, it } from 'vitest';
import { memoryKeyStore } from '../src/crypto/keyStore';
import { fromHex, toHex } from './helpers';

const KEY_A = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
const KEY_B = fromHex('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');

// indexedDbKeyStore se comprueba en el navegador (tarea 7): Node no trae IndexedDB.
describe('memoryKeyStore', () => {
  it('guarda, carga y lista', async () => {
    const store = memoryKeyStore();
    expect(await store.list()).toEqual([]);
    expect(await store.load('claseA')).toBeNull();
    await store.save('claseB', KEY_B);
    await store.save('claseA', KEY_A);
    expect(toHex(await store.load('claseA'))).toBe(toHex(KEY_A));
    expect(toHex(await store.load('claseB'))).toBe(toHex(KEY_B));
    expect(await store.list()).toEqual(['claseA', 'claseB']);
  });
  it('guardar otra vez el mismo curso reemplaza la clave', async () => {
    const store = memoryKeyStore();
    await store.save('claseA', KEY_A);
    await store.save('claseA', KEY_B);
    expect(toHex(await store.load('claseA'))).toBe(toHex(KEY_B));
    expect(await store.list()).toEqual(['claseA']);
  });
  it('guarda y entrega copias: cambiar un arreglo afuera no cambia la clave guardada', async () => {
    const store = memoryKeyStore();
    const key = KEY_A.slice();
    await store.save('claseA', key);
    key[0] = 0xaa;
    const loaded = await store.load('claseA');
    expect(toHex(loaded)).toBe(toHex(KEY_A));
    loaded![1] = 0xbb;
    expect(toHex(await store.load('claseA'))).toBe(toHex(KEY_A));
  });
  it('cada almacén en memoria es independiente', async () => {
    const a = memoryKeyStore();
    await a.save('claseA', KEY_A);
    expect(await memoryKeyStore().list()).toEqual([]);
  });
});
