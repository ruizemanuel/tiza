import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseTicketContent } from '@tiza/shared';
import { generateClassKey, openRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { KeyStore } from '../src/crypto/keyStore';
import type { ClassDoc, TicketDoc } from '../src/data/schema';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../src/demo/demoTicket';

/*
 * El curso y el ticket de la demo. buildDemoSeed es puro (salvo WebCrypto); ensureDemoSeeded corre sobre un
 * repositorio en memoria, que anota cada escritura en el orden en que llega.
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

/** Un almacén de claves en memoria que anota cada clave guardada. */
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
  it('el curso: 14 alumnos ficticios, en inglés, de la demo, con la lista sellada con la clave y atada al curso', async () => {
    const key = generateClassKey();
    const seed = await buildDemoSeed(NOW, key, 'demo-x');
    expect(seed.classId).toBe('demo-x');
    expect(seed.key).toBe(key);
    const { roster, ...fields } = seed.classDoc;
    expect(fields).toEqual({ name: DEMO_CLASS.name, grade: DEMO_CLASS.grade, language: 'en', seatCount: 14, createdAt: NOW, demo: true });
    expect(roster).toBeInstanceOf(Uint8Array);
    expect(await openRoster(key, 'demo-x', roster!)).toEqual({ names: NAMES });
    expect(Object.keys(NAMES)).toHaveLength(14);
    // Con otra clave o atada a otro curso, no abre.
    await expect(openRoster(generateClassKey(), 'demo-x', roster!)).rejects.toThrow();
    await expect(openRoster(key, 'otro', roster!)).rejects.toThrow();
  });

  it('el ticket: DEM00001, aprobado, de la demo, escrito a mano (sin generatedBy) y en forma canónica', async () => {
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
    // Una copia: cambiar el ticket sembrado no toca la constante.
    seed.ticket.questions[0].key = '1/6';
    expect(DEMO_TICKET.questions[0].key).toBe('5/6');
  });
});

describe('ensureDemoSeeded', () => {
  it('un usuario nuevo: guarda la clave antes de crear el curso, y crea el curso y el ticket', async () => {
    const keys = keyStore();
    expect(await ensureDemoSeeded('anon-1', keys)).toEqual({ classId: DEMO_CLASS_ID, ticketId: DEMO_TICKET_ID });
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `createClass ${DEMO_CLASS_ID}`, `saveTicket ${DEMO_TICKET_ID}`]);
    const c = h.classes.get(`anon-1/${DEMO_CLASS_ID}`) as ClassDoc;
    const key = await keys.load(DEMO_CLASS_ID);
    expect(await openRoster(key!, DEMO_CLASS_ID, c.roster!)).toEqual({ names: NAMES });
    const ticket = h.tickets.get(`anon-1/${DEMO_TICKET_ID}`) as TicketDoc;
    expect([ticket.classId, ticket.status, ticket.demo, ticket.generatedBy]).toEqual([DEMO_CLASS_ID, 'approved', true, null]);
  });

  it('es idempotente: la segunda vez no escribe nada', async () => {
    const keys = keyStore();
    await ensureDemoSeeded('anon-1', keys);
    h.events = [];
    expect(await ensureDemoSeeded('anon-1', keys)).toEqual({ classId: DEMO_CLASS_ID, ticketId: DEMO_TICKET_ID });
    expect(h.events).toEqual([]);
  });

  it('el ticket ya está: no lo pisa, así quedan los movimientos del juez', async () => {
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

  it('el curso ya está pero este equipo no tiene la clave: clave nueva, guardada antes, y la lista ficticia sellada de nuevo', async () => {
    await ensureDemoSeeded('anon-1', keyStore());
    h.events = [];
    const fresh = keyStore();
    await ensureDemoSeeded('anon-1', fresh);
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `updateClassRoster ${DEMO_CLASS_ID}`]);
    const c = h.classes.get(`anon-1/${DEMO_CLASS_ID}`) as ClassDoc;
    expect(await openRoster((await fresh.load(DEMO_CLASS_ID))!, DEMO_CLASS_ID, c.roster!)).toEqual({ names: NAMES });
  });

  it('la clave de este equipo no abre la lista (de otra sesión de la demo): también la reemplaza', async () => {
    await ensureDemoSeeded('anon-1', keyStore());
    const stale = keyStore();
    await stale.save(DEMO_CLASS_ID, generateClassKey());
    h.events = [];
    await ensureDemoSeeded('anon-1', stale);
    expect(h.events).toEqual([`saveKey ${DEMO_CLASS_ID}`, `updateClassRoster ${DEMO_CLASS_ID}`]);
    const c = h.classes.get(`anon-1/${DEMO_CLASS_ID}`) as ClassDoc;
    expect(await openRoster((await stale.load(DEMO_CLASS_ID))!, DEMO_CLASS_ID, c.roster!)).toEqual({ names: NAMES });
  });

  it('si la clave no se puede guardar, no crea nada y falla', async () => {
    const broken: KeyStore = { ...memoryKeyStore(), save: async () => Promise.reject(new Error('sin IndexedDB')) };
    await expect(ensureDemoSeeded('anon-1', broken)).rejects.toThrow('sin IndexedDB');
    expect(h.events).toEqual([]);
  });
});
