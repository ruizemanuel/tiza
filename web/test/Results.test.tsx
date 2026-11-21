// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { ClassDoc, ReadingBatchDoc, SlipDoc, SlipImagesDoc, SuggestionDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * La página de resultados con la capa de datos simulada: el ticket, el curso, las tiras, las lecturas, las sugerencias
 * y las imágenes los pone la prueba; appendReadings y setGroupOverride solo registran. Los estados y el diagnóstico
 * salen con las reglas de verdad.
 */
const h = vi.hoisted(() => ({
  ticket: null as unknown,
  classes: [] as { id: string; doc: unknown }[],
  slips: [] as unknown[],
  batches: [] as unknown[],
  suggestions: [] as { id: string; doc: unknown }[],
  images: new Map<string, unknown>(),
  appendReadings: vi.fn(async (_uid: string, _batch: unknown) => {}),
  setGroupOverride: vi.fn(async (_uid: string, _ticketId: string, _seat: number, _group: unknown) => {}),
}));

vi.mock('../src/app/session', () => ({
  useSession: () => ({
    user: { uid: 'u1', isAnonymous: false, displayName: null },
    deviceId: 'device-1',
    config: { arbiterAutoAccept: false },
  }),
}));
vi.mock('../src/data/repo', () => {
  const feed = (value: () => unknown) => (...args: unknown[]) => {
    const cb = args.find((a) => typeof a === 'function') as (v: unknown, dropped?: number) => void;
    cb(value(), 0);
    return () => {};
  };
  return {
    subscribeTicket: feed(() => h.ticket),
    subscribeClasses: feed(() => h.classes),
    subscribeSlips: feed(() => h.slips),
    subscribeReadings: feed(() => h.batches),
    subscribeSuggestions: feed(() => h.suggestions),
    subscribeSlipImages: (_uid: string, slipId: string, cb: (images: unknown) => void) => {
      cb(h.images.get(slipId) ?? null);
      return () => {};
    },
    appendReadings: h.appendReadings,
    setGroupOverride: h.setGroupOverride,
  };
});

const { Results } = await import('../src/app/pages/Results');

const TICKET_ID = 'K7M2Q9XA';
const CLASS_ID = 'c1';
const KEY = generateClassKey();
const M35 = 'gemini-3.5-flash-lite';
const M31 = 'gemini-3.1-flash-lite';

