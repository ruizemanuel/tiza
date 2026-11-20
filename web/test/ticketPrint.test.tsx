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
 * La página de impresión con la capa de datos simulada: el ticket y los cursos los pone la prueba, y las claves van a
 * un almacén en memoria. La vista previa al imprimir y que sus estilos no se filtren a otras páginas se comprueban en
 * el navegador (paso 6 de la tarea, a cargo del controlador).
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

/** Un almacén que nunca termina de leer la clave: la lista queda en `loading`. */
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

describe('página de impresión', () => {
  it('un borrador no se imprime: lo dice y lleva a editarlo', () => {
    h.ticket = ticket({ status: 'draft', approvedAt: null });
    start(memoryKeyStore());
    expect(screen.getByText('This ticket is a draft. Approve it before printing its slips.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to edit' }).getAttribute('href')).toBe(`/ticket/${TICKET_ID}/edit`);
    expect(sheets()).toHaveLength(0);
    expect(document.querySelector('.print-root')).toBeNull();
  });

  it('con la clave, imprime con nombres: el tema, el curso, el número y el nombre guardado', async () => {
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

  it('"Solo números" saca los nombres', async () => {
    start(await storeWith(KEY));
    await waitFor(() => expect(zone('student')).toHaveLength(2));
    fireEvent.click(radio('Numbers only'));
    expect(zone('student')).toEqual([]);
    expect(zone('seat')).toHaveLength(4);
  });

  it('sin enunciados, las tiras no llevan las preguntas', async () => {
    start(await storeWith(KEY));
    expect(zone('question')).toHaveLength(16);
    fireEvent.click(radio('Without the questions'));
    expect(zone('question')).toEqual([]);
    expect(zone('box')).toHaveLength(16);
  });

  it('sin la clave: solo números, con un aviso que lleva a vincular el equipo en el curso', async () => {
    start(await storeWith(null));
    await screen.findByText(/link this device on the page of the class/);
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(radio('Numbers only').checked).toBe(true);
    expect(screen.getByRole('link', { name: 'Go to the class' }).getAttribute('href')).toBe(`/class/${CLASS_ID}`);
    expect(zone('student')).toEqual([]);
    expect(sheets()).toHaveLength(2);
  });

  it('con una clave que no abre la lista: solo números y el aviso de volver a vincular', async () => {
    start(await storeWith(generateClassKey()));
    await screen.findByText(/does not open the names of this class/);
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Go to the class' }).getAttribute('href')).toBe(`/class/${CLASS_ID}`);
    expect(zone('student')).toEqual([]);
  });

  it('mientras se abre la lista: solo números, esperando', () => {
    start(pendingStore);
    expect(screen.getByText('Opening the names of the class on this device…')).toBeTruthy();
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(zone('student')).toEqual([]);
  });

  it('un curso sin nombres: solo números, y lo dice', async () => {
    h.classes = [{ id: CLASS_ID, doc: await classDoc({ roster: await sealRoster(KEY, CLASS_ID, { names: {} }) }) }];
    start(await storeWith(KEY));
    await screen.findByText('This class has no names: slips carry only the number.');
    expect(radio('Names and numbers').disabled).toBe(true);
    expect(screen.queryByRole('link', { name: 'Go to the class' })).toBeNull();
  });

  it('los números elegidos: un rango o una lista', async () => {
    start(await storeWith(KEY));
    fireEvent.change(seatsField(), { target: { value: '3, 2' } });
    expect(zone('seat')).toEqual(['N.º 2', 'N.º 3']);
    expect(screen.getByText('2 slips on 1 A4 sheet.')).toBeTruthy();
    fireEvent.change(seatsField(), { target: { value: '4' } });
    expect(screen.getByText('1 slip on 1 A4 sheet.')).toBeTruthy();
  });

  it('un número fuera del curso o algo que no es un número: el problema a la vista y no se imprime', async () => {
    start(await storeWith(KEY));
    fireEvent.change(seatsField(), { target: { value: '1, 9, x' } });
    expect(screen.getByText('There is no number 9 in this class: its numbers go from 1 to 4.')).toBeTruthy();
    expect(screen.getByText('“x” is not a number or a range.')).toBeTruthy();
    expect(seatsField().getAttribute('aria-invalid')).toBe('true');
    expect(printButton().disabled).toBe(true);
    fireEvent.change(seatsField(), { target: { value: '1' } });
    expect(printButton().disabled).toBe(false);
  });

  it('sin números para imprimir, ninguna hoja', async () => {
    start(await storeWith(KEY));
    fireEvent.change(seatsField(), { target: { value: '9' } });
    expect(sheets()).toHaveLength(0);
    expect(screen.getByText('There are no numbers to print.')).toBeTruthy();
    expect(printButton().disabled).toBe(true);
  });

  it('"Imprimir" abre la impresión del navegador y recuerda la escala', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    start(await storeWith(KEY));
    expect(screen.getByText(/at 100% scale, without “Fit to page”/)).toBeTruthy();
    fireEvent.click(printButton());
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('el idioma de la tira es el del ticket', async () => {
    h.ticket = ticket({ language: 'en' });
    start(await storeWith(KEY));
    expect(zone('seat')[0]).toBe('No. 1');
    expect(document.querySelector('.print-root__sheets')?.getAttribute('lang')).toBe('en');
  });

  it('si el curso del ticket no existe, lo dice y no hay tiras', () => {
    h.classes = [];
    start(memoryKeyStore());
    expect(screen.getByText('The class of this ticket does not exist anymore, so its slips cannot be printed.')).toBeTruthy();
    expect(sheets()).toHaveLength(0);
  });

  it('si no se pueden leer los cursos, lo dice', () => {
    h.classesError = true;
    start(memoryKeyStore());
    expect(screen.getByText('The class of this ticket could not be loaded. Sign in again and retry.')).toBeTruthy();
  });
});

/** Los selectores de una hoja de estilos, sin comentarios ni reglas @ que no llevan selector (@page, @media). */
function selectors(css: string): string[] {
  const preludes = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/[^{}]+(?=\{)/g) ?? [];
  const list: string[] = [];
  for (const prelude of preludes.map((p) => p.trim()).filter((p) => !p.startsWith('@'))) {
    // Separa por las comas de afuera de los paréntesis: las de :not(…) y :has(…) quedan en su selector.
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

describe('estilos de impresión', () => {
  // Vitest no procesa CSS (un `?raw` llega vacío): el archivo se lee del disco. Con la ruta como texto, porque en
  // happy-dom `URL` es la del navegador simulado y node:fs no la acepta.
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/app/print/print.css'), 'utf8');

  it('cada selector se limita a la página de impresión: empieza en .print-root o pide que esté montada', () => {
    const all = selectors(css);
    expect(all.length).toBeGreaterThan(0);
    for (const selector of all) expect(selector).toMatch(/^(\.print-root(?![\w-])|body:has\(\.print-root )/);
  });

  it('la hoja A4 sin márgenes es una página con nombre: no cambia la impresión de otras páginas', () => {
    expect(css).toMatch(/@page\s+tz-print-a4\s*\{/);
    expect(css).not.toMatch(/@page\s*[{:]/);
  });
});
