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

/**
 * Abre la base. `onGone` avisa que la conexión ya no sirve: el navegador la cerró (`close`: se borró la base o los
 * datos del sitio) o alguien pidió borrarla o cambiarle la versión (`versionchange`: DevTools, otra pestaña). En ese
 * caso se cierra primero, para no bloquear el borrado.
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
 * Claves en IndexedDB: base `tiza-keys`, almacén `classKeys`, el classId como clave del registro. Solo navegador. Usa
 * una conexión mientras sirve; si falla al abrir, o la conexión se cierra o se pide borrar la base, la próxima llamada
 * abre otra.
 */
export function indexedDbKeyStore(dbName = 'tiza-keys'): KeyStore {
  let database: Promise<IDBDatabase> | undefined;
  const db = () => {
    if (database) return database;
    // Solo se olvida la conexión propia: el aviso tardío de una conexión vieja no tira la nueva.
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
