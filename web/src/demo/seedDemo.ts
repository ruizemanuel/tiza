import { generateClassKey, openRoster, sealRoster } from '../crypto/envelope';
import type { KeyStore } from '../crypto/keyStore';
import { createClass, getClass, getTicket, saveTicket, updateClassRoster } from '../data/repo';
import type { ClassDoc, TicketDoc } from '../data/schema';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from './demoTicket';

/*
 * The demo's class and ticket in the visitor's anonymous account (spec §9). The class has a fixed id, so seeding is
 * idempotent: the second time it writes nothing, and what the judge did with the ticket stays. It is never seeded
 * in a Google account: the /demo page decides.
 */

/** The fixed id of the demo class in the anonymous account. */
export const DEMO_CLASS_ID = 'demo';

export interface DemoSeed {
  classId: string;
  classDoc: ClassDoc;
  key: Uint8Array;
  ticketId: string;
  ticket: TicketDoc;
}

/** The class keys of this device: the app's store (`useClassKeys`) or, in tests, an in-memory one. */
export type DemoKeys = Pick<KeyStore, 'load' | 'save'>;

/** The list of fictional names, sealed with `key` and bound to the class. */
function sealDemoRoster(key: Uint8Array, classId: string): Promise<Uint8Array> {
  return sealRoster(key, classId, { names: Object.fromEntries(Object.entries(DEMO_CLASS.names)) });
}

/** The demo's ticket for the class: approved, written by hand (without `generatedBy`) and marked as from the demo. */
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

/** The demo's documents: the class of 14 fictional students with its roster sealed with `key`, and ticket DEM00001. */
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

/** Whether the key opens the class's saved roster. */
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
 * Leaves the demo seeded in account `uid` and returns where. Idempotent:
 * - without the class: a new key, saved on this device before creating the class (like a new class: if it cannot be
 *   saved, nothing is created and it throws), and the class with the sealed roster;
 * - with the class, but without a key on this device that opens its roster: a new key, saved first, and the roster
 *   sealed again (it can be done: the names are fictional);
 * - without ticket DEM00001, it is saved; if it is already there, it is not touched: the judge's slips, readings and
 *   moves stay.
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
