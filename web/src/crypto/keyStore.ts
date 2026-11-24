// Where the class keys live on this device: they never leave the teacher's devices.

export interface KeyStore {
  save(classId: string, key: Uint8Array): Promise<void>;
  load(classId: string): Promise<Uint8Array | null>;
  /** The classes with a saved key, in order. */
  list(): Promise<string[]>;
}

const STORE = 'classKeys';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Opens the database. `onGone` reports that the connection is no longer usable: the browser closed it (`close`: the
 * database or the site data was deleted) or someone asked to delete it or change its version (`versionchange`:
 * DevTools, another tab). In that case it is closed first, so as not to block the deletion.
 */
function openDatabase(name: string, onGone: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      const connection = req.result;
      connection.onclose = () => onGone();
      connection.onversionchange = () => {
        connection.close();
        onGone();
      };
      resolve(connection);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Keys in IndexedDB: database `tiza-keys`, store `classKeys`, the classId as the record key. Browser only. It uses
 * one connection while it works; if it fails to open, or the connection closes or the database is asked to be
 * deleted, the next call opens another.
 */
export function indexedDbKeyStore(dbName = 'tiza-keys'): KeyStore {
  let database: Promise<IDBDatabase> | undefined;
  const db = () => {
    if (database) return database;
    // Only its own connection is forgotten: a late notice from an old connection does not bring down the new one.
    const forget = () => {
      if (database === opening) database = undefined;
    };
    const opening: Promise<IDBDatabase> = openDatabase(dbName, forget).catch((error: unknown) => {
      forget();
      throw error;
    });
    database = opening;
    return opening;
  };
  return {
    async save(classId, key) {
      const tx = (await db()).transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(new Uint8Array(key), classId);
      // The write counts when the transaction finishes, not when the request succeeds.
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },
    async load(classId) {
      const value: unknown = await request((await db()).transaction(STORE).objectStore(STORE).get(classId));
      return value instanceof Uint8Array ? value : null;
    },
    async list() {
      const keys = await request((await db()).transaction(STORE).objectStore(STORE).getAllKeys());
      return keys.filter((k): k is string => typeof k === 'string');
    },
  };
}

/** In-memory keys, lost when the page closes. It saves and hands out copies. */
export function memoryKeyStore(): KeyStore {
  const keys = new Map<string, Uint8Array>();
  return {
    async save(classId, key) {
      keys.set(classId, key.slice());
    },
    async load(classId) {
      return keys.get(classId)?.slice() ?? null;
    },
    async list() {
      return [...keys.keys()].sort();
    },
  };
}