function ticket(): TicketDoc {
  return {
    topic: 'Fracciones',
    grade: '5',
    language: 'es',
    questions: [
      { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
      { n: 2, prompt: '3 × 4', type: 'integer', key: '12', acceptEquivalentFractions: false },
      { n: 3, prompt: 'Mayor: A) 1/2 B) 1/3', type: 'choice', key: 'A', acceptEquivalentFractions: false },
      { n: 4, prompt: '10 − 4', type: 'integer', key: '6', acceptEquivalentFractions: false },
    ],
    misconceptions: [
      { id: 'm1', name: 'Adds tops and bottoms', explanation: 'e1', hint: 'h1' },
      { id: 'm2', name: 'Subtracts the wrong way', explanation: 'e2', hint: 'h2' },
    ],
    errorMap: [{ question: 1, answer: '2/5', misconceptionId: 'm1' }],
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
  return { name: '5B', grade: '5', language: 'es', seatCount: 5, roster: await sealRoster(KEY, CLASS_ID, { names: { '1': 'Ava M.', '2': 'Bruno T.' } }), createdAt: 1, demo: false };
}

function slipEntry(seat: number, exhaustedBoxes: number[] = []) {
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
    attempts: { captureId, log: {}, exhaustedBoxes },
  };
  return { id: `${TICKET_ID}-${seat}`, doc, hasPendingWrites: false };
}

type BoxReading = Reading & { box: number };

/** Las dos lecturas de la nube de cada casillero: [vista, vista invertida]; con un texto solo, coinciden. */
function cloudBatches(seat: number, raws: (string | [string, string])[]): ReadingBatchDoc[] {
  const pick = (raw: string | [string, string], k: 0 | 1) => (typeof raw === 'string' ? raw : raw[k]);
  const view: BoxReading[] = raws.map((raw, i) => ({ box: i + 1, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: M35, raw: pick(raw, 0), at: 10 }));
  const reversed: BoxReading[] = raws.map((raw, i) => ({ box: i + 1, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: M31, raw: pick(raw, 1), at: 20 }));
  const batch = (readings: BoxReading[]): ReadingBatchDoc => ({ ticketId: TICKET_ID, seat, captureId: `cap-${seat}`, deviceId: 'device-9', readings });
  return [batch(view), batch(reversed)];
}

/** Los lotes sin la lectura de la vista invertida de ese casillero de ese alumno: le queda una sola lectura. */
function withoutSecondReading(batches: ReadingBatchDoc[], seat: number, box: number): ReadingBatchDoc[] {
  return batches.map((b) => (b.seat === seat ? { ...b, readings: b.readings.filter((r) => !(r.box === box && r.readerId === 'cloud:boxes_view_reversed')) } : b));
}

function imagesOf(seat: number): SlipImagesDoc {
  return {
    ticketId: TICKET_ID,
    seat,
    captureId: `cap-${seat}`,
    boxesView: Uint8Array.of(1),
    boxesViewReversed: Uint8Array.of(2),
    boxes: [3, 4, 5, 6].map((b) => Uint8Array.of(seat, b)),
    deleteAfter: null,
  };
}

function suggestion(answer: string, misconceptionId: string): { id: string; doc: SuggestionDoc } {
  return {
    id: `s-${answer}`,
    doc: { ticketId: TICKET_ID, question: 1, answer, misconceptionId, newMisconception: null, status: 'suggested', source: 'IN_CLOUD', model: M35 },
  };
}

function start(withKey = true) {
  const store = memoryKeyStore();
  if (withKey) void store.save(CLASS_ID, KEY);
  return render(
    <I18nProvider lang="en" onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/results`]}>
          <Routes>
            <Route path="/ticket/:ticketId/results" element={<Results />} />
          </Routes>
        </MemoryRouter>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

/** La pregunta n de la página. */
function question(n: number): HTMLElement {
  return screen.getByRole('region', { name: `Question ${n}` });
}

/** Una tecla sobre la página, fuera de todo campo. */
async function press(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.body, { key });
  });
}

beforeEach(async () => {
  h.ticket = ticket();
  h.classes = [{ id: CLASS_ID, doc: await classDoc() }];
  // N.º 1: el error del mapa en P1. N.º 2: una respuesta imprevista en P1 y P2 en disputa (3 u 8). N.º 3: todo bien.
  // N.º 4: en P1, una respuesta que la nube sugirió como el error m1. N.º 5 no entregó.
  h.slips = [1, 2, 3, 4].map((seat) => slipEntry(seat));
  h.batches = [
    ...cloudBatches(1, ['2/5', '12', 'A', '6']),
    ...cloudBatches(2, ['7/12', ['3', '8'], 'A', '6']),
    ...cloudBatches(3, ['5/6', '12', 'A', '6']),
    ...cloudBatches(4, ['3/5', '12', 'A', '6']),
  ];
  h.suggestions = [suggestion('3/5', 'm1')];
  h.images = new Map([1, 2, 3, 4].map((seat) => [`${TICKET_ID}-${seat}`, imagesOf(seat)]));
  h.appendReadings.mockClear();
  h.setGroupOverride.mockClear();
});
afterEach(cleanup);

describe('resultados', () => {
  it('el encabezado y, por pregunta, el enunciado y las filas; un error cuenta los suyos más los sugeridos', () => {
    start();
    expect(screen.getByText('Fracciones · Grade 5 · 5B · submitted 4 of 5')).toBeTruthy();
    const q1 = question(1);
    expect(within(q1).getByText('1/2 + 1/3')).toBeTruthy();
    expect(within(q1).getByRole('button', { name: 'Correct: 1. Show the answers' })).toBeTruthy();
    expect(within(q1).getByRole('button', { name: 'Adds tops and bottoms: 2. Show the answers' })).toBeTruthy();
    expect(within(q1).getByText('Suggested: 1')).toBeTruthy();
    expect(within(q1).getByRole('button', { name: 'Unclassified: 1. Show the answers' })).toBeTruthy();
    // Sin nadie, la fila no aparece; Bien, siempre.
    expect(within(q1).queryByText('Subtracts the wrong way')).toBeNull();
    expect(within(q1).queryByText('Blank')).toBeNull();
    expect(within(question(2)).getByRole('button', { name: 'Still to review: 1. Show the answers' })).toBeTruthy();
  });

  it('tocar un número abre sus recortes con el valor leído, el nombre y la fuente; tocar un recorte abre la revisión, que guarda una lectura del docente', async () => {
    start();
    fireEvent.click(within(question(2)).getByRole('button', { name: 'Still to review: 1. Show the answers' }));
    const grid = screen.getByRole('region', { name: 'Question 2 · Still to review' });
    const name = await within(grid).findByText('No. 2 · Bruno T.');
    expect(name.getAttribute('translate')).toBe('no');
    expect(within(grid).getByText('3 / 8')).toBeTruthy();
    expect(within(grid).getByRole('button', { name: /In the cloud/ })).toBeTruthy();
    expect(screen.queryByText('What does it say?')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Review box 2 of No. 2' }));
    expect(screen.getByText('What does it say?')).toBeTruthy();
    await press('2');
    expect(h.appendReadings).toHaveBeenCalledTimes(1);
    expect(h.appendReadings.mock.calls[0]).toEqual([
      'u1',
      {
        ticketId: TICKET_ID,
        seat: 2,
        captureId: 'cap-2',
        deviceId: 'device-1',
        readings: [{ readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw: '8', at: expect.any(Number), box: 2 }],
      },
    ]);
    expect(screen.queryByText('What does it say?')).toBeNull();
  });

  it('las sugeridas llevan "Suggested" en su recorte', async () => {
    start();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Adds tops and bottoms: 2. Show the answers' }));
    const grid = screen.getByRole('region', { name: 'Question 1 · Adds tops and bottoms' });
    const items = within(grid).getAllByRole('listitem');
    expect(items.map((item) => within(item).queryByText('Suggested') !== null)).toEqual([false, true]);
    expect(within(items[1]).getByText('3/5')).toBeTruthy();
  });

  it('una sola revisión abierta a la vez, y una sola grilla de evidencia en la página', () => {
    start();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Adds tops and bottoms: 2. Show the answers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review box 1 of No. 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review box 1 of No. 4' }));
    expect(screen.getAllByText('What does it say?')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Review box 1 of No. 4' }).getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(within(question(2)).getByRole('button', { name: 'Still to review: 1. Show the answers' }));
    expect(screen.queryByRole('region', { name: 'Question 1 · Adds tops and bottoms' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Question 2 · Still to review' })).toBeTruthy();
    expect(screen.queryByText('What does it say?')).toBeNull();
  });

  it('"Para mañana": los grupos con sus nombres, y mover a un alumno o devolverlo a su grupo automático', async () => {
    start();
    const groups = screen.getByRole('region', { name: 'For tomorrow' });
    expect(within(groups).getByRole('heading', { name: 'Ready to move on (1)' })).toBeTruthy();
    expect(within(groups).getByRole('heading', { name: 'Adds tops and bottoms (2)' })).toBeTruthy();
    expect(within(groups).getByRole('heading', { name: 'Still being read or reviewed (1)' })).toBeTruthy();
    expect(within(groups).getByRole('heading', { name: 'Did not submit (1)' })).toBeTruthy();
    const m1 = within(groups).getByRole('heading', { name: 'Adds tops and bottoms (2)' }).closest('li') as HTMLElement;
    expect((await within(m1).findByText('No. 1 · Ava M.')).getAttribute('translate')).toBe('no');
    expect(within(m1).getByText('No. 4')).toBeTruthy();
    expect(within(groups).getByLabelText('Student').getAttribute('translate')).toBe('no');

    fireEvent.change(within(groups).getByLabelText('Student'), { target: { value: '2' } });
    fireEvent.change(within(groups).getByLabelText('Group'), { target: { value: 'close_look' } });
    await act(async () => {
      fireEvent.click(within(groups).getByRole('button', { name: 'Move' }));
    });
    expect(h.setGroupOverride).toHaveBeenLastCalledWith('u1', TICKET_ID, 2, 'close_look');
    expect(within(groups).getByText('No. 2 is now in “Take a closer look”.')).toBeTruthy();

    fireEvent.change(within(groups).getByLabelText('Group'), { target: { value: 'auto' } });
    await act(async () => {
      fireEvent.click(within(groups).getByRole('button', { name: 'Move' }));
    });
    expect(h.setGroupOverride).toHaveBeenLastCalledWith('u1', TICKET_ID, 2, null);
  });

  it('un alumno movido aparece en su grupo nuevo, marcado', () => {
    h.ticket = { ...ticket(), groupOverrides: { '3': 'close_look' } };
    start();
    const groups = screen.getByRole('region', { name: 'For tomorrow' });
    expect(within(groups).queryByRole('heading', { name: /^Ready to move on/ })).toBeNull();
    const closeLook = within(groups).getByRole('heading', { name: 'Take a closer look (1)' }).closest('li') as HTMLElement;
    expect(within(closeLook).getByText('No. 3')).toBeTruthy();
    expect(within(closeLook).getByText('Moved')).toBeTruthy();
  });

  it('un casillero que espera una lectura no va a "Still to review": tiene su fila; uno agotado sí va a revisión', () => {
    // N.º 2 y N.º 4 tienen una sola lectura en P2; el registro guardado de N.º 4 dice que la segunda ya no llega.
    h.slips = [slipEntry(1), slipEntry(2), slipEntry(3), slipEntry(4, [2])];
    h.batches = withoutSecondReading(
      withoutSecondReading(
        [
          ...cloudBatches(1, ['2/5', '12', 'A', '6']),
          ...cloudBatches(2, ['7/12', '12', 'A', '6']),
          ...cloudBatches(3, ['5/6', '12', 'A', '6']),
          ...cloudBatches(4, ['3/5', '12', 'A', '6']),
        ],
        2,
        2,
      ),
      4,
      2,
    );
    start();
    const q2 = question(2);
    fireEvent.click(within(q2).getByRole('button', { name: 'Waiting for a reading: 1. Show the answers' }));
    const waiting = screen.getByRole('region', { name: 'Question 2 · Waiting for a reading' });
    expect(within(waiting).getAllByRole('listitem').map((item) => within(item).getByRole('button', { name: /^Review box/ }).getAttribute('aria-label'))).toEqual([
      'Review box 2 of No. 2',
    ]);
    fireEvent.click(within(q2).getByRole('button', { name: 'Still to review: 1. Show the answers' }));
    const toReview = screen.getByRole('region', { name: 'Question 2 · Still to review' });
    expect(within(toReview).getAllByRole('listitem').map((item) => within(item).getByRole('button', { name: /^Review box/ }).getAttribute('aria-label'))).toEqual([
      'Review box 2 of No. 4',
    ]);
    // El grupo de los dos dice lo que es cierto de ambos.
    const groups = screen.getByRole('region', { name: 'For tomorrow' });
    expect(within(groups).getByRole('heading', { name: 'Still being read or reviewed (2)' })).toBeTruthy();
  });

  it('pasar a otra fila de la misma pregunta cierra el recorte abierto', () => {
    start();
    const q1 = question(1);
    fireEvent.click(within(q1).getByRole('button', { name: 'Correct: 1. Show the answers' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review box 1 of No. 3' }));
    expect(screen.getByText('What does it say?')).toBeTruthy();
    fireEvent.click(within(q1).getByRole('button', { name: 'Unclassified: 1. Show the answers' }));
    fireEvent.click(within(q1).getByRole('button', { name: 'Correct: 1. Show the answers' }));
    expect(screen.queryByText('What does it say?')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review box 1 of No. 3' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('sin la clave del curso en este equipo, solo números', async () => {
    start(false);
    fireEvent.click(within(question(2)).getByRole('button', { name: 'Still to review: 1. Show the answers' }));
    expect(await screen.findAllByText('No. 2')).not.toHaveLength(0);
    expect(screen.queryByText(/Bruno/)).toBeNull();
    expect(screen.queryByText(/Ava/)).toBeNull();
  });

  it('el panel de transparencia, plegado, cuenta los casilleros por cómo se resolvieron y las llamadas por ruta', () => {
    start();
    const summary = screen.getByText('How this ticket was read');
    const panel = summary.closest('details') as HTMLDetailsElement;
    expect(panel.open).toBe(false);
    const count = (label: string) => within(panel).getByText(label).closest('div')?.querySelector('dd')?.textContent;
    expect(count('Accepted: two readings agreed')).toBe('15');
    expect(count('To review')).toBe('1');
    expect(count('Reviewed by the teacher')).toBe('0');
    expect(count('In the cloud')).toBe('8');
    expect(count('On this device')).toBe('0');
    expect(count('Failed calls')).toBe('0');
    expect(within(panel).queryByText('Recorded reading')).toBeNull();
  });
});
