// @vitest-environment happy-dom
/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { KeyStore } from '../src/crypto/keyStore';
import type { ClassDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * The print page with the data layer mocked: the ticket and the classes are set by the test, and the keys go to an
 * in-memory store. The print preview and that its styles do not leak to other pages are checked in the browser (step 6
 * of the task, by the controller).
 */
const h = vi.hoisted(() => ({
  ticket: null as unknown,
  classes: [] as { id: string; doc: unknown }[],
  classesError: false,
}));

vi.mock('../src/app/session', () => ({ useSession: () => ({ user: { uid: 'u1', isAnonymous: false, displayName: null } }) }));
vi.mock('../src/data/repo', () => ({
  subscribeTicket: (_uid: string, _id: string, cb: (ticket: unknown) => void) => {
    cb(h.ticket);
    return () => {};
  },
  subscribeClasses: (_uid: string, cb: (classes: unknown[]) => void, onError?: (error: unknown) => void) => {
    if (h.classesError) onError?.(new Error('permission-denied'));
    else cb(h.classes);
    return () => {};
  },
}));

const { TicketPrint } = await import('../src/app/pages/TicketPrint');

const TICKET_ID = 'K7M2Q9XA';
const CLASS_ID = 'c1';
const KEY = generateClassKey();
const NAMES = { '1': 'Ava M.', '3': 'Bruno T.' };

function ticket(over: Partial<TicketDoc> = {}): TicketDoc {
  return {
    topic: 'Fracciones equivalentes',
    grade: '5',
    language: 'es',
    questions: [
      { n: 1, prompt: '1/2 = ?/4', type: 'fraction', key: '2/4', acceptEquivalentFractions: false },
      { n: 2, prompt: '3 × 4 =', type: 'integer', key: '12', acceptEquivalentFractions: false },
      { n: 3, prompt: '0,5 = ?%', type: 'percent', key: '50%', acceptEquivalentFractions: false },
      { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', key: 'A', acceptEquivalentFractions: false },
    ],
    misconceptions: [{ id: 'm1', name: 'Suma todo', explanation: 'Suma numeradores y denominadores.', hint: 'Usá tiras.' }],
    errorMap: [],
    classId: CLASS_ID,
    status: 'approved',
    layoutId: 'T1',
    createdAt: 1,
    approvedAt: 2,
    generatedBy: null,
    groupOverrides: {},
    demo: false,
    ...over,
  };
}

async function classDoc(over: Partial<ClassDoc> = {}): Promise<ClassDoc> {
  return { name: '5B', grade: '5', language: 'es', seatCount: 4, roster: await sealRoster(KEY, CLASS_ID, { names: NAMES }), createdAt: 1, demo: false, ...over };
}

async function storeWith(key: Uint8Array | null): Promise<KeyStore> {
  const store = memoryKeyStore();
  if (key) await store.save(CLASS_ID, key);
  return store;
}

/** A store that never finishes reading the key: the roster stays in `loading`. */
const pendingStore: KeyStore = { save: async () => {}, load: () => new Promise(() => {}), list: async () => [] };

function start(store: KeyStore) {
  return render(
    <I18nProvider lang="en" onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/print`]}>
          <Routes>
            <Route path="/ticket/:ticketId/print" element={<TicketPrint />} />
          </Routes>
        </MemoryRouter>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

const zone = (name: string) => Array.from(document.querySelectorAll(`[data-zone="${name}"]`), (el) => el.textContent);
const sheets = () => document.querySelectorAll('.print-root__sheet');
const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
const printButton = () => screen.getByRole('button', { name: 'Print' }) as HTMLButtonElement;
const seatsField = () => screen.getByLabelText('Numbers to print') as HTMLInputElement;

beforeEach(async () => {
  h.ticket = ticket();
  h.classes = [{ id: CLASS_ID, doc: await classDoc() }];
  h.classesError = false;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('print page', () => {
  it('a draft is not printed: it says so and leads to editing it', () => {
    h.ticket = ticket({ status: 'draft', approvedAt: null });
    start(memoryKeyStore());
    expect(screen.getByText('This ticket is a draft. Approve it before printing its slips.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to edit' }).getAttribute('href')).toBe(`/ticket/${TICKET_ID}/edit`);
    expect(sheets()).toHaveLength(0);
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('with the key, it prints with names: the topic, the class, the number and the saved name', async () => {
    start(await storeWith(KEY));
    await waitFor(() => expect(zone('student')).toEqual(['Ava M.', 'Bruno T.']));
    expect(radio('Names and numbers').checked).toBe(true);
    expect(zone('seat')).toEqual(['N.º 1', 'N.º 2', 'N.º 3', 'N.º 4']);
    expect(zone('title')[0]).toBe('Fracciones equivalentes');
    expect(zone('class')[0]).toBe('5B');
    expect(zone('question')).toContain('1) 1/2 = ?/4');
    expect(screen.getByText('4 slips on 2 A4 sheets.')).toBeTruthy();
    expect(sheets()).toHaveLength(2);
    expect(document.querySelector('.print-root__sheets')?.getAttribute('translate')).toBe('no');
  });

  it('"Numbers only" removes the names', async () => {
    start(await storeWith(KEY));
    await waitFor(() => expect(zone('student')).toHaveLength(2));
    fireEvent.click(radio('Numbers only'));
    expect(zone('student')).toEqual([]);
    expect(zone('seat')).toHaveLength(4);
  });

  it('without prompts, the slips do not carry the questions', async () => {
    start(await storeWith(KEY));
    expect(zone('question')).toHaveLength(16);
    fireEvent.click(radio('Without the questions'));
    expect(zone('question')).toEqual([]);
    expect(zone('box')).toHaveLength(16);
  });

  it('without the key: numbers only, with a notice that leads to linking the device to the class', async () => {
    start(await storeWith(null));
    await screen.findByText(/link this device on the page of the class/);
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(radio('Numbers only').checked).toBe(true);
    expect(screen.getByRole('link', { name: 'Go to the class' }).getAttribute('href')).toBe(`/class/${CLASS_ID}`);
    expect(zone('student')).toEqual([]);
    expect(sheets()).toHaveLength(2);
  });

  it('with a key that does not open the roster: numbers only and the notice to link again', async () => {
    start(await storeWith(generateClassKey()));
    await screen.findByText(/does not open the names of this class/);
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Go to the class' }).getAttribute('href')).toBe(`/class/${CLASS_ID}`);
    expect(zone('student')).toEqual([]);
  });

  it('while the roster opens: numbers only, waiting', () => {
    start(pendingStore);
    expect(screen.getByText('Opening the names of the class on this device…')).toBeTruthy();
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(zone('student')).toEqual([]);
  });

  it('a class without names: numbers only, and it says so', async () => {
    h.classes = [{ id: CLASS_ID, doc: await classDoc({ roster: await sealRoster(KEY, CLASS_ID, { names: {} }) }) }];
    start(await storeWith(KEY));
    await screen.findByText('This class has no names: slips carry only the number.');
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(screen.queryByRole('link', { name: 'Go to the class' })).toBeNull();
  });

  it('the chosen numbers: a range or a list', async () => {
    start(await storeWith(KEY));
    fireEvent.change(seatsField(), { target: { value: '3, 2' } });
    expect(zone('seat')).toEqual(['N.º 2', 'N.º 3']);
    expect(screen.getByText('2 slips on 1 A4 sheet.')).toBeTruthy();
    fireEvent.change(seatsField(), { target: { value: '4' } });
    expect(screen.getByText('1 slip on 1 A4 sheet.')).toBeTruthy();
  });

  it('a number outside the class or something that is not a number: the problem in view and it is not printed', async () => {
    start(await storeWith(KEY));
    fireEvent.change(seatsField(), { target: { value: '1, 9, x' } });
    expect(screen.getByText('There is no number 9 in this class: its numbers go from 1 to 4.')).toBeTruthy();
    expect(screen.getByText('“x” is not a number or a range.')).toBeTruthy();
    expect(seatsField().getAttribute('aria-invalid')).toBe('true');
    expect(printButton().disabled).toBe(true);
    fireEvent.change(seatsField(), { target: { value: '1' } });
    expect(printButton().disabled).toBe(false);
  });

  it('with no numbers to print, no sheet', async () => {
    start(await storeWith(KEY));
    fireEvent.change(seatsField(), { target: { value: '9' } });
    expect(sheets()).toHaveLength(0);
    expect(screen.getByText('There are no numbers to print.')).toBeTruthy();
    expect(printButton().disabled).toBe(true);
  });

  it('"Print" opens the browser print dialog and remembers the scale', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    start(await storeWith(KEY));
    expect(screen.getByText(/at 100% scale, without “Fit to page”/)).toBeTruthy();
    fireEvent.click(printButton());
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('the slip language is that of the ticket', async () => {
    h.ticket = ticket({ language: 'en' });
    start(await storeWith(KEY));
    expect(zone('seat')[0]).toBe('No. 1');
    expect(document.querySelector('.print-root__sheets')?.getAttribute('lang')).toBe('en');
  });

  it('if the class of the ticket does not exist, it says so and there are no slips', () => {
    h.classes = [];
    start(memoryKeyStore());
    expect(screen.getByText('The class of this ticket does not exist anymore, so its slips cannot be printed.')).toBeTruthy();
    expect(sheets()).toHaveLength(0);
  });

  it('if the classes cannot be read, it says so', () => {
    h.classesError = true;
    start(memoryKeyStore());
    expect(screen.getByText('The class of this ticket could not be loaded. Sign in again and retry.')).toBeTruthy();
  });
});

/** The selectors of a stylesheet, without comments or @ rules that carry no selector (@page, @media). */
function selectors(css: string): string[] {
  const preludes = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
  const list: string[] = [];
  for (const prelude of preludes.map((p) => p.trim()).filter((p) => !p.startsWith('@'))) {
    // Splits by the commas outside the parentheses: those of :not(…) and :has(…) stay in their selector.
    let depth = 0;
    let current = '';
    for (const ch of prelude) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ',' && depth === 0) {
        list.push(current.trim());
        current = '';
      } else current += ch;
    }
    list.push(current.trim());
  }
  return list;
}

describe('print styles', () => {
  // Vitest does not process CSS (a `?raw` arrives empty): the file is read from disk. With the path as text, because
  // in happy-dom `URL` is that of the simulated browser and node:fs does not accept it.
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/app/print/print.css'), 'utf8');

  it('each selector is limited to the print page: it starts at .print-root or asks for it to be mounted', () => {
    const all = selectors(css);
    expect(all.length).toBeGreaterThan(0);
    for (const selector of all) expect(selector).toMatch(/^(\.print-root(?![\w-])|body:has\(\.print-root )/);
  });

  it('the borderless A4 sheet is a named page: it does not change the printing of other pages', () => {
    expect(css).toMatch(/@page\s+tz-print-a4\s*\{/);
    expect(css).not.toMatch(/@page\s*[{:]/);
  });
});
