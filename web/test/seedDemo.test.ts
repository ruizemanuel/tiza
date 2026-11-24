import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseTicketContent } from '@tiza/shared';
import { generateClassKey, openRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { KeyStore } from '../src/crypto/keyStore';
import type { ClassDoc, TicketDoc } from '../src/data/schema';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../src/demo/demoTicket';

/*
 * The demo class and ticket. buildDemoSeed is pure (except for WebCrypto); ensureDemoSeeded runs on an in-memory
 * repository, which records each write in the order it arrives.
 */
const h = vi.hoisted(() => ({
  classes: new Map<string, unknown>(),
  tickets: new Map<string, unknown>(),
  events: [] as string[],
}));

vi.mock('../src/data/repo', () => ({
  getClass: async (uid: string, classId: string) => h.classes.get(`${uid}/${classId}`) ?? null,
  getTicket: async (uid: string, ticketId: string) => h.tickets.get(`${uid}/${ticketId}`) ?? null,
  createClass: async (uid: string, c: unknown, id: string) => {
    h.events.push(`createClass ${id}`);
    h.classes.set(`${uid}/${id}`, c);
    return id;
  },
  updateClassRoster: async (uid: string, classId: string, roster: Uint8Array | null) => {
    h.events.push(`updateClassRoster ${classId}`);
    h.classes.set(`${uid}/${classId}`, { ...(h.classes.get(`${uid}/${classId}`) as object), roster });
  },
  saveTicket: async (uid: string, ticketId: string, ticket: unknown) => {
    h.events.push(`saveTicket ${ticketId}`);
    h.tickets.set(`${uid}/${ticketId}`, ticket);
  },
}));

const { DEMO_CLASS_ID, buildDemoSeed, ensureDemoSeeded } = await import('../src/demo/seedDemo');

const NOW = 1_763_700_000_000;

/** An in-memory key store that records each key saved. */
function keyStore(): KeyStore {
  const store = memoryKeyStore();
  return {
    ...store,
    async save(classId, key) {
      h.events.push(`saveKey ${classId}`);
      await store.save(classId, key);
    },
  };
}

const NAMES = Object.fromEntries(Object.entries(DEMO_CLASS.names).map(([seat, name]) => [seat, name]));

beforeEach(() => {
  h.classes.clear();
  h.tickets.clear();
  h.events = [];
});

describe('buildDemoSeed', () => {
  it('the class: 14 fictional students, in English, from the demo, with the roster sealed with the key and bound to the class', async () => {
    const key = generateClassKey();
    const seed = await buildDemoSeed(NOW, key, 'demo-x');
    expect(seed.classId).toBe('demo-x');
    expect(seed.key).toBe(key);
    const { roster, ...fields } = seed.classDoc;
    expect(fields).toEqual({ name: DEMO_CLASS.name, grade: DEMO_CLASS.grade, language: 'en', seatCount: 14, createdAt: NOW, demo: true });
    expect(roster).toBeInstanceOf(Uint8Array);
    expect(await openRoster(key, 'demo-x', roster!)).toEqual({ names: NAMES });
    expect(Object.keys(NAMES)).toHaveLength(14);
    // With another key or bound to another class, it does not open.
    await expect(openRoster(generateClassKey(), 'demo-x', roster!)).rejects.toThrow();
    await expect(openRoster(key, 'other', roster!)).rejects.toThrow();
  });

  it('the ticket: DEM00001, approved, from the demo, written by hand (without generatedBy) and in canonical form', async () => {
    const seed = await buildDemoSeed(NOW, generateClassKey(), 'demo-x');
    expect(seed.ticketId).toBe(DEMO_TICKET_ID);
    expect(seed.ticketId).toBe('DEM00001');
    expect(seed.ticket).toEqual<TicketDoc>({
      ...DEMO_TICKET,
      classId: 'demo-x',
      status: 'approved',
      layoutId: 'T1',
      createdAt: NOW,
      approvedAt: NOW,
      generatedBy: null,
      groupOverrides: {},
      demo: true,
    });
    expect(parseTicketContent(seed.ticket)).toEqual({ ok: true, ticket: DEMO_TICKET });
    // A copy: changing the seeded ticket does not touch the constant.
    seed.ticket.questions[0].key = '1/6';
    expect(DEMO_TICKET.questions[0].key).toBe('5/6');
  });
});

describe('ensureDemoSeeded', () => {
  it('a new user: saves the key before creating the class, and creates the class and the ticket', async () => {
    const keys = keyStore();
    expect(await ensureDemoSeeded('anon-1', keys)).toEqual({ classId: DEMO_CLASS_ID, ticketId: DEMO_TICKET_ID });
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `createClass ${DEMO_CLASS_ID}`, `saveTicket ${DEMO_TICKET_ID}`]);
    const c = h.classes.get(`anon-1/${DEMO_CLASS_ID}`) as ClassDoc;
    const key = await keys.load(DEMO_CLASS_ID);
    expect(await openRoster(key!, DEMO_CLASS_ID, c.roster!)).toEqual({ names: NAMES });
    const ticket = h.tickets.get(`anon-1/${DEMO_TICKET_ID}`) as TicketDoc;
    expect([ticket.classId, ticket.status, ticket.demo, ticket.generatedBy]).toEqual([DEMO_CLASS_ID, 'approved', true, null]);
  });

  it('is idempotent: the second time it writes nothing', async () => {
    const keys = keyStore();
    await ensureDemoSeeded('anon-1', keys);
    h.events = [];
    expect(await ensureDemoSeeded('anon-1', keys)).toEqual({ classId: DEMO_CLASS_ID, ticketId: DEMO_TICKET_ID });
    expect(h.events).toEqual([]);
  });

  it("the ticket is already there: it does not overwrite it, so the judge's moves stay", async () => {
    const keys = keyStore();
    await ensureDemoSeeded('anon-1', keys);
    const moved = { ...(h.tickets.get(`anon-1/${DEMO_TICKET_ID}`) as TicketDoc), groupOverrides: { '5': 'ready' } };
    h.tickets.set(`anon-1/${DEMO_TICKET_ID}`, moved);
    h.classes.delete(`anon-1/${DEMO_CLASS_ID}`);
    h.events = [];
    await ensureDemoSeeded('anon-1', keys);
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `createClass ${DEMO_CLASS_ID}`]);
    expect(h.tickets.get(`anon-1/${DEMO_TICKET_ID}`)).toBe(moved);
  });

  it('the class is already there but this device does not have the key: new key, saved first, and the fictional roster sealed again', async () => {
    await ensureDemoSeeded('anon-1', keyStore());
    h.events = [];
    const fresh = keyStore();
    await ensureDemoSeeded('anon-1', fresh);
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `updateClassRoster ${DEMO_CLASS_ID}`]);
    const c = h.classes.get(`anon-1/${DEMO_CLASS_ID}`) as ClassDoc;
    expect(await openRoster((await fresh.load(DEMO_CLASS_ID))!, DEMO_CLASS_ID, c.roster!)).toEqual({ names: NAMES });
  });

  it('the key of this device does not open the roster (from another demo session): it also replaces it', async () => {
    await ensureDemoSeeded('anon-1', keyStore());
    const stale = keyStore();
    await stale.save(DEMO_CLASS_ID, generateClassKey());
    h.events = [];
    await ensureDemoSeeded('anon-1', stale);
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `updateClassRoster ${DEMO_CLASS_ID}`]);
    const c = h.classes.get(`anon-1/${DEMO_CLASS_ID}`) as ClassDoc;
    expect(await openRoster((await stale.load(DEMO_CLASS_ID))!, DEMO_CLASS_ID, c.roster!)).toEqual({ names: NAMES });
  });

  it('if the key cannot be saved, it creates nothing and fails', async () => {
    const broken: KeyStore = { ...memoryKeyStore(), save: async () => Promise.reject(new Error('no IndexedDB')) };
    await expect(ensureDemoSeeded('anon-1', broken)).rejects.toThrow('no IndexedDB');
    expect(h.events).toEqual([]);
  });
});
