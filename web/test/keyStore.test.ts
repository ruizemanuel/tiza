import { afterEach, describe, expect, it, vi } from 'vitest';
import { indexedDbKeyStore, memoryKeyStore } from '../src/crypto/keyStore';
import { fromHex, toHex } from './helpers';

const KEY_A = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
const KEY_B = fromHex('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');

describe('memoryKeyStore', () => {
  it('saves, loads and lists', async () => {
    const store = memoryKeyStore();
    expect(await store.list()).toEqual([]);
    expect(await store.load('classA')).toBeNull();
    await store.save('classB', KEY_B);
    await store.save('classA', KEY_A);
    expect(toHex(await store.load('classA'))).toBe(toHex(KEY_A));
    expect(toHex(await store.load('classB'))).toBe(toHex(KEY_B));
    expect(await store.list()).toEqual(['classA', 'classB']);
  });
  it('saving the same class again replaces the key', async () => {
    const store = memoryKeyStore();
    await store.save('classA', KEY_A);
    await store.save('classA', KEY_B);
    expect(toHex(await store.load('classA'))).toBe(toHex(KEY_B));
    expect(await store.list()).toEqual(['classA']);
  });
  it('saves and hands out copies: changing an array outside does not change the stored key', async () => {
    const store = memoryKeyStore();
    const key = KEY_A.slice();
    await store.save('classA', key);
    key[0] = 0xaa;
    const loaded = await store.load('classA');
    expect(toHex(loaded)).toBe(toHex(KEY_A));
    loaded![1] = 0xbb;
    expect(toHex(await store.load('classA'))).toBe(toHex(KEY_A));
  });
  it('each in-memory store is independent', async () => {
    const a = memoryKeyStore();
    await a.save('classA', KEY_A);
    expect(await memoryKeyStore().list()).toEqual([]);
  });
});

/*
 * indexedDbKeyStore really stores only in the browser: Node has no IndexedDB. Here, with a minimal mocked IndexedDB,
 * it is checked when it opens the connection again.
 */
interface FakeConnection {
  closed: boolean;
  onclose: (() => void) | null;
  onversionchange: (() => void) | null;
  close(): void;
  createObjectStore(): void;
  transaction(): unknown;
}

/** An IndexedDB request that is fulfilled on the next turn of the loop. */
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
      req.error = new DOMException('could not open', 'UnknownError');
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

describe('indexedDbKeyStore: the connection', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses a single connection while it works', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.save('classA', KEY_A);
    expect(toHex(await store.load('classA'))).toBe(toHex(KEY_A));
    expect(await store.list()).toEqual(['classA']);
    expect(idb.open).toHaveBeenCalledTimes(1);
  });

  it('if the browser closes the connection (close), the next call opens another', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.save('classA', KEY_A);
    idb.connections[0].closed = true;
    idb.connections[0].onclose?.();
    expect(toHex(await store.load('classA'))).toBe(toHex(KEY_A));
    expect(idb.open).toHaveBeenCalledTimes(2);
  });

  it('versionchange (deleting the database in DevTools): closes the connection and the next call opens another', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.load('classA');
    idb.connections[0].onversionchange?.();
    expect(idb.connections[0].closed).toBe(true);
    await store.save('classA', KEY_B);
    expect(toHex(await store.load('classA'))).toBe(toHex(KEY_B));
    expect(idb.open).toHaveBeenCalledTimes(2);
  });

  it('the late notice of an old connection does not drop the new one', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    await store.load('classA');
    idb.connections[0].onversionchange?.();
    await store.load('classA');
    idb.connections[0].onclose?.();
    await store.load('classA');
    expect(idb.open).toHaveBeenCalledTimes(2);
  });

  it('if opening fails, the next call tries again', async () => {
    const idb = fakeIndexedDb();
    const store = indexedDbKeyStore('tiza-keys');
    idb.failOnce();
    await expect(store.load('classA')).rejects.toThrow('could not open');
    expect(await store.load('classA')).toBeNull();
    expect(idb.open).toHaveBeenCalledTimes(2);
  });
});
