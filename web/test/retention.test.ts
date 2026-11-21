// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoxState, BoxStatus, Reading } from '@tiza/shared';
import type { Entry, ScheduleResult } from '../src/data/repo';
import type { ReadingBatchDoc, SlipDoc, TicketDoc } from '../src/data/schema';
import { ticketSlips } from '../src/reading/ticketSlips';

/*
 * La retención de imágenes (spec §8): qué tiras quedan resueltas, a cuáles se les fija la fecha de borrado y qué se
 * recuerda en este equipo. La parte que decide corre sobre un almacén falso; runRetention, sobre el repositorio
 * simulado. Las transacciones de verdad están en repoFirestore.test.ts.
 */
const repo = vi.hoisted(() => ({
  getAllSlips: vi.fn(),
  getTicket: vi.fn(),
  getReadings: vi.fn(),
  scheduleImagesDeletion: vi.fn(),
  deleteExpiredImages: vi.fn(),
}));
vi.mock('../src/data/repo', () => repo);

const { DAY_MS, applyRetention, resolvedForRetention, retentionMemo, runRetention } = await import('../src/data/retention');
type RetentionStore = Parameters<typeof applyRetention>[0];
type RetentionMemo = Parameters<typeof applyRetention>[1];

const NOW = 1_763_700_000_000;
const OPTS = { retentionDays: 7, policy: { arbiterAutoAccept: false } };
const A = 'gemini-3.1-flash-lite';
const B = 'gemini-3.5-flash-lite';

function state(status: BoxStatus): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates: [], resolvedBy: null, reason: null };
}

