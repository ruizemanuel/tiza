import { afterEach, describe, expect, it, vi } from 'vitest';
import { indexedDbKeyStore, memoryKeyStore } from '../src/crypto/keyStore';
import { fromHex, toHex } from './helpers';

const KEY_A = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
const KEY_B = fromHex('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');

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

/*
 * indexedDbKeyStore guarda de verdad solo en el navegador: Node no trae IndexedDB. Acá, con un IndexedDB simulado
 * mínimo, se comprueba cuándo vuelve a abrir la conexión.
 */
interface FakeConnection {
  closed: boolean;
  onclose: (() => void) | null;
  onversionchange: (() => void) | null;
  close(): void;
  createObjectStore(): void;
  transaction(): unknown;
}

/** Un pedido de IndexedDB que se cumple en la próxima vuelta del bucle. */
function fakeRequest<T>(result: () => T) {
  const req = { result: undefined as T | undefined, error: null, onsuccess: null as null | (() => void), onerror: null };
  setTimeout(() => {
    req.result = result();
    req.onsuccess?.();
  });
  return req;
}

function fakeIndexedDb() {
  const data = new Map<string, unknown>();
  const connections: FakeConnection[] = [];
  let failNextOpen = false;
  const open = vi.fn(() => {
    const req = { result: null as FakeConnection | null, error: null as DOMException | null, onsuccess: null as null | (() => void), onerror: null as null | (() => void), onupgradeneeded: null };
    if (failNextOpen) {
      failNextOpen = false;
      req.error = new DOMException('no se pudo abrir', 'UnknownError');
      setTimeout(() => req.onerror?.());
      return req;
    }
    const connection: FakeConnection = {
      closed: false,
      onclose: null,
      onversionchange: null,
      close() {
        connection.closed = true;
      },
      createObjectStore() {},
      transaction() {
        if (connection.closed) throw new DOMException('The database connection is closing.', 'InvalidStateError');
        const tx = {
          oncomplete: null as null | (() => void),
          onerror: null,
          onabort: null,
          error: null,
          objectStore: () => ({
            get: (k: string) => fakeRequest(() => data.get(k)),
            getAllKeys: () => fakeRequest(() => [...data.keys()]),
            put: (value: unknown, k: string) => {
              data.set(k, value);
              setTimeout(() => tx.oncomplete?.());
            },
          }),
        };
        return tx;
      },
    };
    connections.push(connection);
    req.result = connection;
    setTimeout(() => req.onsuccess?.());
    return req;
  });
  vi.stubGlobal('indexedDB', { open });
  return { open, connections, failOnce: () => (failNextOpen = true) };
}

describe('indexedDbKeyStore: la conexión', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('usa una sola conexión mientras sirve', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.save('claseA', KEY_A);
    expect(toHex(await store.load('claseA'))).toBe(toHex(KEY_A));
    expect(await store.list()).toEqual(['claseA']);
    expect(idb.open).toHaveBeenCalledTimes(1);
  });

  it('si el navegador cierra la conexión (close), la próxima llamada abre otra', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.save('claseA', KEY_A);
    idb.connections[0].closed = true;
    idb.connections[0].onclose?.();
    expect(toHex(await store.load('claseA'))).toBe(toHex(KEY_A));
    expect(idb.open).toHaveBeenCalledTimes(2);
  });

  it('versionchange (borrar la base en DevTools): cierra la conexión y la próxima llamada abre otra', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.load('claseA');
    idb.connections[0].onversionchange?.();
    expect(idb.connections[0].closed).toBe(true);
    await store.save('claseA', KEY_B);
    expect(toHex(await store.load('claseA'))).toBe(toHex(KEY_B));
    expect(idb.open).toHaveBeenCalledTimes(2);
  });

  it('el aviso tardío de una conexión vieja no tira la nueva', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.load('claseA');
    idb.connections[0].onversionchange?.();
    await store.load('claseA');
    idb.connections[0].onclose?.();
    await store.load('claseA');
    expect(idb.open).toHaveBeenCalledTimes(2);
  });

  it('si abrir falla, la próxima llamada vuelve a probar', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    idb.failOnce();
    await expect(store.load('claseA')).rejects.toThrow('no se pudo abrir');
    expect(await store.load('claseA')).toBeNull();
    expect(idb.open).toHaveBeenCalledTimes(2);
  });
});
