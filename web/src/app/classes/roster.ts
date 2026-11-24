import { createContext, useContext, useEffect, useState } from 'react';
import { openRoster } from '../../crypto/envelope';
import type { Roster } from '../../crypto/envelope';
import { indexedDbKeyStore } from '../../crypto/keyStore';
import type { KeyStore } from '../../crypto/keyStore';
import type { Lang } from '../../i18n/strings';

/*
 * The class list in the app: the names text that the teacher pastes, the name shown for each seat number, and the list
 * opened on this device with the class key stored here.
 *
 * Names in the clear exist only in memory, on this device: they are never logged to the console or leave unencrypted.
 * That is why an envelope that does not open is not logged: the JSON.parse error of a broken envelope can quote the
 * opened text.
 */

const SEAT_KEY = /^[1-9][0-9]*$/;

/**
/**
 * Line k of the text is seat number k, with the edge spaces trimmed; an empty line is a number without a name. Each
 * non-empty line after `seatCount` is an `extra_line:<line>` problem (from 1, in the pasted text). It accepts LF and
 * CRLF. A lone surrogate (an emoji cut off when pasting) is saved as U+FFFD: JSON.stringify would write it as an
 * escape that iOS does not accept, and it would not open the whole list.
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

/** The line number of a parseNamesText problem, or null if it is not one. */
export function extraLine(problem: string): number | null {
  const match = /^extra_line:([1-9][0-9]*)$/.exec(problem);
  return match ? Number(match[1]) : null;
}

/** The list's text for editing it: one line per number, up to the last one with a name. */
export function namesText(names: Record<number, string> | null): string {
  const seats = Object.keys(names ?? {}).map(Number);
  if (!names || seats.length === 0) return '';
  const last = Math.max(...seats);
  return Array.from({ length: last }, (_, i) => names[i + 1] ?? '').join('\n');
}

const SEAT_LABEL: Record<Lang, string> = { en: 'No.', es: 'N.º' };

/** "No. 17 · Ava M." / "N.º 17 · Ava M."; without a name or without a list, only "No. 17" / "N.º 17". */
export function displayName(seat: number, names: Record<number, string> | null, lang: Lang): string {
  const label = `${SEAT_LABEL[lang]} ${seat}`;
  const name = names?.[seat];
  return name ? `${label} · ${name}` : label;
}

// ---------------------------------------------------------------------------------------------------------------
// Keys of this device

/** The app's key store, which announces each saved key: so a page sees the new key without reloading. */
export interface ClassKeys {
  load(classId: string): Promise<Uint8Array | null>;
  /** Saves the class key and notifies whoever is listening. */
  save(classId: string, key: Uint8Array): Promise<void>;
  /** Announces the class of each key saved with `save`. Returns the function to cancel. */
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

/** A single instance for the whole app: the keys in IndexedDB `tiza-keys`. Tests put another one with a provider. */
export const ClassKeysContext = createContext<ClassKeys>(classKeys(indexedDbKeyStore('tiza-keys')));

export function useClassKeys(): ClassKeys {
  return useContext(ClassKeysContext);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * The class key stored on this device: `undefined` while it is read, `null` if there is none. It is read again when a
 * key of this class is saved; meanwhile the previous one stays. If the store fails, it counts as no key.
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
        console.error('could not read the class key on this device', error);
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
 * Whether `key` opens the class list. Every new class saves a sealed list, even if it has no names, so the key can
 * always be checked. Only a document without a list (`null`: old or from the demo) accepts any key, because there is
 * nothing to check it with.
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
// The open list

/**
 * - `loading`: the key is still being read or the envelope opened (it is not in task 7's interface: so no page shows
 *   "no key" an instant before the names).
 * - `empty`: the list opens with this device's key and has no names; or the document has no list (`roster:
 *   null`, an old class or one from the demo), and then the key is not needed.
 * - `no_key`: this device does not have the class key.
 * - `bad_key`: this device's key does not open the list.
 * - `ok`: `names` has the names, by seat number.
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
 * The texts that never go out in a text task: the names of the open list, whole and as they are stored. Without the
 * list open on this device (no key, another key or no names) there are no names in the clear here.
 */
export function forbiddenNames(roster: RosterView): string[] {
  return roster.state === 'ok' && roster.names ? Object.values(roster.names) : [];
}

/**
 * The class list opened with this device's key. It changes by itself when a class key is saved in this tab (when
 * linking or typing the code). A new envelope with the same bytes (another Firestore read) does not go back to
 * `loading`.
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
