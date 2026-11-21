// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { SlipEntry } from '../src/data/repo';
import type { ClassDoc, ReadingBatchDoc, SlipDoc, SlipImagesDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * La página de revisión con la capa de datos simulada: el ticket, el curso, las tiras, los lotes de lecturas y las
 * imágenes los pone la prueba; appendReadings solo registra el lote. Los estados salen de las lecturas con las reglas
 * de verdad (displayStates). Los atajos van como teclas sobre la página, como los recibe el navegador.
 */
const h = vi.hoisted(() => ({
  ticket: null as unknown,
  classes: [] as { id: string; doc: unknown }[],
  slips: [] as unknown[],
  batches: [] as unknown[],
  images: new Map<string, unknown>(),
  appendReadings: vi.fn(async (_uid: string, _batch: unknown) => {}),
}));

vi.mock('../src/app/session', () => ({
  useSession: () => ({
    user: { uid: 'u1', isAnonymous: false, displayName: null },
    deviceId: 'device-1',
    config: { arbiterAutoAccept: false },
  }),
}));
vi.mock('../src/data/repo', () => ({
  subscribeTicket: (_uid: string, _id: string, cb: (ticket: unknown) => void) => {
    cb(h.ticket);
    return () => {};
  },
  subscribeClasses: (_uid: string, cb: (classes: unknown[]) => void) => {
    cb(h.classes);
    return () => {};
  },
  subscribeSlips: (_uid: string, _ticketId: string, cb: (slips: unknown[]) => void) => {
    cb(h.slips);
    return () => {};
  },
  subscribeReadings: (_uid: string, _ticketId: string, cb: (batches: unknown[], dropped: number) => void) => {
    cb(h.batches, 0);
    return () => {};
  },
  subscribeSlipImages: (_uid: string, slipId: string, cb: (images: unknown) => void) => {
    cb(h.images.get(slipId) ?? null);
    return () => {};
  },
  appendReadings: h.appendReadings,
}));

const { Review } = await import('../src/app/pages/Review');

const TICKET_ID = 'K7M2Q9XA';
const CLASS_ID = 'c1';
const KEY = generateClassKey();

function ticket(): TicketDoc {
  return {
    topic: 'Fracciones',
    grade: '5',
    language: 'es',
    questions: [
      { n: 1, prompt: '3 × 4 =', type: 'integer', key: '12', acceptEquivalentFractions: false },
      { n: 2, prompt: '1/2 = ?/4', type: 'fraction', key: '2/4', acceptEquivalentFractions: false },
      { n: 3, prompt: '3 en letras', type: 'word', key: 'tres', acceptEquivalentFractions: false },
      { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3', type: 'choice', key: 'A', acceptEquivalentFractions: false },
    ],
    misconceptions: [],
    errorMap: [],
    classId: CLASS_ID,
    status: 'approved',
    layoutId: 'T1',
    createdAt: 1,
    approvedAt: 2,
    generatedBy: null,
    groupOverrides: {},
    demo: false,
  };
}

async function classDoc(): Promise<ClassDoc> {
  return { name: '5B', grade: '5', language: 'es', seatCount: 4, roster: await sealRoster(KEY, CLASS_ID, { names: { '1': 'Ava M.', '2': 'Bruno T.' } }), createdAt: 1, demo: false };
}

function slipEntry(seat: number): SlipEntry {
  const captureId = `cap-${seat}`;
  const doc: SlipDoc = {
    ticketId: TICKET_ID,
    seat,
    captureId,
    capturedAt: seat,
    capturedBy: 'device-9',
    boxCount: 4,
    refined: true,
    cropFlags: [false, false, false, false],
    boxFit: ['box', 'box', 'box', 'box'],
    sample: false,
    claim: null,
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
  };
  return { id: `${TICKET_ID}-${seat}`, doc, hasPendingWrites: false };
}

type BoxReading = Reading & { box: number };

const nano = (box: number, readerId: 'nano:per_box' | 'nano:boxes_view', raw: string, at: number): BoxReading => ({
  box,
  readerId,
  kind: readerId === 'nano:per_box' ? 'per_box' : 'boxes_view',
  source: 'ON_DEVICE',
  model: 'gemini-nano',
  raw,
  at,
});

const recorded = (box: number, readerId: 'cloud:boxes_view' | 'cloud:boxes_view_reversed', model: string, raw: string, at: number): BoxReading => ({
  box,
  readerId,
  kind: 'boxes_view',
  source: 'RECORDED',
  model,
  raw,
  at,
});

/** Dos lecturas de Nano por casillero: [lectura del casillero, lectura de la vista]. */
function nanoBatch(seat: number, raws: [string, string][]): ReadingBatchDoc {
  const readings = raws.flatMap(([a, b], i) => [nano(i + 1, 'nano:per_box', a, 10 + i), nano(i + 1, 'nano:boxes_view', b, 20 + i)]);
  return { ticketId: TICKET_ID, seat, captureId: `cap-${seat}`, deviceId: 'device-9', readings };
}

function imagesOf(seat: number): SlipImagesDoc {
  return {
    ticketId: TICKET_ID,
    seat,
    captureId: `cap-${seat}`,
    boxesView: Uint8Array.of(1),
    boxesViewReversed: Uint8Array.of(2),
    boxes: [3, 4, 5, 6].map((b) => Uint8Array.of(b)),
    deleteAfter: null,
  };
}

function start(query = '') {
  const store = memoryKeyStore();
  void store.save(CLASS_ID, KEY);
  return render(
    <I18nProvider lang="en" onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/review${query}`]}>
          <Routes>
            <Route path="/ticket/:ticketId/review" element={<Review />} />
          </Routes>
        </MemoryRouter>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

/** Una tecla sobre la página, fuera de todo campo. */
async function press(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.body, { key });
  });
}

/** El lote que guardó la última confirmación. */
function lastBatch(): ReadingBatchDoc {
  const calls = h.appendReadings.mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  const [uid, batch] = calls[calls.length - 1];
  expect(uid).toBe('u1');
  return batch as ReadingBatchDoc;
}

beforeEach(async () => {
  h.ticket = ticket();
  h.classes = [{ id: CLASS_ID, doc: await classDoc() }];
  // N.º 1: la pregunta 1 en disputa (3 u 8), la 2 y la 4 aceptadas, la 3 (palabra con Nano) a revisión.
  h.slips = [slipEntry(1)];
  h.batches = [
    nanoBatch(1, [
      ['3', '8'],
      ['2/4', '2/4'],
      ['tres', 'tres'],
      ['A', 'A'],
    ]),
  ];
  h.images = new Map([[`${TICKET_ID}-1`, imagesOf(1)]]);
  h.appendReadings.mockClear();
});
afterEach(cleanup);

describe('revisión de un toque', () => {
  it('agrupada por pregunta: el recorte grande, el número y el nombre, y los candidatos', async () => {
    start();
    expect(screen.getByRole('heading', { name: 'Question 1 · 1 left' })).toBeTruthy();
    expect(await screen.findByText('No. 1 · Ava M.')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Box 1 of No. 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^3/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^8/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /On this device/ })).toBeTruthy();
  });

  it('"2" guarda el segundo candidato como lectura del docente, con la captura vigente, y pasa al siguiente', async () => {
    start();
    await press('2');
    expect(lastBatch()).toEqual({
      ticketId: TICKET_ID,
      seat: 1,
      captureId: 'cap-1',
      deviceId: 'device-1',
      readings: [{ readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw: '8', at: expect.any(Number), box: 1 }],
    });
    expect(screen.getByRole('heading', { name: 'Question 3 · 1 left' })).toBeTruthy();
  });

  it('"b" guarda una lectura del docente con raw vacío', async () => {
    start();
    await press('b');
    const [reading] = lastBatch().readings;
    expect(reading).toMatchObject({ readerId: 'teacher', raw: '', box: 1 });
    expect(reading).not.toHaveProperty('mark');
  });

  it('"i" guarda mark: illegible', async () => {
    start();
    await press('i');
    expect(lastBatch().readings[0]).toMatchObject({ readerId: 'teacher', raw: '', mark: 'illegible', box: 1 });
  });

  it('"o", "3 cm" y Enter en una pregunta integer avisa; un segundo Enter guarda "3 cm" tal cual', async () => {
    start();
    await press('o');
    const input = screen.getByLabelText('Other answer') as HTMLInputElement;
    expect(input.getAttribute('inputmode')).toBe('numeric');
    fireEvent.change(input, { target: { value: '3 cm' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(screen.getByText(/is not a valid “Whole number” answer/)).toBeTruthy();
    expect(h.appendReadings).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(lastBatch().readings[0]).toMatchObject({ readerId: 'teacher', raw: '3 cm', box: 1 });
  });

  it('un texto válido en "Otra…" se guarda con el primer Enter', async () => {
    start();
    await press('o');
    const input = screen.getByLabelText('Other answer');
    fireEvent.change(input, { target: { value: '12' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
    });
    expect(lastBatch().readings[0]).toMatchObject({ raw: '12', box: 1 });
  });

  it('"j" y "→" pasan al siguiente; "k" y "←" vuelven', async () => {
    start();
    await press('j');
    expect(screen.getByRole('heading', { name: 'Question 3 · 1 left' })).toBeTruthy();
    await press('k');
    expect(screen.getByRole('heading', { name: 'Question 1 · 1 left' })).toBeTruthy();
    await press('ArrowRight');
    expect(screen.getByRole('heading', { name: 'Question 3 · 1 left' })).toBeTruthy();
    await press('ArrowLeft');
    expect(screen.getByRole('heading', { name: 'Question 1 · 1 left' })).toBeTruthy();
    expect(h.appendReadings).not.toHaveBeenCalled();
  });

  it('una tarjeta cuyo par es RECORDED muestra solo la etiqueta "Recorded reading"', async () => {
    h.slips = [slipEntry(2)];
    h.batches = [
      {
        ticketId: TICKET_ID,
        seat: 2,
        captureId: 'cap-2',
        deviceId: 'device-9',
        readings: [recorded(1, 'cloud:boxes_view', 'gemini-3.5-flash-lite', '5', 30), recorded(1, 'cloud:boxes_view_reversed', 'gemini-3.1-flash-lite', '6', 31)],
      },
    ];
    h.images = new Map([[`${TICKET_ID}-2`, imagesOf(2)]]);
    start();
    expect(await screen.findByText('No. 2 · Bruno T.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Recorded reading/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /In the cloud/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /On this device/ })).toBeNull();
  });

  it('un casillero pendiente entra solo con ?manual=1', async () => {
    // Solo la pregunta 1 tiene lecturas: de la 2 a la 4, pendientes.
    h.batches = [nanoBatch(1, [['3', '8']])];
    start();
    // Sin la carga a mano, solo la pregunta 1: "j" no tiene adónde ir.
    expect(screen.getByText('1 of 1')).toBeTruthy();
    await press('j');
    expect(screen.getByRole('heading', { name: 'Question 1 · 1 left' })).toBeTruthy();
    cleanup();
    start('?manual=1');
    expect(screen.getByText('1 of 4')).toBeTruthy();
    await press('j');
    expect(screen.getByRole('heading', { name: 'Question 2 · 1 left' })).toBeTruthy();
  });

  it('sin nada por revisar lo dice', () => {
    h.batches = [
      nanoBatch(1, [
        ['3', '3'],
        ['2/4', '2/4'],
        ['', ''],
        ['A', 'A'],
      ]),
    ];
    start();
    expect(screen.getByText('Nothing left to review.')).toBeTruthy();
  });
});