describe('resolvedForRetention', () => {
  it('cada estado resuelto, solo: sí', () => {
    for (const status of ['accepted', 'blank', 'arbitrated', 'reviewed'] as const) expect(resolvedForRetention([state(status)])).toBe(true);
  });

  it('cada estado sin resolver, solo: no', () => {
    for (const status of ['pending', 'disputed', 'needs_review'] as const) expect(resolvedForRetention([state(status)])).toBe(false);
  });

  it('todos tienen que estar resueltos; una tira sin casilleros no cuenta', () => {
    expect(resolvedForRetention([state('accepted'), state('blank'), state('reviewed'), state('arbitrated')])).toBe(true);
    expect(resolvedForRetention([state('accepted'), state('pending')])).toBe(false);
    expect(resolvedForRetention([state('reviewed'), state('needs_review')])).toBe(false);
    expect(resolvedForRetention([])).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Tiras, tickets y lecturas

type BoxReading = Reading & { box: number };

const TICKET: TicketDoc = {
  topic: 'Fractions',
  grade: '5',
  language: 'en',
  questions: [
    { n: 1, prompt: '2 + 3 =', type: 'integer', key: '5', acceptEquivalentFractions: false },
    { n: 2, prompt: '4 + 4 =', type: 'integer', key: '8', acceptEquivalentFractions: false },
  ],
  misconceptions: [],
  errorMap: [],
  classId: 'c1',
  status: 'approved',
  layoutId: 'T1',
  createdAt: 1,
  approvedAt: 2,
  generatedBy: null,
  groupOverrides: {},
  demo: false,
};

function slipDoc(ticketId: string, seat: number, captureId: string): SlipDoc {
  return {
    ticketId,
    seat,
    captureId,
    capturedAt: 100 + seat,
    capturedBy: 'dev-1',
    boxCount: 2,
    refined: true,
    cropFlags: [false, false],
    boxFit: ['box', 'box'],
    sample: false,
    claim: null,
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
  };
}

const entry = (doc: SlipDoc): Entry<SlipDoc> => ({ id: `${doc.ticketId}-${doc.seat}`, doc });

const cloud = (box: number, raw: string, reversed: boolean, model: string): BoxReading => ({
  box,
  readerId: reversed ? 'cloud:boxes_view_reversed' : 'cloud:boxes_view',
  kind: 'boxes_view',
  source: 'IN_CLOUD',
  model,
  raw,
  at: 10,
});
/** Las dos lecturas de nube del casillero, de modelos distintos: coinciden si `b` no se pasa. */
const pair = (box: number, a: string, b = a): BoxReading[] => [cloud(box, a, false, A), cloud(box, b, true, B)];
const arbiter = (box: number, raw: string): BoxReading => ({ box, readerId: 'cloud:arbiter', kind: 'arbiter', source: 'IN_CLOUD', model: B, raw, at: 20 });
const teacher = (box: number, raw: string): BoxReading => ({ box, readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw, at: 30 });

function batch(slip: SlipDoc, readings: BoxReading[], captureId = slip.captureId): ReadingBatchDoc {
  return { ticketId: slip.ticketId, seat: slip.seat, captureId, deviceId: 'dev-1', readings };
}

/** Un almacén falso: anota lo que se le pide y contesta lo que la prueba fija. */
function fakeStore(over: { slips: Entry<SlipDoc>[]; tickets: Record<string, TicketDoc | null>; batches: ReadingBatchDoc[]; results?: Record<string, ScheduleResult | Error>; deleted?: number }) {
  const calls = { ticket: [] as string[], readings: [] as string[], schedule: [] as [string, string, number][], deleteExpired: [] as number[] };
  const store: RetentionStore = {
    slips: async () => over.slips,
    ticket: async (ticketId) => {
      calls.ticket.push(ticketId);
      return over.tickets[ticketId] ?? null;
    },
    readings: async (ticketId) => {
      calls.readings.push(ticketId);
      return over.batches.filter((b) => b.ticketId === ticketId);
    },
    schedule: async (slipId, captureId, when) => {
      calls.schedule.push([slipId, captureId, when]);
      const result = over.results?.[slipId] ?? 'scheduled';
      if (result instanceof Error) throw result;
      return result;
    },
    deleteExpired: async (now) => {
      calls.deleteExpired.push(now);
      return over.deleted ?? 0;
    },
  };
  return { store, calls };
}

function memoryMemo(initial: string[]): RetentionMemo & { saved: string[] | null } {
  const memo = {
    saved: null as string[] | null,
    load: () => [...initial],
    save(keys: string[]) {
      memo.saved = [...keys].sort();
    },
  };
  return memo;
}

const WHEN = NOW + 7 * DAY_MS;

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.clear();
  for (const fn of Object.values(repo)) fn.mockReset();
});
afterEach(() => consoleError.mockRestore());

describe('applyRetention: qué tiras se programan', () => {
  it('fija la fecha a las tiras resueltas que no recuerda, recuerda lo programado o ya sin imágenes y borra lo vencido', async () => {
    const s1 = slipDoc('T1', 1, 'c1'); // aceptado y en blanco: resuelta
    const s2 = slipDoc('T1', 2, 'c2'); // la captura vigente tiene un casillero pendiente (la vieja estaba resuelta)
    const s3 = slipDoc('T1', 3, 'c3'); // ya recordada: no se vuelve a mirar
    const s4 = slipDoc('T1', 4, 'c4'); // otro equipo ya fijó la fecha
    const s5 = slipDoc('T1', 5, 'c5'); // sin conexión: se vuelve a intentar
    const s6 = slipDoc('T1', 6, 'c6'); // las imágenes ya no están
    const s7 = slipDoc('T1', 7, 'c7'); // las imágenes son de otra captura
    const s8 = slipDoc('T1', 8, 'c8'); // revisada por el docente
    const orphan = slipDoc('T9', 1, 'x1'); // su ticket no está
    const resolved = (s: SlipDoc) => batch(s, [...pair(1, '5'), ...pair(2, '')]);
    const { store, calls } = fakeStore({
      slips: [s1, s2, s3, s4, s5, s6, s7, s8, orphan].map(entry),
      tickets: { T1: TICKET, T9: null },
      batches: [
        resolved(s1),
        batch(s2, [...pair(1, '5'), ...pair(2, '8')], 'old'),
        batch(s2, [...pair(1, '5'), cloud(2, '8', false, A)]),
        resolved(s3),
        resolved(s4),
        resolved(s5),
        resolved(s6),
        resolved(s7),
        batch(s8, [...pair(1, '5', '6'), teacher(1, '5'), ...pair(2, '8')]),
        resolved(orphan),
      ],
      results: { 'T1-4': 'already_scheduled', 'T1-5': 'not_now', 'T1-6': 'missing', 'T1-7': 'other_capture' },
      deleted: 2,
    });
    // Lo recordado de una tira que ya no está, o de una captura anterior, se olvida.
    const memo = memoryMemo(['T1-3@c3', 'T1-1@old', 'T1-99@c99']);

    expect(await applyRetention(store, memo, NOW, OPTS)).toBe(2);
    expect(calls.schedule).toEqual([
      ['T1-1', 'c1', WHEN],
      ['T1-4', 'c4', WHEN],
      ['T1-5', 'c5', WHEN],
      ['T1-6', 'c6', WHEN],
      ['T1-7', 'c7', WHEN],
      ['T1-8', 'c8', WHEN],
    ]);
    expect(memo.saved).toEqual(['T1-1@c1', 'T1-3@c3', 'T1-4@c4', 'T1-6@c6', 'T1-8@c8']);
    // Cada ticket se lee una vez, no una por tira.
    expect(calls.ticket).toEqual(['T1', 'T9']);
    expect(calls.readings).toEqual(['T1']);
    expect(calls.deleteExpired).toEqual([NOW]);
  });

  it('programa exactamente las tiras que las pantallas (ticketSlips) muestran resueltas, con cada política', async () => {
    const slips = [1, 2, 3, 4, 5, 6].map((seat) => slipDoc('T1', seat, `c${seat}`));
    const batches = [
      batch(slips[0], [...pair(1, '5'), ...pair(2, '8')]),
      batch(slips[1], [...pair(1, '5', '6'), arbiter(1, '5'), ...pair(2, '8')]),
      batch(slips[2], [...pair(1, '5', '6'), ...pair(2, '8')]),
      batch(slips[3], [...pair(1, '5'), cloud(2, '8', false, A)]),
      batch(slips[4], [...pair(1, '5', '6'), teacher(1, '6'), ...pair(2, '')]),
      batch(slips[5], [...pair(1, '5'), ...pair(2, '8')], 'old'),
    ];
    for (const policy of [{ arbiterAutoAccept: false }, { arbiterAutoAccept: true }]) {
      const shown = ticketSlips(TICKET, slips.map(entry), batches, policy);
      const expected = shown.filter((s) => resolvedForRetention(s.states)).map((s) => s.id);
      const { store, calls } = fakeStore({ slips: slips.map(entry), tickets: { T1: TICKET }, batches });
      await applyRetention(store, memoryMemo([]), NOW, { retentionDays: 7, policy });
      expect(calls.schedule.map(([id]) => id)).toEqual(expected);
    }
    // Con las dos políticas hay tiras resueltas y sin resolver: la comparación dice algo.
    expect(ticketSlips(TICKET, slips.map(entry), batches, { arbiterAutoAccept: true }).filter((s) => resolvedForRetention(s.states)).map((s) => s.id)).toEqual([
      'T1-1',
      'T1-2',
      'T1-5',
    ]);
  });

  it('un ticket con todas sus tiras recordadas no se vuelve a leer', async () => {
    const s1 = slipDoc('T1', 1, 'c1');
    const { store, calls } = fakeStore({ slips: [entry(s1)], tickets: { T1: TICKET }, batches: [batch(s1, [...pair(1, '5'), ...pair(2, '8')])] });
    const memo = memoryMemo(['T1-1@c1']);
    expect(await applyRetention(store, memo, NOW, OPTS)).toBe(0);
    expect(calls.ticket).toEqual([]);
    expect(calls.readings).toEqual([]);
    expect(calls.schedule).toEqual([]);
    expect(memo.saved).toEqual(['T1-1@c1']);
    expect(calls.deleteExpired).toEqual([NOW]);
  });

  it('la política decide si un casillero desempatado por el árbitro cuenta como resuelto', async () => {
    const s1 = slipDoc('T1', 1, 'c1');
    const over = { slips: [entry(s1)], tickets: { T1: TICKET }, batches: [batch(s1, [...pair(1, '5', '6'), arbiter(1, '5'), ...pair(2, '8')])] };
    const off = fakeStore(over);
    await applyRetention(off.store, memoryMemo([]), NOW, OPTS);
    expect(off.calls.schedule).toEqual([]);
    const on = fakeStore(over);
    await applyRetention(on.store, memoryMemo([]), NOW, { retentionDays: 3, policy: { arbiterAutoAccept: true } });
    expect(on.calls.schedule).toEqual([['T1-1', 'c1', NOW + 3 * DAY_MS]]);
  });

  it('una falla con una tira o un ticket va a la consola y no corta el resto: lo demás se programa y lo vencido se borra', async () => {
    const s1 = slipDoc('T1', 1, 'c1');
    const s2 = slipDoc('T1', 2, 'c2');
    const t2 = slipDoc('T2', 1, 'd1');
    const resolved = (s: SlipDoc) => batch(s, [...pair(1, '5'), ...pair(2, '8')]);
    const { store, calls } = fakeStore({
      slips: [s1, s2, t2].map(entry),
      tickets: { T1: TICKET, T2: { ...TICKET } },
      batches: [resolved(s1), resolved(s2), resolved(t2)],
      results: { 'T1-1': new Error('permiso') },
      deleted: 1,
    });
    const readings = store.readings;
    store.readings = async (ticketId) => (ticketId === 'T2' ? Promise.reject(new Error('sin red')) : readings(ticketId));
    const memo = memoryMemo([]);
    expect(await applyRetention(store, memo, NOW, OPTS)).toBe(1);
    expect(calls.schedule.map(([id]) => id)).toEqual(['T1-1', 'T1-2']);
    expect(memo.saved).toEqual(['T1-2@c2']);
    expect(consoleError).toHaveBeenCalledTimes(2);
  });
});

describe('retentionMemo: lo recordado en este equipo, por usuario', () => {
  it('guarda y lee por usuario; sin nada guardado o con algo roto, vacío', () => {
    retentionMemo('u1').save(['T1-1@c1']);
    expect(retentionMemo('u1').load()).toEqual(['T1-1@c1']);
    expect(retentionMemo('u2').load()).toEqual([]);
    localStorage.setItem('tiza.retention.u3', '{roto');
    expect(retentionMemo('u3').load()).toEqual([]);
    localStorage.setItem('tiza.retention.u4', JSON.stringify(['a@b', 7, null]));
    expect(retentionMemo('u4').load()).toEqual(['a@b']);
  });
});

describe('runRetention sobre el repositorio', () => {
  it('lee las tiras del usuario, programa con el repositorio, recuerda en localStorage y borra lo vencido', async () => {
    const s1 = slipDoc('T1', 1, 'c1');
    repo.getAllSlips.mockResolvedValue([entry(s1)]);
    repo.getTicket.mockResolvedValue(TICKET);
    repo.getReadings.mockResolvedValue([batch(s1, [...pair(1, '5'), ...pair(2, '8')])]);
    repo.scheduleImagesDeletion.mockResolvedValue('scheduled');
    repo.deleteExpiredImages.mockResolvedValue(3);
    expect(await runRetention('u1', NOW, OPTS)).toBe(3);
    expect(repo.getAllSlips).toHaveBeenCalledWith('u1');
    expect(repo.getTicket).toHaveBeenCalledWith('u1', 'T1');
    expect(repo.getReadings).toHaveBeenCalledWith('u1', 'T1');
    expect(repo.scheduleImagesDeletion).toHaveBeenCalledWith('u1', 'T1-1', 'c1', WHEN);
    expect(repo.deleteExpiredImages).toHaveBeenCalledWith('u1', NOW);
    expect(retentionMemo('u1').load()).toEqual(['T1-1@c1']);

    // La próxima vez, esa captura no vuelve a pedir sus imágenes.
    repo.scheduleImagesDeletion.mockClear();
    await runRetention('u1', NOW + 1, OPTS);
    expect(repo.scheduleImagesDeletion).not.toHaveBeenCalled();
  });

  it('sin conexión no lee ni borra nada', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      expect(await runRetention('u1', NOW, OPTS)).toBe(0);
      expect(repo.getAllSlips).not.toHaveBeenCalled();
      expect(repo.deleteExpiredImages).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    }
  });
});
