// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateTicketOutput } from '@tiza/shared';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { KeyStore } from '../src/crypto/keyStore';
import type { ModelClient } from '../src/ai/modelClient';
import type { ClassDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * "New ticket" and the editor with the data layer, the session and the text task mocked. The real cloud and Firestore
 * are checked in the browser (step 6 of the task, in the controller's charge).
 */
const h = vi.hoisted(() => ({
  online: true,
  classes: [] as { id: string; doc: unknown }[],
  ticket: null as unknown,
  ticketCb: null as null | ((ticket: unknown) => void),
  saveTicket: vi.fn(),
  runTextTask: vi.fn(),
  user: { uid: 'u1', isAnonymous: false, displayName: null },
  usage: [] as [string, string][],
}));

vi.mock('../src/app/session', () => ({
  useSession: () => ({ user: h.user, config: { textModels: ['model-a', 'model-b'], demoDailyCallLimit: 80 }, online: h.online }),
}));
vi.mock('../src/data/repo', () => ({
  subscribeClasses: (_uid: string, cb: (classes: unknown[]) => void) => {
    cb(h.classes);
    return () => {};
  },
  subscribeTicket: (_uid: string, _id: string, cb: (ticket: unknown) => void) => {
    h.ticketCb = cb;
    cb(h.ticket);
    return () => {
      h.ticketCb = null;
    };
  },
  saveTicket: (...args: unknown[]) => h.saveTicket(...args),
  // The demo usage: this account already made 80 calls today.
  incrementUsage: async (uid: string, day: string) => {
    h.usage.push([uid, day]);
    return 81;
  },
  localDay: () => '2026-11-21',
}));
vi.mock('../src/ai/textTask', () => ({ runTextTask: (...args: unknown[]) => h.runTextTask(...args) }));
vi.mock('../src/ai/firebaseModelClient', () => ({ createFirebaseModelClient: () => ({ fake: true }) }));

const { TicketNew } = await import('../src/app/pages/TicketNew');
const { TicketEdit } = await import('../src/app/pages/TicketEdit');

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function start(path: string, store: KeyStore = memoryKeyStore()) {
  return render(
    <I18nProvider lang="en" onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/ticket/new" element={<TicketNew />} />
            <Route path="/ticket/:ticketId/edit" element={<TicketEdit />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;

const KEY = generateClassKey();
const NAMES = { '1': 'Ava M.', '3': 'Bruno T.' };

async function classDoc(id: string, over: Partial<ClassDoc> = {}): Promise<ClassDoc> {
  return { name: `Class ${id}`, grade: '5', language: 'es', seatCount: 3, roster: await sealRoster(KEY, id, { names: NAMES }), createdAt: 1, demo: false, ...over };
}

async function storeWithKey(classId: string): Promise<KeyStore> {
  const store = memoryKeyStore();
  await store.save(classId, KEY);
  return store;
}

const OUTPUT: GenerateTicketOutput = {
  questions: [
    { prompt: '1/2 + 1/4 = ?', type: 'fraction', answer: '3/4', acceptEquivalentFractions: true },
    { prompt: '3 × 4 = ?', type: 'integer', answer: '12', acceptEquivalentFractions: false },
    { prompt: '0,5 = ?%', type: 'percent', answer: '50%', acceptEquivalentFractions: false },
    { prompt: 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', answer: 'A', acceptEquivalentFractions: false },
    { prompt: '¿Número de abajo?', type: 'word', answer: 'denominador', acceptEquivalentFractions: false },
  ],
  misconceptions: [
    { id: 'm1', name: 'Suma todo', explanation: 'Suma numeradores y denominadores.', hint: 'Usá tiras.' },
    { id: 'm2', name: 'Suma en vez de multiplicar', explanation: 'Confunde las operaciones.', hint: 'Dibujá filas.' },
  ],
  errorMap: [
    { question: 1, answer: '2/6', misconceptionId: 'm1' },
    { question: 2, answer: '7', misconceptionId: 'm2' },
  ],
};

beforeEach(() => {
  h.online = true;
  h.user = { uid: 'u1', isAnonymous: false, displayName: null };
  h.usage = [];
  h.classes = [];
  h.ticket = null;
  h.ticketCb = null;
  // Like the repository: the write stays in the local cache and the listener sees it right away.
  h.saveTicket.mockReset().mockImplementation(async (_uid: string, _id: string, doc: unknown) => {
    h.ticket = doc;
    h.ticketCb?.(doc);
  });
  h.runTextTask.mockReset();
});
afterEach(cleanup);

describe('new ticket', () => {
  it('without classes it explains it and leads to creating one', () => {
    start('/ticket/new');
    expect(screen.getByText('A ticket belongs to a class, and there are no classes yet.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create a class' }).getAttribute('href')).toBe('/class/new');
  });

  it('preselects the class from the link, with its grade and its language, and 5 questions', async () => {
    h.classes = [
      { id: 'C1', doc: await classDoc('C1', { grade: '4', language: 'en' }) },
      { id: 'C2', doc: await classDoc('C2', { grade: '6', language: 'es' }) },
    ];
    start('/ticket/new?classId=C2');
    expect((screen.getByLabelText('Class') as HTMLSelectElement).value).toBe('C2');
    expect((screen.getByLabelText('Topic') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Grade') as HTMLInputElement).value).toBe('6');
    expect((screen.getByLabelText('Español') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('5 questions') as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'C1' } });
    expect((screen.getByLabelText('Grade') as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText('English') as HTMLInputElement).checked).toBe(true);
  });

  it('"Generate" passes the names of the open list as forbiddenTexts, saves the draft with its model and opens the editor', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    h.runTextTask.mockResolvedValue({ ok: true, json: OUTPUT, source: 'IN_CLOUD', model: 'model-b', ms: 900, tried: ['model-a', 'model-b'] });
    start('/ticket/new?classId=C1', await storeWithKey('C1'));
    type('Topic', '  fracciones  ');
    fireEvent.click(screen.getByLabelText('4 questions'));
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));

    expect(h.runTextTask).toHaveBeenCalledTimes(1);
    const [client, taskId, input, models, forbidden] = h.runTextTask.mock.calls[0];
    expect(client).toEqual({ fake: true });
    expect(taskId).toBe('generate_ticket');
    expect(input).toEqual({ topic: 'fracciones', grade: '5', language: 'es', questionCount: 4 });
    expect(models).toEqual(['model-a', 'model-b']);
    expect([...forbidden].sort()).toEqual(['Ava M.', 'Bruno T.']);

    const [uid, ticketId, doc] = h.saveTicket.mock.calls[0] as [string, string, TicketDoc];
    expect(uid).toBe('u1');
    expect(ticketId).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(doc).toMatchObject({
      classId: 'C1',
      status: 'draft',
      layoutId: 'T1',
      approvedAt: null,
      generatedBy: { source: 'IN_CLOUD', model: 'model-b' },
      groupOverrides: {},
      demo: false,
      topic: 'fracciones',
      language: 'es',
    });
    expect(doc.questions[0]).toEqual({ n: 1, prompt: '1/2 + 1/4 = ?', type: 'fraction', key: '3/4', acceptEquivalentFractions: true });
    expect(screen.getByTestId('where').textContent).toBe(`/ticket/${ticketId}/edit`);
  });

  it('without the class key on this device there are no names to pass', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: 'x', ms: 1, tried: ['model-a'] });
    start('/ticket/new');
    type('Topic', 'fracciones');
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));
    expect(h.runTextTask.mock.calls[0][4]).toEqual([]);
  });

  it('"Generate" stays disabled while the list opens', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    const stuck: KeyStore = { ...memoryKeyStore(), load: () => new Promise(() => {}) };
    start('/ticket/new', stuck);
    type('Topic', 'fracciones');
    expect(button('Generate').disabled).toBe(true);
    expect(screen.getByText('Opening the names of the class on this device…')).toBeTruthy();
  });

  it('offline "Generate" is disabled with a note, and "Start blank" saves a draft without generatedBy', async () => {
    h.online = false;
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    start('/ticket/new');
    type('Topic', 'fracciones');
    expect(button('Generate').disabled).toBe(true);
    expect(screen.getByText(/Generating needs a connection\./)).toBeTruthy();
    await act(async () => fireEvent.click(button('Start blank')));
    expect(h.runTextTask).not.toHaveBeenCalled();
    const doc = h.saveTicket.mock.calls[0][2] as TicketDoc;
    expect(doc).toMatchObject({ status: 'draft', generatedBy: null, topic: 'fracciones', grade: '5' });
    expect(doc.questions).toHaveLength(5);
    expect(screen.getByTestId('where').textContent).toMatch(/^\/ticket\/[0-9A-Z]{8}\/edit$/);
  });

  it('a failure shows its text, with "Try again" and "Start blank"', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.topic', ms: 0, tried: ['model-a'] });
    start('/ticket/new', await storeWithKey('C1'));
    type('Topic', 'Ava M. y las fracciones');
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));
    expect(screen.getByRole('alert').textContent).toContain('contains the name of a student of this class, so nothing was sent');
    expect(button('Try again')).toBeTruthy();
    expect(button('Start blank')).toBeTruthy();
    expect(h.saveTicket).not.toHaveBeenCalled();
  });

  it('in the demo, past the daily cap, the call does not go out and the page says so', async () => {
    h.user = { uid: 'anon', isAnonymous: true, displayName: null };
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    // Like runTextTask: a cloud call to the client it receives; if it throws, model_error with the message.
    h.runTextTask.mockImplementation(async (client: ModelClient) => {
      try {
        await client.generate({ route: 'cloud', cloudModel: 'model-a', system: 's', userText: 'u', schema: {}, inputLanguages: ['en'] });
      } catch (error) {
        return { ok: false, failure: 'model_error', detail: (error as Error).message, ms: 0, tried: ['model-a'] };
      }
      throw new Error('the call was not supposed to go out');
    });
    start('/ticket/new', await storeWithKey('C1'));
    type('Topic', 'fracciones');
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));
    expect(screen.getByRole('alert').textContent).toBe("You reached the demo's daily limit of cloud calls.");
    expect(h.usage).toEqual([['anon', '2026-11-21']]);
    expect(h.saveTicket).not.toHaveBeenCalled();
    // Without "Try again": it would not go out until tomorrow, and each attempt would count one more call. "Start
    // blank" stays.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(button('Generate').disabled).toBe(true);
    expect(button('Start blank').disabled).toBe(false);
  });

  it('in the demo, if the call could not be counted, it says that a connection is needed and lets generate again, without "Try again"', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'model_error', detail: 'tiza demo: could not count the call: offline', ms: 0, tried: ['model-a'] });
    start('/ticket/new', await storeWithKey('C1'));
    type('Topic', 'fracciones');
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));
    expect(screen.getByRole('alert').textContent).toBe('The demo counts each cloud call, and counting needs a connection. Try again when you are online.');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(button('Generate').disabled).toBe(false);
  });

  it('a privacy_violation in a field that the teacher did not write does not blame the topic or the grade', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    h.runTextTask.mockResolvedValue({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.language', ms: 0, tried: ['model-a'] });
    start('/ticket/new', await storeWithKey('C1'));
    type('Topic', 'fracciones');
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('nothing was sent');
    expect(alert).not.toMatch(/topic|grade/i);
  });

  it('without a topic it neither generates nor saves', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc('C1') }];
    start('/ticket/new');
    await waitFor(() => expect(button('Generate').disabled).toBe(false));
    await act(async () => fireEvent.click(button('Generate')));
    await act(async () => fireEvent.click(button('Start blank')));
    expect(screen.getAllByText('Write the topic.')).toHaveLength(1);
    expect(h.runTextTask).not.toHaveBeenCalled();
    expect(h.saveTicket).not.toHaveBeenCalled();
  });
});

