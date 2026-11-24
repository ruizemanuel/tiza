// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { ClassDoc, ReadingBatchDoc, SlipDoc, SlipImagesDoc, SuggestionDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * The results page with the data layer mocked: the ticket, the class, the slips, the readings, the suggestions and the
 * images are set by the test; the writes only record, and the text task is answered by the test. The states and the
 * diagnosis come out of the real rules.
 */
const h = vi.hoisted(() => ({
  online: true,
  ticket: null as unknown,
  classes: [] as { id: string; doc: unknown }[],
  slips: [] as unknown[],
  batches: [] as unknown[],
  suggestions: [] as { id: string; doc: unknown }[],
  images: new Map<string, unknown>(),
  appendReadings: vi.fn(async (_uid: string, _batch: unknown) => {}),
  setGroupOverride: vi.fn(async (_uid: string, _ticketId: string, _seat: number, _group: unknown) => {}),
  addSuggestions: vi.fn(async (_uid: string, _suggestions: unknown[]) => [] as string[]),
  setSuggestionStatus: vi.fn(async (_uid: string, _id: string, _status: string, _misconceptionId?: string | null) => {}),
  addMisconception: vi.fn(async (_uid: string, _ticketId: string, _m: unknown) => 'm3'),
  runTextTask: vi.fn(),
  NeedsConnection: class extends Error {},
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
    addSuggestions: h.addSuggestions,
    setSuggestionStatus: h.setSuggestionStatus,
    addMisconception: h.addMisconception,
    NeedsConnectionError: h.NeedsConnection,
    MAX_MISCONCEPTIONS: 8,
  };
});
vi.mock('../src/ai/textTask', () => ({ runTextTask: (...args: unknown[]) => h.runTextTask(...args) }));
vi.mock('../src/ai/firebaseModelClient', () => ({ createFirebaseModelClient: () => ({ fake: true }) }));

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

/** The two cloud readings of each box: [view, reversed view]; with a single text, they agree. */
function cloudBatches(seat: number, raws: (string | [string, string])[]): ReadingBatchDoc[] {
  const pick = (raw: string | [string, string], k: 0 | 1) => (typeof raw === 'string' ? raw : raw[k]);
  const view: BoxReading[] = raws.map((raw, i) => ({ box: i + 1, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: M35, raw: pick(raw, 0), at: 10 }));
  const reversed: BoxReading[] = raws.map((raw, i) => ({ box: i + 1, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: M31, raw: pick(raw, 1), at: 20 }));
  const batch = (readings: BoxReading[]): ReadingBatchDoc => ({ ticketId: TICKET_ID, seat, captureId: `cap-${seat}`, deviceId: 'device-9', readings });
  return [batch(view), batch(reversed)];
}

/** The batches without the reversed-view reading of that box of that student: only one reading is left. */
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

/** Question n of the page. */
function question(n: number): HTMLElement {
  return screen.getByRole('region', { name: `Question ${n}` });
}

/** A key press on the page, outside any field. */
async function press(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.body, { key });
  });
}

beforeEach(async () => {
  h.ticket = ticket();
  h.classes = [{ id: CLASS_ID, doc: await classDoc() }];
  // No. 1: the map error in Q1. No. 2: an unexpected answer in Q1 and Q2 in dispute (3 or 8). No. 3: all good.
  // No. 4: in Q1, an answer that the cloud suggested as the misconception m1. No. 5 did not hand in.
  h.slips = [1, 2, 3, 4].map((seat) => slipEntry(seat));
  h.batches = [
    ...cloudBatches(1, ['2/5', '12', 'A', '6']),
    ...cloudBatches(2, ['7/12', ['3', '8'], 'A', '6']),
    ...cloudBatches(3, ['5/6', '12', 'A', '6']),
    ...cloudBatches(4, ['3/5', '12', 'A', '6']),
  ];
  h.suggestions = [suggestion('3/5', 'm1')];
  h.images = new Map([1, 2, 3, 4].map((seat) => [`${TICKET_ID}-${seat}`, imagesOf(seat)]));
  h.online = true;
  h.appendReadings.mockClear();
  h.setGroupOverride.mockClear();
  h.addSuggestions.mockClear();
  h.setSuggestionStatus.mockClear();
  h.addMisconception.mockReset();
  h.addMisconception.mockResolvedValue('m3');
  h.runTextTask.mockReset();
});
afterEach(cleanup);

