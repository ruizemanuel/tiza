// Dónde viven las claves de los cursos en este equipo: nunca salen de los dispositivos del docente.

export interface KeyStore {
  save(classId: string, key: Uint8Array): Promise<void>;
  load(classId: string): Promise<Uint8Array | null>;
  /** Los cursos con clave guardada, en orden. */
  list(): Promise<string[]>;
}

const STORE = 'classKeys';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Claves en IndexedDB: base `tiza-keys`, almacén `classKeys`, el classId como clave del registro. Solo navegador. */
export function indexedDbKeyStore(dbName = 'tiza-keys'): KeyStore {
  let database: Promise<IDBDatabase> | undefined;
  const db = () => {
    // Si abrir falla, el próximo intento vuelve a probar en vez de repetir el mismo error.
    database ??= openDatabase(dbName).catch((error: unknown) => {
      database = undefined;
      throw error;
    });
    return database;
  };
  return {
    async save(classId, key) {
      const tx = (await db()).transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(new Uint8Array(key), classId);
      // La escritura cuenta cuando la transacción termina, no cuando el pedido sale bien.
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

/** Claves en memoria, que se pierden al cerrar la página. Guarda y entrega copias. */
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