function ticketDoc(over: Partial<TicketDoc> = {}): TicketDoc {
  return {
    topic: 'fracciones',
    grade: '5',
    language: 'es',
    questions: OUTPUT.questions.map((q, i) => ({ n: i + 1, prompt: q.prompt, type: q.type as never, key: q.answer, acceptEquivalentFractions: q.type === 'fraction' })),
    misconceptions: OUTPUT.misconceptions,
    errorMap: OUTPUT.errorMap,
    classId: 'C1',
    status: 'draft',
    layoutId: 'T1',
    createdAt: 5,
    approvedAt: null,
    generatedBy: { source: 'IN_CLOUD', model: 'model-b' },
    groupOverrides: {},
    demo: false,
    ...over,
  };
}

describe('editor', () => {
  it('shows the source label with the model only if the draft was generated', () => {
    h.ticket = ticketDoc();
    start('/ticket/TICKET01/edit');
    expect(screen.getByText('In the cloud')).toBeTruthy();
    cleanup();
    h.ticket = ticketDoc({ generatedBy: null });
    start('/ticket/TICKET01/edit');
    expect(screen.queryByText('In the cloud')).toBeNull();
  });

  it('a problem is shown next to its field and disables "Approve"', () => {
    const doc = ticketDoc();
    doc.questions[1] = { ...doc.questions[1], key: 'doce' };
    h.ticket = doc;
    start('/ticket/TICKET01/edit');
    const key = screen.getAllByLabelText('Correct answer')[1] as HTMLInputElement;
    expect(key.getAttribute('aria-invalid')).toBe('true');
    const problems = document.getElementById(key.getAttribute('aria-describedby')!.split(' ').at(-1)!);
    expect(problems?.textContent).toBe('Write the correct answer as a value of this type.');
    expect(button('Approve').disabled).toBe(true);
    expect(screen.getByText('Fix the marked fields to approve the ticket.')).toBeTruthy();
  });

  it('saves by itself, one second after the last change', async () => {
    h.ticket = ticketDoc();
    start('/ticket/TICKET01/edit');
    fireEvent.change(screen.getAllByLabelText('Question')[0], { target: { value: '1/2 + 1/4 = ¿?' } });
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(h.saveTicket).not.toHaveBeenCalled();
    await waitFor(() => expect(h.saveTicket).toHaveBeenCalledTimes(1), { timeout: 3000 });
    const [, id, doc] = h.saveTicket.mock.calls[0] as [string, string, TicketDoc];
    expect(id).toBe('TICKET01');
    expect(doc).toMatchObject({ status: 'draft', classId: 'C1', createdAt: 5 });
    expect(doc.questions[0].prompt).toBe('1/2 + 1/4 = ¿?');
    await screen.findByText('Saved');
  });

  it('on leaving the page it saves what is pending right away', () => {
    h.ticket = ticketDoc();
    const { unmount } = start('/ticket/TICKET01/edit');
    fireEvent.change(screen.getAllByLabelText('Short name')[0], { target: { value: 'Suma partes' } });
    expect(h.saveTicket).not.toHaveBeenCalled();
    unmount();
    expect(h.saveTicket).toHaveBeenCalledTimes(1);
    expect((h.saveTicket.mock.calls[0][2] as TicketDoc).misconceptions[0].name).toBe('Suma partes');
  });

  it('"Approve" saves the canonical form, approved and with a date, and the ticket becomes read-only with a link to print', async () => {
    const doc = ticketDoc();
    doc.questions[2] = { ...doc.questions[2], key: ' 50 % ' };
    doc.misconceptions = [{ ...doc.misconceptions[0], name: '  Suma todo  ' }, doc.misconceptions[1]];
    h.ticket = doc;
    start('/ticket/TICKET01/edit');
    await act(async () => fireEvent.click(button('Approve')));

    expect(h.saveTicket).toHaveBeenCalledTimes(1);
    const saved = h.saveTicket.mock.calls[0][2] as TicketDoc;
    expect(saved).toMatchObject({ status: 'approved', classId: 'C1', createdAt: 5, generatedBy: { source: 'IN_CLOUD', model: 'model-b' } });
    expect(typeof saved.approvedAt).toBe('number');
    expect(saved.questions[2].key).toBe('50');
    expect(saved.misconceptions[0].name).toBe('Suma todo');

    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryAllByRole('combobox')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Go to print' }).getAttribute('href')).toBe('/ticket/TICKET01/print');
  });

  it('an approved ticket has no fields and nothing is saved as a draft', () => {
    h.ticket = ticketDoc({ status: 'approved', approvedAt: 9 });
    const { unmount } = start('/ticket/TICKET01/edit');
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText('Approved: this ticket cannot be edited, because its slips may already be printed.')).toBeTruthy();
    unmount();
    expect(h.saveTicket).not.toHaveBeenCalled();
  });

  it('moving a question takes its wrong answers along and removing a misconception removes its own', () => {
    h.ticket = ticketDoc();
    start('/ticket/TICKET01/edit');
    const moveDown = screen.getAllByRole('group', { name: 'Question 1' })[0].querySelectorAll('button')[1];
    fireEvent.click(moveDown);
    const prompts = (screen.getAllByLabelText('Question') as HTMLInputElement[]).map((input) => input.value);
    expect(prompts.slice(0, 2)).toEqual(['3 × 4 = ?', '1/2 + 1/4 = ?']);
    expect(screen.getAllByRole('group', { name: 'Wrong answers that reveal a misconception' })[1].textContent).toContain('2/6');
    fireEvent.click(screen.getByRole('group', { name: 'Misconception 1' }).querySelectorAll('button')[2]);
    expect(document.body.textContent).not.toContain('2/6');
  });
});