describe('results', () => {
  it('the header and, per question, the prompt and the rows; a misconception counts its own plus the suggested ones', () => {
    start();
    expect(screen.getByText('Fracciones · Grade 5 · 5B · submitted 4 of 5')).toBeTruthy();
    const q1 = question(1);
    expect(within(q1).getByText('1/2 + 1/3')).toBeTruthy();
    expect(within(q1).getByRole('button', { name: 'Correct: 1. Show the answers' })).toBeTruthy();
    expect(within(q1).getByRole('button', { name: 'Adds tops and bottoms: 2. Show the answers' })).toBeTruthy();
    expect(within(q1).getByText('Suggested: 1')).toBeTruthy();
    expect(within(q1).getByRole('button', { name: 'Unclassified: 1. Show the answers' })).toBeTruthy();
    // With nobody, the row does not appear; Correct, always.
    expect(within(q1).queryByText('Subtracts the wrong way')).toBeNull();
    expect(within(q1).queryByText('Blank')).toBeNull();
    expect(within(question(2)).getByRole('button', { name: 'Still to review: 1. Show the answers' })).toBeTruthy();
  });

  it('tapping a number opens its crops with the value read, the name and the source; tapping a crop opens the review, which saves a teacher reading', async () => {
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

  it('the suggested ones carry "Suggested" on their crop', async () => {
    start();
    fireEvent.click(within(question(1)).getByRole('button', { name: 'Adds tops and bottoms: 2. Show the answers' }));
    const grid = screen.getByRole('region', { name: 'Question 1 · Adds tops and bottoms' });
    const items = within(grid).getAllByRole('listitem');
    expect(items.map((item) => within(item).queryByText('Suggested') !== null)).toEqual([false, true]);
    expect(within(items[1]).getByText('3/5')).toBeTruthy();
  });

  it('only one review open at a time, and only one evidence grid on the page', () => {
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

  it('"For tomorrow": the groups with their names, and moving a student or returning them to their automatic group', async () => {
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

  it('a moved student appears in their new group, marked', () => {
    h.ticket = { ...ticket(), groupOverrides: { '3': 'close_look' } };
    start();
    const groups = screen.getByRole('region', { name: 'For tomorrow' });
    expect(within(groups).queryByRole('heading', { name: /^Ready to move on/ })).toBeNull();
    const closeLook = within(groups).getByRole('heading', { name: 'Take a closer look (1)' }).closest('li') as HTMLElement;
    expect(within(closeLook).getByText('No. 3')).toBeTruthy();
    expect(within(closeLook).getByText('Moved')).toBeTruthy();
  });

  it('a box that waits for a reading does not go to "Still to review": it has its row; an exhausted one does go to review', () => {
    // No. 2 and No. 4 have a single reading in Q2; the stored log of No. 4 says that the second one no longer arrives.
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
    // The group of the two says what is true of both.
    const groups = screen.getByRole('region', { name: 'For tomorrow' });
    expect(within(groups).getByRole('heading', { name: 'Still being read or reviewed (2)' })).toBeTruthy();
  });

  it('moving to another row of the same question closes the open crop', () => {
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

  it('without the class key on this device, only numbers', async () => {
    start(false);
    fireEvent.click(within(question(2)).getByRole('button', { name: 'Still to review: 1. Show the answers' }));
    expect(await screen.findAllByText('No. 2')).not.toHaveLength(0);
    expect(screen.queryByText(/Bruno/)).toBeNull();
    expect(screen.queryByText(/Ava/)).toBeNull();
  });

  it('the transparency panel, collapsed, counts the boxes by how they were resolved and the calls by route', () => {
    start();
    const summary = screen.getByText('How this ticket was read');
    const panel = summary.closest('details') as HTMLDetailsElement;
    expect(panel.open).toBe(false);
    const count = (label: string) => within(panel).getByText(label).closest('div')?.querySelector('dd')?.textContent;
    // It counts the reading calls, not those of the text tasks.
    expect(within(panel).getByText('Reading calls by route')).toBeTruthy();
    expect(within(panel).queryByText('Model calls by route')).toBeNull();
    expect(count('Accepted: two readings agreed')).toBe('15');
    expect(count('To review')).toBe('1');
    expect(count('Reviewed by the teacher')).toBe('0');
    expect(count('In the cloud')).toBe('8');
    expect(count('On a device')).toBe('0');
    expect(count('Failed calls')).toBe('0');
    expect(within(panel).queryByText('Recorded reading')).toBeNull();
  });
});

describe('unexpected answers', () => {
  const unforeseen = () => screen.getByRole('region', { name: 'Unforeseen answers' });
  const button = (name: string, scope: HTMLElement = document.body) => within(scope).getByRole('button', { name }) as HTMLButtonElement;
  /** The card of the suggestion for that question and that answer. */
  const card = (n: number, answer: string) =>
    within(unforeseen())
      .getAllByRole('listitem')
      .find((item) => within(item).queryByRole('heading', { name: `Question ${n} · ${answer}` })) as HTMLElement;
  const newError = (answer: string, name: string): { id: string; doc: SuggestionDoc } => ({
    id: `s-${answer}`,
    doc: {
      ticketId: TICKET_ID,
      question: 1,
      answer,
      misconceptionId: null,
      newMisconception: { name, explanation: 'Multiplies the numerators and the denominators.', hint: 'Draw both parts.' },
      status: 'suggested',
      source: 'IN_CLOUD',
      model: M31,
    },
  });
  const eight = () => [
    ...ticket().misconceptions,
    ...[3, 4, 5, 6, 7, 8].map((k) => ({ id: `m${k}`, name: `Error ${k}`, explanation: `e${k}`, hint: `h${k}` })),
  ];

  it('"Classify" sends the answers without numbers or names, with the names as forbidden text, and saves only what is valid', async () => {
    h.runTextTask.mockResolvedValue({
      ok: true,
      json: {
        items: [
          { question: 1, answer: '7/12', misconceptionId: 'm2', newMisconception: null },
          { question: 2, answer: '8', misconceptionId: 'm1', newMisconception: null },
        ],
      },
      source: 'IN_CLOUD',
      model: 'model-b',
      ms: 5,
      tried: ['model-a', 'model-b'],
    });
    start();
    await waitFor(() => expect(button('Classify 1 unforeseen answer').disabled).toBe(false));
    // The answers are numbers: what does not go is the seat number.
    expect(screen.getByText(/these answers go to a cloud model, without seat numbers or names\./)).toBeTruthy();
    await act(async () => fireEvent.click(button('Classify 1 unforeseen answer')));

    expect(h.runTextTask).toHaveBeenCalledTimes(1);
    const [client, taskId, input, models, forbidden] = h.runTextTask.mock.calls[0];
    expect(client).toEqual({ fake: true });
    expect(taskId).toBe('classify_errors');
    expect(input).toEqual({
      language: 'es',
      questions: [{ n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', answers: ['7/12'] }],
      misconceptions: [
        { id: 'm1', name: 'Adds tops and bottoms', explanation: 'e1' },
        { id: 'm2', name: 'Subtracts the wrong way', explanation: 'e2' },
      ],
    });
    expect(models).toEqual(['model-a', 'model-b']);
    expect(forbidden).toEqual(['Ava M.', 'Bruno T.']);
    // The answer of Q2 was not in the input: it is not saved.
    expect(h.addSuggestions).toHaveBeenCalledWith('u1', [
      { ticketId: TICKET_ID, question: 1, answer: '7/12', misconceptionId: 'm2', newMisconception: null, status: 'suggested', source: 'IN_CLOUD', model: 'model-b' },
    ]);
  });

  it('while the names are opening, "Classify" waits; offline, too', async () => {
    start();
    expect(button('Classify 1 unforeseen answer').disabled).toBe(true);
    expect(within(unforeseen()).getByText('Opening the names of the class on this device…')).toBeTruthy();
    await waitFor(() => expect(button('Classify 1 unforeseen answer').disabled).toBe(false));
    cleanup();
    h.online = false;
    start();
    await screen.findAllByText('No. 1 · Ava M.');
    expect(button('Classify 1 unforeseen answer').disabled).toBe(true);
    expect(within(unforeseen()).getByText('Classifying needs a connection.')).toBeTruthy();
  });

  it('without the class key there are no names to look for: the forbidden-text list goes empty', async () => {
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: 'x', ms: 1, tried: ['model-a'] });
    start(false);
    await waitFor(() => expect(button('Classify 1 unforeseen answer').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Classify 1 unforeseen answer')));
    expect(h.runTextTask.mock.calls[0][4]).toEqual([]);
    expect(within(unforeseen()).getByRole('alert').textContent).toContain('The cloud model did not answer, or answered with an error.');
  });

  it('a name in a question or in a misconception does not go out, and it says so; if nothing that comes back is valid, too', async () => {
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.questions[0].prompt', ms: 0, tried: ['model-a'] });
    start();
    await waitFor(() => expect(button('Classify 1 unforeseen answer').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Classify 1 unforeseen answer')));
    expect(within(unforeseen()).getByRole('alert').textContent).toContain(
      'A question or an error of this ticket contains the name of a student of this class, so nothing was sent.',
    );
    h.runTextTask.mockResolvedValue({ ok: true, json: { items: [{ question: 1, answer: '7/12', misconceptionId: 'm9', newMisconception: null }] }, source: 'IN_CLOUD', model: 'model-a', ms: 5, tried: ['model-a'] });
    await act(async () => fireEvent.click(button('Classify 1 unforeseen answer')));
    expect(within(unforeseen()).getByRole('alert').textContent).toContain('The cloud model gave no suggestion that Tiza can use. Try again.');
    expect(h.addSuggestions).not.toHaveBeenCalled();
  });

  it('a suggestion with a misconception of the ticket: its real source, and confirming, changing or rejecting it', async () => {
    start();
    const item = card(1, '3/5');
    expect(within(item).getByText('Suggested error: Adds tops and bottoms')).toBeTruthy();
    fireEvent.click(within(item).getByRole('button', { name: /In the cloud/ }));
    expect(within(item).getByText('Classifying answers always uses a cloud model')).toBeTruthy();
    expect(within(item).getByText(M35)).toBeTruthy();

    await act(async () => fireEvent.click(button('Confirm', item)));
    expect(h.setSuggestionStatus).toHaveBeenLastCalledWith('u1', 's-3/5', 'confirmed');
    fireEvent.change(within(item).getByLabelText('Change to'), { target: { value: 'm2' } });
    await act(async () => fireEvent.click(button('Change', item)));
    expect(h.setSuggestionStatus).toHaveBeenLastCalledWith('u1', 's-3/5', 'confirmed', 'm2');
    await act(async () => fireEvent.click(button('Reject', item)));
    expect(h.setSuggestionStatus).toHaveBeenLastCalledWith('u1', 's-3/5', 'rejected');
    expect(h.addMisconception).not.toHaveBeenCalled();
  });

  it('confirming a new misconception adds it to the ticket and the suggestion is confirmed with its id', async () => {
    h.suggestions = [suggestion('3/5', 'm1'), newError('7/12', 'Multiplies across')];
    start();
    // With a suggestion, 7/12 is no longer sent again.
    expect(screen.queryByRole('button', { name: /^Classify/ })).toBeNull();
    const item = card(1, '7/12');
    expect(within(item).getByText('New error: Multiplies across')).toBeTruthy();
    expect(within(item).getByText('Multiplies the numerators and the denominators.')).toBeTruthy();
    await act(async () => fireEvent.click(button('Confirm', item)));
    expect(h.addMisconception).toHaveBeenCalledWith('u1', TICKET_ID, {
      name: 'Multiplies across',
      explanation: 'Multiplies the numerators and the denominators.',
      hint: 'Draw both parts.',
    });
    expect(h.setSuggestionStatus).toHaveBeenCalledWith('u1', 's-7/12', 'confirmed', 'm3');
  });

  it('with 8 misconceptions in the ticket, a new one is not added: it asks to choose one of those there are', async () => {
    h.ticket = { ...ticket(), misconceptions: eight() };
    h.suggestions = [newError('7/12', 'Multiplies across')];
    start();
    const item = card(1, '7/12');
    expect(within(item).queryByRole('button', { name: 'Confirm' })).toBeNull();
    expect(within(item).getByText('This ticket already has 8 errors: choose one of them.')).toBeTruthy();
    fireEvent.change(within(item).getByLabelText('Change to'), { target: { value: 'm8' } });
    await act(async () => fireEvent.click(button('Change', item)));
    expect(h.setSuggestionStatus).toHaveBeenCalledWith('u1', 's-7/12', 'confirmed', 'm8');
    expect(h.addMisconception).not.toHaveBeenCalled();
  });

  it('offline, adding the new misconception says so in one line, without breaking anything or confirming', async () => {
    h.suggestions = [newError('7/12', 'Multiplies across')];
    h.addMisconception.mockRejectedValue(new h.NeedsConnection('addMisconception'));
    start();
    const item = card(1, '7/12');
    await act(async () => fireEvent.click(button('Confirm', item)));
    expect(within(item).getByRole('alert').textContent).toContain('Adding an error to the ticket needs a connection. Try again when you are online.');
    expect(h.setSuggestionStatus).not.toHaveBeenCalled();
    expect(card(1, '7/12')).toBeTruthy();
  });

  it('"Suggested" on the rows and in the evidence carries the source of the classification, with its model', () => {
    start();
    const row = within(question(1)).getByText('Suggested: 1').closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: /In the cloud/ }));
    expect(within(row).getByText('Classifying answers always uses a cloud model')).toBeTruthy();
    expect(within(row).getByText(M35)).toBeTruthy();

    fireEvent.click(within(question(1)).getByRole('button', { name: 'Adds tops and bottoms: 2. Show the answers' }));
    const grid = screen.getByRole('region', { name: 'Question 1 · Adds tops and bottoms' });
    const items = within(grid).getAllByRole('listitem');
    // No. 1 has the map error: only the source of its readings. No. 4: that of its readings and that of the suggestion.
    expect(within(items[0]).getAllByRole('button', { name: /In the cloud/ })).toHaveLength(1);
    const badges = within(items[1]).getAllByRole('button', { name: /In the cloud/ });
    expect(badges).toHaveLength(2);
    fireEvent.click(badges[1]);
    expect(within(items[1]).getByText('Classifying answers always uses a cloud model')).toBeTruthy();
  });
});
