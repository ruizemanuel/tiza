// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { DEMO_LIMIT_DETAIL } from '../src/ai/modelClient';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { ReadingContext } from '../src/app/reading/useEngine';
import type { ReadingSession } from '../src/app/reading/useEngine';
import { generateClassKey, noteAad, open, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { ClassDoc, NoteDoc, PlanDoc, ReadingBatchDoc, SlipDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * The "Act" page with the data layer mocked: the tickets, the class, the slips and the readings are set by the test,
 * and the saved plan and notes come back through their subscription. The model tasks are answered by the test. The
 * states and the diagnosis come out of the real rules.
 */
const h = vi.hoisted(() => ({
  online: true,
  tickets: new Map<string, unknown>(),
  classes: [] as { id: string; doc: unknown }[],
  slips: new Map<string, unknown[]>(),
  batches: new Map<string, unknown[]>(),
  plan: null as unknown,
  planListeners: new Set<(plan: unknown) => void>(),
  notes: [] as { id: string; doc: { seat: number } }[],
  noteListeners: new Set<(notes: unknown[]) => void>(),
  subscribeTickets: vi.fn(),
  savePlan: vi.fn(),
  saveNote: vi.fn(),
  saveTicket: vi.fn(async (_uid: string, _id: string, _ticket: unknown) => {}),
  runTextTask: vi.fn(),
  runTask: vi.fn(),
  demoBudgetArgs: [] as unknown[][],
  reportLocalFailure: vi.fn(),
}));

vi.mock('../src/app/session', () => ({
  useSession: () => ({
    user: { uid: 'u1', isAnonymous: false, displayName: null },
    deviceId: 'device-1',
    config: { arbiterAutoAccept: false, textModels: ['model-a', 'model-b'] },
    online: h.online,
  }),
}));
vi.mock('../src/data/repo', () => {
  const byTicket = (map: () => Map<string, unknown[]>) => (_uid: string, ticketId: string, cb: (v: unknown[], dropped?: number) => void) => {
    cb(map().get(ticketId) ?? [], 0);
    return () => {};
  };
  return {
    subscribeTicket: (_uid: string, ticketId: string, cb: (t: unknown) => void) => {
      cb(h.tickets.get(ticketId) ?? null);
      return () => {};
    },
    subscribeClasses: (_uid: string, cb: (c: unknown) => void) => {
      cb(h.classes);
      return () => {};
    },
    subscribeSlips: byTicket(() => h.slips),
    subscribeReadings: byTicket(() => h.batches),
    subscribeSuggestions: (_uid: string, _ticketId: string, cb: (s: unknown[]) => void) => {
      cb([]);
      return () => {};
    },
    subscribeTickets: (...args: unknown[]) => h.subscribeTickets(...args),
    subscribePlan: (_uid: string, _ticketId: string, cb: (plan: unknown) => void) => {
      h.planListeners.add(cb);
      cb(h.plan);
      return () => h.planListeners.delete(cb);
    },
    savePlan: (...args: unknown[]) => h.savePlan(...args),
    subscribeNotes: (_uid: string, _ticketId: string, cb: (notes: unknown[]) => void) => {
      h.noteListeners.add(cb);
      cb(h.notes);
      return () => h.noteListeners.delete(cb);
    },
    saveNote: (...args: unknown[]) => h.saveNote(...args),
    saveTicket: (...args: [string, string, unknown]) => h.saveTicket(...args),
  };
});
vi.mock('../src/ai/textTask', () => ({ runTextTask: (...args: unknown[]) => h.runTextTask(...args) }));
vi.mock('../src/ai/runTask', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/ai/runTask')>()),
  runTask: (...args: unknown[]) => h.runTask(...args),
}));
vi.mock('../src/ai/firebaseModelClient', () => ({ createFirebaseModelClient: () => ({ fake: true }) }));
vi.mock('../src/ai/appTask', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/ai/appTask')>();
  return {
    ...real,
    demoBudget: (...args: Parameters<typeof real.demoBudget>) => {
      h.demoBudgetArgs.push(args);
      return real.demoBudget(...args);
    },
  };
});

const { Act } = await import('../src/app/pages/Act');

const TICKET_ID = 'K7M2Q9XA';
const EARLIER_ID = 'B3C4D5E6';
const CLASS_ID = 'c1';
const KEY = generateClassKey();
const M35 = 'gemini-3.5-flash-lite';
const M31 = 'gemini-3.1-flash-lite';

