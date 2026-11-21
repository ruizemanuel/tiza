import { generateClassKey, openRoster, sealRoster } from '../crypto/envelope';
import type { KeyStore } from '../crypto/keyStore';
import { createClass, getClass, getTicket, saveTicket, updateClassRoster } from '../data/repo';
import type { ClassDoc, TicketDoc } from '../data/schema';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from './demoTicket';

/*
 * El curso y el ticket de la demo en la cuenta anónima del visitante (spec §9). El curso tiene un id fijo, así
 * sembrar es idempotente: la segunda vez no escribe nada, y lo que el juez hizo con el ticket queda. Nunca se siembra
 * en una cuenta de Google: lo decide la página /demo.
 */

/** El id fijo del curso de la demo en la cuenta anónima. */
export const DEMO_CLASS_ID = 'demo';

export interface DemoSeed {
  classId: string;
  classDoc: ClassDoc;
  key: Uint8Array;
  ticketId: string;
  ticket: TicketDoc;
}

/** Las claves de los cursos de este equipo: el almacén de la app (`useClassKeys`) o, en las pruebas, uno en memoria. */
export type DemoKeys = Pick<KeyStore, 'load' | 'save'>;

/** La lista de nombres ficticios, sellada con `key` y atada al curso. */
function sealDemoRoster(key: Uint8Array, classId: string): Promise<Uint8Array> {
  return sealRoster(key, classId, { names: Object.fromEntries(Object.entries(DEMO_CLASS.names)) });
}

/** El ticket de la demo para el curso: aprobado, escrito a mano (sin `generatedBy`) y marcado como de la demo. */
function demoTicketDoc(now: number, classId: string): TicketDoc {
  return {
    ...structuredClone(DEMO_TICKET),
    classId,
    status: 'approved',
    layoutId: 'T1',
    createdAt: now,
    approvedAt: now,
    generatedBy: null,
    groupOverrides: {},
    demo: true,
  };
}

/** Los documentos de la demo: el curso de 14 alumnos ficticios con su lista sellada con `key`, y el ticket DEM00001. */
export async function buildDemoSeed(now: number, key: Uint8Array, classId: string): Promise<DemoSeed> {
  const classDoc: ClassDoc = {
    name: DEMO_CLASS.name,
    grade: DEMO_CLASS.grade,
    language: DEMO_CLASS.language,
    seatCount: Object.keys(DEMO_CLASS.names).length,
    roster: await sealDemoRoster(key, classId),
    createdAt: now,
    demo: true,
  };
  return { classId, classDoc, key, ticketId: DEMO_TICKET_ID, ticket: demoTicketDoc(now, classId) };
}

/** Si la clave abre la lista guardada del curso. */
async function opens(key: Uint8Array, classId: string, roster: Uint8Array | null): Promise<boolean> {
  if (!roster) return false;
  try {
    await openRoster(key, classId, roster);
    return true;
  } catch {
    return false;
  }
}

/**
 * Deja sembrada la demo en la cuenta `uid` y devuelve dónde. Idempotente:
 * - sin el curso: una clave nueva, guardada en este equipo antes de crear el curso (como un curso nuevo: si no se
 *   puede guardar, no se crea nada y lanza), y el curso con la lista sellada;
 * - con el curso, pero sin una clave de este equipo que abra su lista: una clave nueva, guardada antes, y la lista
 *   sellada de nuevo (se puede: los nombres son ficticios);
 * - sin el ticket DEM00001, se guarda; si ya está, no se toca: quedan las tiras, lecturas y movimientos del juez.
 */
export async function ensureDemoSeeded(uid: string, keys: DemoKeys): Promise<{ classId: string; ticketId: string }> {
  const now = Date.now();
  const classId = DEMO_CLASS_ID;
  const existing = await getClass(uid, classId);
  if (!existing) {
    const key = generateClassKey();
    await keys.save(classId, key);
    const seed = await buildDemoSeed(now, key, classId);
    await createClass(uid, seed.classDoc, classId);
  } else {
    const stored = await keys.load(classId);
    if (!stored || !(await opens(stored, classId, existing.roster))) {
      const key = generateClassKey();
      await keys.save(classId, key);
      await updateClassRoster(uid, classId, await sealDemoRoster(key, classId));
    }
  }
  if (!(await getTicket(uid, DEMO_TICKET_ID))) await saveTicket(uid, DEMO_TICKET_ID, demoTicketDoc(now, classId));
  return { classId, ticketId: DEMO_TICKET_ID };
}
