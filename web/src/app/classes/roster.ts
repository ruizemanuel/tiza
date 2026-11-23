import { createContext, useContext, useEffect, useState } from 'react';
import { openRoster } from '../../crypto/envelope';
import type { Roster } from '../../crypto/envelope';
import { indexedDbKeyStore } from '../../crypto/keyStore';
import type { KeyStore } from '../../crypto/keyStore';
import type { Lang } from '../../i18n/strings';

/*
 * La lista del curso en la app: el texto de nombres que pega el docente, el nombre que se muestra de cada número de
 * lista, y la lista abierta en este equipo con la clave del curso guardada acá.
 *
 * Los nombres en claro existen solo en memoria, en este equipo: nunca se registran en la consola ni salen sin cifrar.
 * Por eso un sobre que no abre no se registra: el error de JSON.parse de un sobre roto puede citar el texto abierto.
 */

const SEAT_KEY = /^[1-9][0-9]*$/;

/**
 * La línea k del texto es el número de lista k, con los espacios de los bordes recortados; una línea vacía es un número
 * sin nombre. Cada línea no vacía después de `seatCount` es un problema `extra_line:<línea>` (desde 1, en el texto
 * pegado). Acepta LF y CRLF. Un surrogate suelto (un emoji cortado al pegar) se guarda como U+FFFD: JSON.stringify lo
 * escribiría como un escape que iOS no acepta, y no abriría la lista entera.
 */
export function parseNamesText(text: string, seatCount: number): { roster: Roster; problems: string[] } {
  const names: Record<string, string> = {};
  const problems: string[] = [];
  text.split(/\r\n|\r|\n/).forEach((line, index) => {
    const name = line.trim();
    if (!name) return;
    const seat = index + 1;
    if (seat <= seatCount) names[String(seat)] = name.toWellFormed();
    else problems.push(`extra_line:${seat}`);
  });
  return { roster: { names }, problems };
}

/** El número de línea de un problema de parseNamesText, o null si no es uno. */
export function extraLine(problem: string): number | null {
  const match = /^extra_line:([1-9][0-9]*)$/.exec(problem);
  return match ? Number(match[1]) : null;
}

/** El texto de la lista para editarla: una línea por número, hasta el último con nombre. */
export function namesText(names: Record<number, string> | null): string {
  const seats = Object.keys(names ?? {}).map(Number);
  if (!names || seats.length === 0) return '';
  const last = Math.max(...seats);
  return Array.from({ length: last }, (_, i) => names[i + 1] ?? '').join('\n');
}

const SEAT_LABEL: Record<Lang, string> = { en: 'No.', es: 'N.º' };

/** "No. 17 · Ava M." / "N.º 17 · Ava M."; sin nombre o sin lista, solo "No. 17" / "N.º 17". */
export function displayName(seat: number, names: Record<number, string> | null, lang: Lang): string {
  const label = `${SEAT_LABEL[lang]} ${seat}`;
  const name = names?.[seat];
  return name ? `${label} · ${name}` : label;
}

// ---------------------------------------------------------------------------------------------------------------
// Claves de este equipo

/** El almacén de claves de la app, que avisa cada clave guardada: así una página ve la clave nueva sin recargar. */
export interface ClassKeys {
  load(classId: string): Promise<Uint8Array | null>;
  /** Guarda la clave del curso y avisa a quien escucha. */
  save(classId: string, key: Uint8Array): Promise<void>;
  /** Avisa el curso de cada clave guardada con `save`. Devuelve la función para cancelar. */
  subscribe(cb: (classId: string) => void): () => void;
}