function ticket(over: Partial<TicketDoc> = {}): TicketDoc {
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
    errorMap: [
      { question: 1, answer: '2/5', misconceptionId: 'm1' },
      { question: 4, answer: '14', misconceptionId: 'm2' },
    ],
    classId: CLASS_ID,
    status: 'approved',
    layoutId: 'T1',
    createdAt: 10,
    approvedAt: 20,
    generatedBy: null,
    groupOverrides: {},
    demo: false,
    ...over,
  };
}

/** An earlier ticket of the class, with a misconception of the same name (in lowercase) as today's m1. */
function earlier(): TicketDoc {
  return ticket({
    topic: 'Fracciones I',
    misconceptions: [{ id: 'p1', name: 'adds tops and bottoms', explanation: 'e', hint: 'h' }],
    errorMap: [{ question: 1, answer: '2/5', misconceptionId: 'p1' }],
    createdAt: 1,
    approvedAt: 2,
  });
}

async function classDoc(): Promise<ClassDoc> {
  return { name: '5B', grade: '5', language: 'es', seatCount: 3, roster: await sealRoster(KEY, CLASS_ID, { names: { '1': 'Ava M.', '2': 'Bruno T.' } }), createdAt: 1, demo: false };
}

function slipEntry(ticketId: string, seat: number) {
  const captureId = `cap-${ticketId}-${seat}`;
  const doc: SlipDoc = {
    ticketId,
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
  return { id: `${ticketId}-${seat}`, doc, hasPendingWrites: false };
}

/** The two cloud readings of each box, which agree: each box ends up accepted. */
function cloudBatches(ticketId: string, seat: number, raws: string[]): ReadingBatchDoc[] {
  const reading = (box: number, readerId: 'cloud:boxes_view' | 'cloud:boxes_view_reversed', model: string, raw: string, at: number): Reading & { box: number } => ({
    box,
    readerId,
    kind: 'boxes_view',
    source: 'IN_CLOUD',
    model,
    raw,
    at,
  });
  const batch = (readings: (Reading & { box: number })[]): ReadingBatchDoc => ({ ticketId, seat, captureId: `cap-${ticketId}-${seat}`, deviceId: 'device-9', readings });
  return [
    batch(raws.map((raw, i) => reading(i + 1, 'cloud:boxes_view', M35, raw, 10))),
    batch(raws.map((raw, i) => reading(i + 1, 'cloud:boxes_view_reversed', M31, raw, 20))),
  ];
}

function readingSession(capability: ReadingSession['capability']): ReadingSession {
  return {
    capability,
    enabling: null,
    enableFailed: false,
    enable: vi.fn(),
    engine: 'running',
    progress: null,
    routing: { preference: 'auto', cloudImagesEnabled: true, localReading2: 'nano', deviceCanReadLocal: capability === 'ready', localReaderActiveWithin24h: true, online: true },
    isForced: () => false,
    forceCloud: vi.fn(),
    reportLocalFailure: h.reportLocalFailure,
  };
}

/** The key store of this device, with the class key. */
function withKey() {
  const store = memoryKeyStore();
  void store.save(CLASS_ID, KEY);
  return store;
}

function start({ withKey: keyed = true, capability = 'unavailable' as ReadingSession['capability'], keyNeverLoads = false } = {}) {
  const store = keyed ? withKey() : memoryKeyStore();
  // A key that never finishes loading leaves the class list in 'loading'.
  if (keyNeverLoads) store.load = () => new Promise(() => {});
  return render(
    <I18nProvider lang="en" onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <ReadingContext value={readingSession(capability)}>
          <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/act`]}>
            <Routes>
              <Route path="/ticket/:ticketId/act" element={<Act />} />
              <Route path="/ticket/:ticketId/edit" element={<p>EDITOR</p>} />
              <Route path="/class/:classId" element={<p>CLASS PAGE</p>} />
            </Routes>
          </MemoryRouter>
        </ReadingContext>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

/** The button, once it can be used: while the names of the class are opening, the ones that call a model wait. */
async function enabled(container: HTMLElement, name: string): Promise<HTMLButtonElement> {
  const button = await within(container).findByRole<HTMLButtonElement>('button', { name });
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

/** The opened text of a saved note, with the class key and its `noteAad`. */
function openNote(note: NoteDoc): Promise<string> {
  return open(KEY, note.sealed, noteAad(note.classId, note.ticketId, note.seat));
}

const savedNotes = () => h.saveNote.mock.calls.map(([, note]) => note as NoteDoc);

beforeEach(async () => {
  h.online = true;
  h.tickets = new Map<string, unknown>([
    [TICKET_ID, ticket()],
    [EARLIER_ID, earlier()],
  ]);
  h.classes = [{ id: CLASS_ID, doc: await classDoc() }];
  // Today: seat 1 shows m1 in Q1; seat 2 has everything right; seat 3 did not hand in. Before: seat 1 showed "adds
  // tops…".
  h.slips = new Map([
    [TICKET_ID, [slipEntry(TICKET_ID, 1), slipEntry(TICKET_ID, 2)]],
    [EARLIER_ID, [slipEntry(EARLIER_ID, 1)]],
  ]);
  h.batches = new Map([
    [TICKET_ID, [...cloudBatches(TICKET_ID, 1, ['2/5', '12', 'A', '6']), ...cloudBatches(TICKET_ID, 2, ['5/6', '12', 'A', '6'])]],
    [EARLIER_ID, cloudBatches(EARLIER_ID, 1, ['2/5', '12', 'A', '6'])],
  ]);
  h.plan = null;
  h.planListeners.clear();
  h.notes = [];
  h.noteListeners.clear();
  h.subscribeTickets.mockReset();
  h.subscribeTickets.mockImplementation((_uid: string, classId: string, cb: (list: unknown[]) => void) => {
    cb([...h.tickets].filter(([, doc]) => (doc as TicketDoc).classId === classId).map(([id, doc]) => ({ id, doc })));
    return () => {};
  });
  h.savePlan.mockReset();
  h.savePlan.mockImplementation(async (_uid: string, plan: PlanDoc) => {
    h.plan = plan;
    for (const cb of h.planListeners) cb(plan);
  });
  h.saveNote.mockReset();
  h.saveNote.mockImplementation(async (_uid: string, note: NoteDoc) => {
    h.notes = [...h.notes.filter((n) => n.doc.seat !== note.seat), { id: `${note.ticketId}-${note.seat}`, doc: note }].sort((a, b) => a.doc.seat - b.doc.seat);
    for (const cb of h.noteListeners) cb(h.notes);
  });
  h.saveTicket.mockClear();
  h.runTextTask.mockReset();
  h.runTask.mockReset();
  h.reportLocalFailure.mockReset();
});
afterEach(cleanup);

const PLAN = {
  groups: [
    { key: 'ready', activity: 'Fraction strips race.', exercises: ['3/4 + 1/8', '2/3 + 1/6'] },
    { key: 'm:m1', activity: 'Fold paper strips.', exercises: ['1/2 + 1/4', '1/3 + 1/3'] },
  ],
  nextTicket: {
    questions: [{ prompt: '1/4 + 1/4', type: 'fraction', answer: '1/2', acceptEquivalentFractions: true }],
    misconceptions: [{ id: 'm1', name: 'Adds tops and bottoms', explanation: 'e', hint: 'h' }],
    errorMap: [{ question: 1, answer: '2/8', misconceptionId: 'm1' }],
  },
};

it('while the names of the class are opening, no button that calls a model can be used', async () => {
  start({ keyNeverLoads: true, capability: 'ready' });
  const plan = await screen.findByRole('region', { name: 'Reteach plan' });
  const message = screen.getByRole('region', { name: 'Message for the families' });
  const notes = screen.getByRole('region', { name: 'Notes for each student' });
  expect(within(plan).getByRole<HTMLButtonElement>('button', { name: 'Write the reteach plan' }).disabled).toBe(true);
  expect(within(plan).getByText('Opening the names of the class on this device…')).toBeTruthy();
  expect(within(message).getByRole<HTMLButtonElement>('button', { name: 'Write the message' }).disabled).toBe(true);
  expect(within(notes).queryByRole('button', { name: /Write/ })).toBeNull();
  fireEvent.click(within(plan).getByRole('button', { name: 'Write the reteach plan' }));
  fireEvent.click(within(message).getByRole('button', { name: 'Write the message' }));
  expect(h.runTextTask).not.toHaveBeenCalled();
});

describe('reteach plan', () => {
  it('sends the groups to the cloud with their size and their misconception, without names, and shows the saved plan with its source', async () => {
    h.runTextTask.mockResolvedValue({ ok: true, json: PLAN, source: 'IN_CLOUD', model: 'model-b', ms: 5, tried: ['model-a', 'model-b'] });
    start();
    const plan = await screen.findByRole('region', { name: 'Reteach plan' });
    fireEvent.click(await enabled(plan, 'Write the reteach plan'));

    await within(plan).findByText('Fold paper strips.');
    const [, taskId, input, models, forbidden] = h.runTextTask.mock.calls[0];
    expect(taskId).toBe('plan_reteach');
    expect(models).toEqual(['model-a', 'model-b']);
    expect(forbidden).toEqual(['Ava M.', 'Bruno T.']);
    expect(input).toEqual({
      language: 'es',
      topic: 'Fracciones',
      grade: '5',
      questions: [
        { n: 1, prompt: '1/2 + 1/3' },
        { n: 2, prompt: '3 × 4' },
        { n: 3, prompt: 'Mayor: A) 1/2 B) 1/3' },
        { n: 4, prompt: '10 − 4' },
      ],
      groups: [
        { key: 'ready', size: 1, misconception: null },
        { key: 'm:m1', size: 1, misconception: { name: 'Adds tops and bottoms', explanation: 'e1', hint: 'h1' } },
      ],
      includeNextTicket: true,
    });
    expect(JSON.stringify(input)).not.toMatch(/Ava|Bruno/);
    expect(h.savePlan).toHaveBeenCalledWith('u1', expect.objectContaining({ ticketId: TICKET_ID, plan: PLAN, source: 'IN_CLOUD', model: 'model-b' }));
    expect(within(plan).getByText('Adds tops and bottoms')).toBeTruthy();
    expect(within(plan).getByText('1/2 + 1/4')).toBeTruthy();
    expect(within(plan).getByRole('button', { name: /In the cloud/ })).toBeTruthy();
  });

  it('without the next ticket draft, it asks for it like that', async () => {
    h.runTextTask.mockResolvedValue({ ok: true, json: { ...PLAN, nextTicket: null }, source: 'IN_CLOUD', model: 'model-a', ms: 5, tried: ['model-a'] });
    start();
    const plan = await screen.findByRole('region', { name: 'Reteach plan' });
    fireEvent.click(within(plan).getByRole('checkbox', { name: 'Also draft the next ticket' }));
    fireEvent.click(await enabled(plan, 'Write the reteach plan'));
    await within(plan).findByText('Fold paper strips.');
    expect(h.runTextTask.mock.calls[0][2]).toMatchObject({ includeNextTicket: false });
    expect(within(plan).queryByRole('button', { name: 'Open the next ticket in the editor' })).toBeNull();
  });

  it('a model failure is shown and saves nothing', async () => {
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.topic', ms: 0, tried: ['model-a'] });
    start();
    const plan = await screen.findByRole('region', { name: 'Reteach plan' });
    fireEvent.click(await enabled(plan, 'Write the reteach plan'));
    expect((await within(plan).findByRole('alert')).textContent).toContain('the name of a student of this class');
    expect(h.savePlan).not.toHaveBeenCalled();
  });

  it('"Open the next ticket in the editor" creates a draft for the class with the source of the plan and opens the editor', async () => {
    h.plan = { ticketId: TICKET_ID, plan: PLAN, source: 'IN_CLOUD', model: 'model-b', createdAt: 30 };
    start();
    fireEvent.click(await screen.findByRole('button', { name: 'Open the next ticket in the editor' }));
    await screen.findByText('EDITOR');
    const [uid, id, doc] = h.saveTicket.mock.calls[0] as [string, string, TicketDoc];
    expect(uid).toBe('u1');
    expect(id).toMatch(/^[0-9A-Z]{8}$/);
    expect(doc).toMatchObject({
      classId: CLASS_ID,
      status: 'draft',
      topic: 'Fracciones',
      grade: '5',
      language: 'es',
      approvedAt: null,
      generatedBy: { source: 'IN_CLOUD', model: 'model-b' },
      questions: [{ n: 1, prompt: '1/4 + 1/4', type: 'fraction', key: '1/2', acceptEquivalentFractions: true }],
    });
  });

  it('a damaged draft of the next ticket shows a notice and creates nothing', async () => {
    h.plan = { ticketId: TICKET_ID, plan: { ...PLAN, nextTicket: { questions: 'x' } }, source: 'IN_CLOUD', model: 'model-b', createdAt: 30 };
    start();
    await screen.findByText('Fold paper strips.');
    fireEvent.click(screen.getByRole('button', { name: 'Open the next ticket in the editor' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The draft of the next ticket is damaged');
    expect(h.saveTicket).not.toHaveBeenCalled();
  });
});

describe('notes for each student', () => {
  it('without the class key on this device, it asks to link it and does not offer to write notes', async () => {
    start({ withKey: false, capability: 'ready' });
    const notes = await screen.findByRole('region', { name: 'Notes for each student' });
    await within(notes).findByText(/Link this device on the class page/);
    expect(within(notes).getByRole('link', { name: 'Go to the class page' }).getAttribute('href')).toBe(`/class/${CLASS_ID}`);
    expect(within(notes).queryByRole('button', { name: /Write/ })).toBeNull();
  });

  it('with local reading ready, it writes each note on the device with its history, seals it and saves it', async () => {
    h.runTask.mockImplementation(async (_client: unknown, _taskId: string, input: { studentName: string }) => ({
      ok: true,
      json: { text: `Note for ${input.studentName}.` },
      source: 'ON_DEVICE',
      model: 'gemini-nano',
      ms: 3,
    }));
    start({ capability: 'ready' });
    const notes = await screen.findByRole('region', { name: 'Notes for each student' });
    expect(within(notes).queryByRole('button', { name: /templates/ })).toBeNull();
    fireEvent.click(await within(notes).findByRole('button', { name: 'Write the notes on this device' }));
    // The sealed notes are saved in Firestore: the page does not say that nothing leaves the device.
    expect(within(notes).getByText(/No cloud model sees the names or the notes; each note is saved encrypted\./)).toBeTruthy();
    expect(within(notes).queryByText(/Nothing leaves this device/)).toBeNull();

    await waitFor(() => expect(h.saveNote).toHaveBeenCalledTimes(2));
    // The earlier tickets of the class are read only when the notes are requested.
    expect(h.subscribeTickets).toHaveBeenCalledWith('u1', CLASS_ID, expect.any(Function), expect.any(Function));
    expect(h.runTask.mock.calls.map(([, taskId, input, opts]) => [taskId, input, opts])).toEqual([
      [
        'student_note',
        { language: 'es', studentName: 'Ava M.', facts: { correct: 3, total: 4, shown: ['Adds tops and bottoms'], repeated: ['Adds tops and bottoms'], overcome: [] } },
        { route: 'on_device' },
      ],
      ['student_note', { language: 'es', studentName: 'Bruno T.', facts: { correct: 4, total: 4, shown: [], repeated: [], overcome: [] } }, { route: 'on_device' }],
    ]);
    expect(h.runTextTask).not.toHaveBeenCalled();
    const [first, second] = savedNotes();
    expect(first).toMatchObject({ ticketId: TICKET_ID, classId: CLASS_ID, seat: 1, kind: 'personal', source: 'ON_DEVICE' });
    expect(new TextDecoder().decode(first.sealed)).not.toContain('Ava');
    expect(await openNote(first)).toBe('Note for Ava M..');
    expect(await openNote(second)).toBe('Note for Bruno T..');

    const shown = await within(notes).findByText('Note for Ava M..');
    expect(shown.closest('[translate="no"]')).not.toBeNull();
    expect(within(notes).getAllByRole('button', { name: /On a device/ })).toHaveLength(2);
  });

  it('a bad note from the device (bad_json, like one with a copied placeholder) is not saved and counts as a failure', async () => {
    h.runTask.mockImplementation(async (_client: unknown, _taskId: string, input: { studentName: string }) =>
      input.studentName === 'Ava M.'
        ? { ok: false, failure: 'bad_json', detail: 'the shape does not match the schema of student_note: (response omitted: individual task)', ms: 3 }
        : { ok: true, json: { text: 'Bruno avanzó.' }, source: 'ON_DEVICE', model: 'gemini-nano', ms: 3 },
    );
    start({ capability: 'ready' });
    const notes = await screen.findByRole('region', { name: 'Notes for each student' });
    fireEvent.click(await within(notes).findByRole('button', { name: 'Write the notes on this device' }));
    expect((await within(notes).findByRole('alert')).textContent).toContain('1 note could not be written');
    expect(savedNotes().map((n) => n.seat)).toEqual([2]);
  });

  describe('Gemini Nano that stops responding (I2)', () => {
    const TIMED_OUT = { ok: false, failure: 'model_error', detail: 'on-device call timed out after 120 s', ms: 120_000 };
    const note = (input: { studentName: string }) => ({ ok: true, json: { text: `Note for ${input.studentName}.` }, source: 'ON_DEVICE', model: 'gemini-nano', ms: 3 });
    /** Five students with a result, from seat 1 to seat 5. */
    async function fiveStudents() {
      h.classes = [{ id: CLASS_ID, doc: { ...(await classDoc()), seatCount: 5 } }];
      const seats = [1, 2, 3, 4, 5];
      h.slips.set(TICKET_ID, seats.map((seat) => slipEntry(TICKET_ID, seat)));
      h.batches.set(TICKET_ID, seats.flatMap((seat) => cloudBatches(TICKET_ID, seat, ['5/6', '12', 'A', '6'])));
    }
    const studentNotes = () => h.runTask.mock.calls.filter(([, taskId]) => taskId === 'student_note').map(([, , input]) => (input as { studentName: string }).studentName);

    it('an expired deadline on note 2 of 5: notes 3 to 5 are not requested, the notice says so, the session counts a local failure and the section offers templates', async () => {
      await fiveStudents();
      h.runTask.mockImplementation(async (_client: unknown, _taskId: string, input: { studentName: string }) => (input.studentName === 'Bruno T.' ? TIMED_OUT : note(input)));
      start({ capability: 'ready' });
      const notes = await screen.findByRole('region', { name: 'Notes for each student' });
      fireEvent.click(await within(notes).findByRole('button', { name: 'Write the notes on this device' }));

      const alert = await within(notes).findByRole('alert');
      expect(alert.textContent).toBe(
        'Gemini Nano stopped writing notes on this device, and 4 notes were not written. Reload the page, or write templates by group in the cloud.Dismiss',
      );
      expect(studentNotes()).toEqual(['Ava M.', 'Bruno T.']);
      expect(savedNotes().map((n) => n.seat)).toEqual([1]);
      expect(h.reportLocalFailure).toHaveBeenCalledTimes(1);
      expect(within(notes).getAllByRole('alert')).toHaveLength(1);
      // The note already written stays.
      expect(await within(notes).findByText('Note for Ava M..')).toBeTruthy();
      expect(within(notes).queryByRole('button', { name: 'Write the notes on this device' })).toBeNull();
      expect(within(notes).getByRole('button', { name: 'Write templates by group (in the cloud, without names)' })).toBeTruthy();
    });

    it('two failures in a row also stop it; a single one does not', async () => {
      await fiveStudents();
      const bad = { ok: false, failure: 'bad_json', detail: 'not JSON: (response omitted: individual task)', ms: 3 };
      h.runTask.mockImplementation(async (_client: unknown, _taskId: string, input: { studentName: string }) =>
        input.studentName === 'Ava M.' || input.studentName === 'N.º 3' || input.studentName === 'N.º 4' ? bad : note(input),
      );
      start({ capability: 'ready' });
      const notes = await screen.findByRole('region', { name: 'Notes for each student' });
      fireEvent.click(await within(notes).findByRole('button', { name: 'Write the notes on this device' }));
      const alert = await within(notes).findByRole('alert');
      // Seats 1, 3 and 4 failed; seat 5 was not requested.
      expect(alert.textContent).toContain('Gemini Nano stopped writing notes on this device, and 4 notes were not written.');
      // The names are in the class language.
      expect(studentNotes()).toEqual(['Ava M.', 'Bruno T.', 'N.º 3', 'N.º 4']);
      expect(savedNotes().map((n) => n.seat)).toEqual([2]);
      expect(h.reportLocalFailure).toHaveBeenCalledTimes(1);
    });

    it('in Spanish', async () => {
      await fiveStudents();
      h.runTask.mockImplementation(async () => TIMED_OUT);
      render(
        <I18nProvider lang="es" onLangChange={() => {}}>
          <ClassKeysContext value={classKeys(withKey())}>
            <ReadingContext value={readingSession('ready')}>
              <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/act`]}>
                <Routes>
                  <Route path="/ticket/:ticketId/act" element={<Act />} />
                </Routes>
              </MemoryRouter>
            </ReadingContext>
          </ClassKeysContext>
        </I18nProvider>,
      );
      const notes = await screen.findByRole('region', { name: 'Notas por alumno' });
      fireEvent.click(await within(notes).findByRole('button', { name: 'Escribir las notas en este equipo' }));
      expect((await within(notes).findByRole('alert')).textContent).toContain(
        'Gemini Nano dejó de escribir notas en este equipo, y no se escribieron 5 notas. Recargá la página o escribí plantillas por grupo en la nube.',
      );
    });
  });

  it('past the demo cap: a single notice, without "Try again", with the notes that were missing, and the button waits until it is dismissed', async () => {
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: DEMO_LIMIT_DETAIL, ms: 0, tried: ['model-a'] });
    start({ capability: 'unavailable' });
    const notes = await screen.findByRole('region', { name: 'Notes for each student' });
    const write = () => within(notes).getByRole<HTMLButtonElement>('button', { name: 'Write templates by group (in the cloud, without names)' });
    fireEvent.click(await within(notes).findByRole('button', { name: 'Write templates by group (in the cloud, without names)' }));

    const alert = await within(notes).findByRole('alert');
    await waitFor(() => expect(alert.textContent).toContain('2 notes were not written.'));
    expect(within(notes).getAllByRole('alert')).toHaveLength(1);
    expect(alert.textContent).toContain("You reached the demo's daily limit of cloud calls.");
    expect(alert.textContent).not.toContain('Try again');
    expect(h.saveNote).not.toHaveBeenCalled();
    expect(write().disabled).toBe(true);

    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(within(notes).queryByRole('alert')).toBeNull();
    expect(write().disabled).toBe(false);
  });

  it('without local reading, it writes one template per group in the cloud without names and fills in each name on the device', async () => {
    h.runTextTask.mockImplementation(async (_client: unknown, _taskId: string, input: { groupKind: string }) => ({
      ok: true,
      json: { text: `{name}: ${input.groupKind}.` },
      source: 'IN_CLOUD',
      model: 'model-a',
      ms: 3,
      tried: ['model-a'],
    }));
    start({ capability: 'unavailable' });
    const notes = await screen.findByRole('region', { name: 'Notes for each student' });
    expect(within(notes).queryByRole('button', { name: 'Write the notes on this device' })).toBeNull();
    fireEvent.click(await within(notes).findByRole('button', { name: 'Write templates by group (in the cloud, without names)' }));

    await waitFor(() => expect(h.saveNote).toHaveBeenCalledTimes(2));
    expect(h.runTextTask.mock.calls.map(([, taskId, input, models, forbidden]) => [taskId, input, models, forbidden])).toEqual([
      ['note_template', { language: 'es', groupKind: 'ready', misconception: null, total: 4 }, ['model-a', 'model-b'], ['Ava M.', 'Bruno T.']],
      [
        'note_template',
        { language: 'es', groupKind: 'misconception', misconception: { name: 'Adds tops and bottoms', explanation: 'e1', hint: 'h1' }, total: 4 },
        ['model-a', 'model-b'],
        ['Ava M.', 'Bruno T.'],
      ],
    ]);
    expect(h.runTask).not.toHaveBeenCalled();
    expect(h.subscribeTickets).not.toHaveBeenCalled();
    const byseat = new Map(savedNotes().map((n) => [n.seat, n]));
    expect(byseat.get(1)).toMatchObject({ kind: 'template', source: 'IN_CLOUD' });
    expect(await openNote(byseat.get(1)!)).toBe('Ava M.: misconception.');
    expect(await openNote(byseat.get(2)!)).toBe('Bruno T.: ready.');
    await within(notes).findByText('Ava M.: misconception.');
    expect(within(notes).getAllByRole('button', { name: /In the cloud/ })).toHaveLength(2);
  });
});