export function classKeys(store: KeyStore): ClassKeys {
  const listeners = new Set<(classId: string) => void>();
  return {
    load: (classId) => store.load(classId),
    async save(classId, key) {
      await store.save(classId, key);
      for (const listener of [...listeners]) listener(classId);
    },
    subscribe(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

/** Una sola instancia para toda la app: las claves en IndexedDB `tiza-keys`. Las pruebas ponen otra con un proveedor. */
export const ClassKeysContext = createContext<ClassKeys>(classKeys(indexedDbKeyStore('tiza-keys')));

export function useClassKeys(): ClassKeys {
  return useContext(ClassKeysContext);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * La clave del curso guardada en este equipo: `undefined` mientras se lee, `null` si no hay. Se vuelve a leer cuando
 * se guarda una clave de este curso; mientras tanto sigue la anterior. Si el almacén falla, cuenta como sin clave.
 */
export function useClassKey(classId: string): Uint8Array | null | undefined {
  const keys = useClassKeys();
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{ keys: ClassKeys; classId: string; key: Uint8Array | null } | null>(null);

  useEffect(
    () =>
      keys.subscribe((saved) => {
        if (saved === classId) setVersion((v) => v + 1);
      }),
    [keys, classId],
  );

  useEffect(() => {
    let live = true;
    keys.load(classId).then(
      (key) => {
        if (live) setLoaded({ keys, classId, key });
      },
      (error: unknown) => {
        console.error('No se pudo leer la clave del curso en este equipo', error);
        if (live) setLoaded({ keys, classId, key: null });
      },
    );
    return () => {
      live = false;
    };
  }, [keys, classId, version]);

  return loaded && loaded.keys === keys && loaded.classId === classId ? loaded.key : undefined;
}

/**
 * Si `key` abre la lista del curso. Todo curso nuevo guarda una lista sellada, aunque no tenga nombres, así que la
 * clave siempre se puede comprobar. Solo un documento sin lista (`null`: viejo o de la demo) acepta cualquier clave,
 * porque no hay con qué comprobarla.
 */
export async function keyOpensRoster(classId: string, envelope: Uint8Array | null, key: Uint8Array): Promise<boolean> {
  if (!envelope) return true;
  try {
    await openRoster(key, classId, envelope);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// La lista abierta

/**
 * - `loading`: todavía se lee la clave o se abre el sobre (no está en la interfaz de la tarea 7: así ninguna página
 *   muestra "sin clave" un instante antes de los nombres).
 * - `empty`: la lista abre con la clave de este equipo y no tiene nombres; o el documento no trae lista (`roster:
 *   null`, un curso viejo o de la demo), y entonces no hace falta la clave.
 * - `no_key`: este equipo no tiene la clave del curso.
 * - `bad_key`: la clave de este equipo no abre la lista.
 * - `ok`: `names` tiene los nombres, por número de lista.
 */
export type RosterState = 'loading' | 'no_key' | 'ok' | 'bad_key' | 'empty';

export interface RosterView {
  names: Record<number, string> | null;
  state: RosterState;
}

const LOADING: RosterView = { names: null, state: 'loading' };
const EMPTY: RosterView = { names: null, state: 'empty' };
const NO_KEY: RosterView = { names: null, state: 'no_key' };
const BAD_KEY: RosterView = { names: null, state: 'bad_key' };

function seatNames(roster: Roster): Record<number, string> {
  const names: Record<number, string> = {};
  for (const [seat, name] of Object.entries(roster.names)) if (SEAT_KEY.test(seat)) names[Number(seat)] = name;
  return names;
}

/**
 * Los textos que nunca salen en una tarea de texto: los nombres de la lista abierta, completos y tal como están
 * guardados. Sin la lista abierta en este equipo (sin clave, con otra clave o sin nombres) no hay nombres en claro acá.
 */
export function forbiddenNames(roster: RosterView): string[] {
  return roster.state === 'ok' && roster.names ? Object.values(roster.names) : [];
}

/**
 * La lista del curso abierta con la clave de este equipo. Cambia sola cuando en esta pestaña se guarda una clave del
 * curso (al vincular o al tipear el código). Un sobre nuevo con los mismos bytes (otra lectura de Firestore) no vuelve
 * a `loading`.
 */
export function useRoster(classId: string, envelope: Uint8Array | null): RosterView {
  const key = useClassKey(classId);
  const [opened, setOpened] = useState<{ classId: string; envelope: Uint8Array; key: Uint8Array; view: RosterView } | null>(null);

  useEffect(() => {
    if (!envelope || !key) return undefined;
    let live = true;
    openRoster(key, classId, envelope).then(
      (roster) => {
        const names = seatNames(roster);
        if (live) setOpened({ classId, envelope, key, view: Object.keys(names).length > 0 ? { names, state: 'ok' } : EMPTY });
      },
      () => {
        if (live) setOpened({ classId, envelope, key, view: BAD_KEY });
      },
    );
    return () => {
      live = false;
    };
  }, [classId, envelope, key]);

  if (!envelope) return EMPTY;
  if (key === undefined) return LOADING;
  if (key === null) return NO_KEY;
  if (opened && opened.classId === classId && sameBytes(opened.envelope, envelope) && sameBytes(opened.key, key)) return opened.view;
  return LOADING;
}