describe('class message', () => {
  it('goes through prefer_on_device with a summary without names and the label shows the real source', async () => {
    h.runTextTask.mockResolvedValue({ ok: true, json: { text: 'Queridas familias: la clase avanzó.' }, source: 'ON_DEVICE', model: 'gemini-nano', ms: 2, tried: ['model-a'] });
    start();
    const message = await screen.findByRole('region', { name: 'Message for the families' });
    fireEvent.click(await enabled(message, 'Write the message'));

    await within(message).findByText('Queridas familias: la clase avanzó.');
    const [, taskId, input, models, forbidden, route] = h.runTextTask.mock.calls[0];
    expect([taskId, models, forbidden, route]).toEqual(['class_message', ['model-a', 'model-b'], ['Ava M.', 'Bruno T.'], 'prefer_on_device']);
    expect(input).toEqual({
      language: 'es',
      topic: 'Fracciones',
      submitted: 2,
      total: 3,
      groups: [
        { label: 'Listos para avanzar', size: 1, mistake: false },
        { label: 'Adds tops and bottoms', size: 1, mistake: true },
      ],
    });
    expect(within(message).getByRole('button', { name: /On a device/ })).toBeTruthy();
    expect(within(message).queryByRole('button', { name: /In the cloud/ })).toBeNull();
  });

  it.each([
    ['ready', true],
    ['unavailable', false],
  ] as const)('with local capability %s, the demo cap knows whether the local model is ready: %s (task 18, F7)', async (capability, deviceReady) => {
    h.runTextTask.mockResolvedValue({ ok: true, json: { text: 'Familias.' }, source: 'ON_DEVICE', model: 'gemini-nano', ms: 2, tried: ['model-a'] });
    start({ capability });
    const message = await screen.findByRole('region', { name: 'Message for the families' });
    const button = await enabled(message, 'Write the message');
    h.demoBudgetArgs.length = 0;
    fireEvent.click(button);
    await within(message).findByText('Familias.');
    // The notes also ask for their budget (when rendered), without the third argument: the message one is the only one
    // with it.
    expect(h.demoBudgetArgs.filter((args) => args.length === 3).map((args) => args[2])).toEqual([deviceReady]);
  });

  it('past the demo cap: the demo notice, and the button waits until it is dismissed', async () => {
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: DEMO_LIMIT_DETAIL, ms: 0, tried: ['model-a'] });
    start();
    const message = await screen.findByRole('region', { name: 'Message for the families' });
    fireEvent.click(await enabled(message, 'Write the message'));
    const alert = await within(message).findByRole('alert');
    expect(alert.textContent).toContain("You reached the demo's daily limit of cloud calls.");
    expect(within(message).getByRole<HTMLButtonElement>('button', { name: 'Write the message' }).disabled).toBe(true);
    fireEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(within(message).getByRole<HTMLButtonElement>('button', { name: 'Write the message' }).disabled).toBe(false);
  });

  it('an expired device deadline counts as a local failure of the session; another failure does not (I2)', async () => {
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: 'on-device call timed out after 120 s', ms: 120_000, tried: ['model-a', 'model-b'] });
    start({ capability: 'ready' });
    const message = await screen.findByRole('region', { name: 'Message for the families' });
    fireEvent.click(await enabled(message, 'Write the message'));
    await within(message).findByRole('alert');
    expect(h.reportLocalFailure).toHaveBeenCalledTimes(1);

    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: 'model overloaded', ms: 5, tried: ['model-a', 'model-b'] });
    fireEvent.click(within(within(message).getByRole('alert')).getByRole('button', { name: 'Dismiss' }));
    fireEvent.click(await enabled(message, 'Write the message'));
    await within(message).findByRole('alert');
    expect(h.reportLocalFailure).toHaveBeenCalledTimes(1);
  });

  it('if the cloud responded, the label says "In the cloud"', async () => {
    h.runTextTask.mockResolvedValue({ ok: true, json: { text: 'Familias.' }, source: 'IN_CLOUD', model: 'model-a', ms: 2, tried: ['model-a'] });
    start();
    const message = await screen.findByRole('region', { name: 'Message for the families' });
    fireEvent.click(await enabled(message, 'Write the message'));
    await within(message).findByText('Familias.');
    expect(within(message).getByRole('button', { name: /In the cloud/ })).toBeTruthy();
  });

  it('copy and share use the text of the message', async () => {
    const writeText = vi.fn(async () => {});
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      h.runTextTask.mockResolvedValue({ ok: true, json: { text: 'Familias.' }, source: 'IN_CLOUD', model: 'model-a', ms: 2, tried: ['model-a'] });
      start();
      const message = await screen.findByRole('region', { name: 'Message for the families' });
      fireEvent.click(await enabled(message, 'Write the message'));
      await within(message).findByText('Familias.');
      await act(async () => {
        fireEvent.click(within(message).getByRole('button', { name: 'Copy' }));
      });
      expect(writeText).toHaveBeenCalledWith('Familias.');
      expect(await within(message).findByText('Copied.')).toBeTruthy();
      await act(async () => {
        fireEvent.click(within(message).getByRole('button', { name: 'Share…' }));
      });
      expect(share).toHaveBeenCalledWith({ text: 'Familias.' });
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
      Reflect.deleteProperty(navigator, 'share');
    }
  });
});
