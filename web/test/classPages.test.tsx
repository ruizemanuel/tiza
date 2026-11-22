// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { generateClassKey, openRoster, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { KeyStore } from '../src/crypto/keyStore';
import { encodeLinkPayload } from '../src/crypto/linkPayload';
import { encodeRecoveryCode } from '../src/crypto/recoveryCode';
import type { ClassDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';
import type { Lang } from '../src/i18n/strings';

/*
 * Las páginas de cursos con la capa de datos simulada: Firestore lo pone la prueba y las claves van a un almacén en
 * memoria. La conexión real, IndexedDB y la cámara se comprueban en el navegador.
 */
const h = vi.hoisted(() => ({
  calls: [] as string[],
  classes: [] as { id: string; doc: unknown }[],
  classesCb: null as null | ((classes: { id: string; doc: unknown }[]) => void),
  tickets: [] as { id: string; doc: unknown }[],
  createClass: vi.fn(),
  updateClassRoster: vi.fn(),
  detectQrs: vi.fn(),
}));

vi.mock('../src/app/session', () => ({ useSession: () => ({ user: { uid: 'u1', isAnonymous: false, displayName: null } }) }));
vi.mock('../src/data/repo', () => ({
  newClassId: () => 'NEWID1',
  createClass: (...args: unknown[]) => {
    h.calls.push('createClass');
    return h.createClass(...args);
  },
  subscribeClasses: (_uid: string, cb: (classes: { id: string; doc: unknown }[]) => void) => {
    h.classesCb = cb;
    cb(h.classes);
    return () => {};
  },
  subscribeTickets: (_uid: string, _classId: string, cb: (tickets: unknown[]) => void) => {
    cb(h.tickets);
    return () => {};
  },
  updateClassRoster: (...args: unknown[]) => h.updateClassRoster(...args),
}));
vi.mock('../src/imaging/detectQr', () => ({ detectQrs: (...args: unknown[]) => h.detectQrs(...args) }));
vi.mock('../src/imaging/pixelBuffer', () => ({ fileToPixelBuffer: async () => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }) }));

const { NewClass } = await import('../src/app/pages/NewClass');
const { ClassPage } = await import('../src/app/pages/ClassPage');
const { Home } = await import('../src/app/pages/Home');

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

/** Un almacén en memoria que anota cada guardado en `h.calls`, y que puede fallar al guardar. */
function recordingStore(failSave = false): KeyStore {
  const inner = memoryKeyStore();
  return {
    ...inner,
    async save(classId, key) {
      h.calls.push(`saveKey:${classId}`);
      if (failSave) throw new Error('IndexedDB no disponible');
      await inner.save(classId, key);
    },
  };
}

function start(path: string, store: KeyStore, lang: Lang = 'en') {
  render(
    <I18nProvider lang={lang} onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/class/new" element={<NewClass />} />
            <Route path="/class/:classId" element={<ClassPage />} />
          </Routes>
          <Where />
        </MemoryRouter>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

const KEY = generateClassKey();
const ROSTER = { names: { '1': 'Ava M.', '3': 'Bruno T.' } };

async function classDoc(over: Partial<ClassDoc> = {}): Promise<ClassDoc> {
  return { name: '5.º B', grade: '5', language: 'es', seatCount: 3, roster: await sealRoster(KEY, 'C1', ROSTER), createdAt: 1, demo: false, ...over };
}

beforeEach(() => {
  h.calls = [];
  h.classes = [];
  h.classesCb = null;
  h.tickets = [];
  h.createClass.mockReset().mockImplementation(async (_uid: string, _doc: unknown, id: string) => id);
  h.updateClassRoster.mockReset().mockResolvedValue(undefined);
  h.detectQrs.mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

describe('crear un curso', () => {
  it('guarda la clave antes de crear, sella la lista atada al id y muestra el código; "Ir al curso" pide "Lo guardé"', async () => {
    const store = recordingStore();
    start('/class/new', store);
    type('Name of the class', '5.º B');
    type('Grade', '5');
    type('Number of students', '3');
    type('Names (optional)', 'Ava M.\n\nBruno T.');
    // Los nombres no van a la traducción de la página.
    expect(screen.getByLabelText('Names (optional)').getAttribute('translate')).toBe('no');
    await act(async () => click('Create class'));
    await screen.findByRole('heading', { name: 'Recovery code of 5.º B' });

    expect(h.calls).toEqual(['saveKey:NEWID1', 'createClass']);
    const [uid, doc, id] = h.createClass.mock.calls[0] as [string, ClassDoc, string];
    expect([uid, id]).toEqual(['u1', 'NEWID1']);
    expect(doc).toMatchObject({ name: '5.º B', grade: '5', language: 'en', seatCount: 3, demo: false });
    expect(typeof doc.createdAt).toBe('number');
    const key = await store.load('NEWID1');
    expect(await openRoster(key!, 'NEWID1', doc.roster!)).toEqual(ROSTER);
    expect(document.querySelector('.tz-code')?.textContent).toBe(await encodeRecoveryCode(key!));

    const go = screen.getByRole('button', { name: 'Go to the class' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I saved it'));
    fireEvent.click(go);
    expect(screen.getByTestId('where').textContent).toBe('/class/NEWID1');
  });

  it('sin nombres: igual se guarda una lista sellada (vacía) que abre con la clave guardada; el idioma sale de la interfaz', async () => {
    const store = recordingStore();
    start('/class/new', store, 'es');
    expect((screen.getByLabelText('Español') as HTMLInputElement).checked).toBe(true);
    type('Nombre del curso', '5.º B');
    type('Grado', '5');
    type('Cantidad de alumnos', '28');
    await act(async () => click('Crear el curso'));
    await screen.findByRole('heading', { name: 'Código de recuperación de 5.º B' });
    const doc = h.createClass.mock.calls[0][1] as ClassDoc;
    expect(doc).toMatchObject({ language: 'es', seatCount: 28 });
    expect(doc.roster).toBeInstanceOf(Uint8Array);
    const key = await store.load('NEWID1');
    expect(await openRoster(key!, 'NEWID1', doc.roster!)).toEqual({ names: {} });
  });

  it('el idioma del curso sigue al de la interfaz (los ajustes llegan después de cargar) hasta que el docente elige uno', () => {
    const keys = classKeys(recordingStore());
    function Page({ lang }: { lang: Lang }) {
      return (
        <I18nProvider lang={lang} onLangChange={() => {}}>
          <ClassKeysContext value={keys}>
            <MemoryRouter initialEntries={['/class/new']}>
              <NewClass />
            </MemoryRouter>
          </ClassKeysContext>
        </I18nProvider>
      );
    }
    const radio = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
    const { rerender } = render(<Page lang="en" />);
    expect(radio('English').checked).toBe(true);
    rerender(<Page lang="es" />);
    expect(radio('Español').checked).toBe(true);

    fireEvent.click(radio('English'));
    rerender(<Page lang="en" />);
    rerender(<Page lang="es" />);
    expect(radio('English').checked).toBe(true);
    expect(radio('Español').checked).toBe(false);
  });

  it('si la clave no se puede guardar en este equipo: un error y no se crea nada', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    start('/class/new', recordingStore(true));
    type('Name of the class', '5B');
    type('Grade', '5');
    type('Number of students', '3');
    await act(async () => click('Create class'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('so the class was not created');
    expect(h.createClass).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('faltan campos o sobran líneas: no crea nada y lo dice', async () => {
    start('/class/new', recordingStore());
    await act(async () => click('Create class'));
    expect(screen.getByText('Write the name of the class.')).toBeTruthy();
    expect(screen.getByText('Write the grade.')).toBeTruthy();
    expect(screen.getByText('Write a whole number from 1 to 99.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Name of the class'));

    type('Name of the class', '5B');
    type('Grade', '5');
    type('Number of students', '100');
    await act(async () => click('Create class'));
    expect(screen.getByText('Write a whole number from 1 to 99.')).toBeTruthy();

    type('Number of students', '2');
    type('Names (optional)', 'Ava\nBruno\nCami');
    expect(screen.getByText('Line 3 goes beyond the 2 students of the class.')).toBeTruthy();
    await act(async () => click('Create class'));
    expect(h.calls).toEqual([]);
  });

  it('"Imprimir" imprime la hoja: curso, grado y código, sin nombres de alumnos', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    start('/class/new', recordingStore());
    type('Name of the class', '5B');
    type('Grade', '5');
    type('Number of students', '3');
    type('Names (optional)', 'Ava M.');
    await act(async () => click('Create class'));
    await screen.findByRole('heading', { name: 'Recovery code of 5B' });
    click('Print');
    expect(print).toHaveBeenCalledTimes(1);
    const sheet = document.body.querySelector(':scope > .tz-recovery-sheet');
    expect(sheet?.textContent).toContain('Class: 5B');
    expect(sheet?.textContent).toContain('Grade: 5');
    expect(sheet?.textContent).toContain(document.querySelector('.tz-code')?.textContent ?? 'sin código');
    expect(sheet?.textContent).not.toContain('Ava');
    // El código es un secreto: la traducción de la página no lo manda, tampoco desde la hoja impresa.
    expect(sheet?.querySelector('.tz-recovery-sheet__code')?.getAttribute('translate')).toBe('no');
    vi.unstubAllGlobals();
  });
});

describe('la página del curso', () => {
  it('sin clave: los números y el aviso; el código de recuperación tipeado en varias líneas trae los nombres', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    start('/class/C1', store);
    expect(await screen.findByText('The names are encrypted: link this device to see them.')).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['No. 1', 'No. 2', 'No. 3']);

    click('Type the recovery code');
    const code = (await encodeRecoveryCode(KEY)).replaceAll('-', '\r\n');
    type('Recovery code', code);
    await act(async () => click('Use this code'));
    expect(await screen.findByText('No. 1 · Ava M.')).toBeTruthy();
    expect(screen.getByText('No. 3 · Bruno T.')).toBeTruthy();
    expect(screen.queryByText('The names are encrypted: link this device to see them.')).toBeNull();
    expect(Array.from((await store.load('C1'))!)).toEqual(Array.from(KEY));
  });

  it('un código válido de otra clave, o mal tipeado: no guarda nada y lo dice', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    start('/class/C1', store);
    await screen.findByText('Type the recovery code');
    click('Type the recovery code');
    type('Recovery code', await encodeRecoveryCode(generateClassKey()));
    await act(async () => click('Use this code'));
    expect(await screen.findByText('That code does not open the names of this class. Nothing was saved.')).toBeTruthy();
    type('Recovery code', 'ABC');
    await act(async () => click('Use this code'));
    expect(await screen.findByText(/That is not a recovery code/)).toBeTruthy();
    expect(h.calls).toEqual([]);
  });

  it('escanear: un código de vínculo de otro curso se rechaza; el de este curso guarda la clave', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    start('/class/C1', store);
    await screen.findByText('Scan the link code');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('image/*');
    expect(input.getAttribute('capture')).toBe('environment');
    const photo = new File(['x'], 'qr.png', { type: 'image/png' });

    h.detectQrs.mockResolvedValue([{ text: 'algo que no es Tiza' }, { text: encodeLinkPayload('OTHER', KEY) }]);
    await act(async () => fireEvent.change(input, { target: { files: [photo] } }));
    expect(await screen.findByText('That link code is for another class. Open that class to link it.')).toBeTruthy();
    expect(h.calls).toEqual([]);

    h.detectQrs.mockResolvedValue([]);
    await act(async () => fireEvent.change(input, { target: { files: [photo] } }));
    expect(await screen.findByText(/No link code was found in the photo/)).toBeTruthy();

    h.detectQrs.mockResolvedValue([{ text: encodeLinkPayload('C1', KEY) }]);
    await act(async () => fireEvent.change(input, { target: { files: [photo] } }));
    expect(await screen.findByText('No. 1 · Ava M.')).toBeTruthy();
    expect(screen.getByText('Done: this device now has the key of this class.')).toBeTruthy();
  });

  it('con la clave: los nombres, y el QR de vínculo solo cuando se pide', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    await store.save('C1', KEY);
    start('/class/C1', store);
    expect(await screen.findByText('No. 1 · Ava M.')).toBeTruthy();
    // La lista con los nombres en claro no va a la traducción de la página.
    expect(screen.getByText('No. 1 · Ava M.').closest('ol')?.getAttribute('translate')).toBe('no');
    expect(screen.queryByRole('img', { name: 'Link code of this class' })).toBeNull();
    click('Show the link code');
    expect(screen.getByRole('img', { name: 'Link code of this class' })).toBeTruthy();
    click('Hide the code');
    expect(screen.queryByRole('img', { name: 'Link code of this class' })).toBeNull();
  });

  it('con la clave: "Mostrar el código de recuperación" muestra el código de la clave guardada y lo imprime', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    await store.save('C1', KEY);
    start('/class/C1', store);
    await screen.findByText('No. 1 · Ava M.');
    expect(document.querySelector('.tz-code')).toBeNull();
    expect(document.body.querySelector(':scope > .tz-recovery-sheet')).toBeNull();
    click('Show the recovery code');
    const code = await encodeRecoveryCode(KEY);
    await waitFor(() => expect(document.querySelector('.tz-recovery-again')?.textContent).toBe(code));
    click('Print');
    expect(print).toHaveBeenCalledTimes(1);
    const sheet = document.body.querySelector(':scope > .tz-recovery-sheet');
    expect(sheet?.textContent).toContain(code);
    expect(sheet?.querySelector('.tz-recovery-sheet__code')?.getAttribute('translate')).toBe('no');
    expect(sheet?.textContent).toContain('Class: 5.º B');
    expect(sheet?.textContent).not.toContain('Ava');
    click('Hide the recovery code');
    expect(document.querySelector('.tz-recovery-again')).toBeNull();
    expect(document.body.querySelector(':scope > .tz-recovery-sheet')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('sin clave, o con una que no abre la lista: no se ofrece el código de recuperación', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    start('/class/C1', recordingStore());
    await screen.findByText('The names are encrypted: link this device to see them.');
    expect(screen.queryByRole('button', { name: 'Show the recovery code' })).toBeNull();
    cleanup();
    const store = recordingStore();
    await store.save('C1', generateClassKey());
    start('/class/C1', store);
    await screen.findByText(/The key on this device does not open the names of this class/);
    expect(screen.queryByRole('button', { name: 'Show the recovery code' })).toBeNull();
  });

  it('editar los nombres: el texto nuevo se sella otra vez con la clave del curso', async () => {
    const doc = await classDoc();
    h.classes = [{ id: 'C1', doc }];
    const store = recordingStore();
    await store.save('C1', KEY);
    h.updateClassRoster.mockImplementation(async (_uid: string, _classId: string, roster: Uint8Array | null) => {
      // Como Firestore: la escritura local llega enseguida a quien escucha.
      h.classesCb?.([{ id: 'C1', doc: { ...doc, roster } }]);
    });
    start('/class/C1', store);
    await screen.findByText('Edit names');
    click('Edit names');
    const field = screen.getByLabelText('Names') as HTMLTextAreaElement;
    expect(field.value).toBe('Ava M.\n\nBruno T.');
    expect(field.getAttribute('translate')).toBe('no');
    fireEvent.change(field, { target: { value: 'Cami' } });
    await act(async () => click('Save names'));
    expect(await screen.findByText('No. 1 · Cami')).toBeTruthy();
    const [uid, classId, roster] = h.updateClassRoster.mock.calls[0] as [string, string, Uint8Array];
    expect([uid, classId]).toEqual(['u1', 'C1']);
    expect(await openRoster(KEY, 'C1', roster)).toEqual({ names: { '1': 'Cami' } });
  });

  it('un curso sin nombres (lista sellada vacía): con la clave, "Agregar nombres" los sella con ella', async () => {
    const doc = await classDoc({ roster: await sealRoster(KEY, 'C1', { names: {} }) });
    h.classes = [{ id: 'C1', doc }];
    const store = recordingStore();
    await store.save('C1', KEY);
    h.updateClassRoster.mockImplementation(async (_uid: string, _classId: string, roster: Uint8Array) => {
      h.classesCb?.([{ id: 'C1', doc: { ...doc, roster } }]);
    });
    start('/class/C1', store);
    expect(await screen.findByText('This class has no names: slips carry only the number.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show the link code' })).toBeTruthy();
    click('Add names');
    const field = screen.getByLabelText('Names') as HTMLTextAreaElement;
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: '\nBruno T.' } });
    await act(async () => click('Save names'));
    expect(await screen.findByText('No. 2 · Bruno T.')).toBeTruthy();
    const roster = h.updateClassRoster.mock.calls[0][2] as Uint8Array;
    expect(await openRoster(KEY, 'C1', roster)).toEqual({ names: { '2': 'Bruno T.' } });
  });

  it('un curso sin nombres (lista sellada vacía): sin clave, un código de otra clave se rechaza y el bueno se acepta', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc({ roster: await sealRoster(KEY, 'C1', { names: {} }) }) }];
    const store = recordingStore();
    start('/class/C1', store);
    await screen.findByText('Type the recovery code');
    click('Type the recovery code');
    type('Recovery code', await encodeRecoveryCode(generateClassKey()));
    await act(async () => click('Use this code'));
    expect(await screen.findByText('That code does not open the names of this class. Nothing was saved.')).toBeTruthy();
    expect(h.calls).toEqual([]);
    type('Recovery code', await encodeRecoveryCode(KEY));
    await act(async () => click('Use this code'));
    expect(await screen.findByText('This class has no names: slips carry only the number.')).toBeTruthy();
    expect(h.calls).toEqual(['saveKey:C1']);
  });

  it('"Nuevo ticket" lleva el curso, y cada ticket enlaza a su página', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    h.tickets = [{ id: 'TICKET01', doc: { topic: 'Fractions', status: 'draft' } }];
    start('/class/C1', recordingStore());
    const newTicket = await screen.findByRole('link', { name: 'New ticket' });
    expect(newTicket.getAttribute('href')).toBe('/ticket/new?classId=C1');
    expect(screen.getByRole('link', { name: /Fractions/ }).getAttribute('href')).toBe('/ticket/TICKET01');
  });

  it('un curso que no existe', async () => {
    start('/class/NOPE', recordingStore());
    expect(await screen.findByText('This class does not exist, or it belongs to another account.')).toBeTruthy();
  });
});

describe('el inicio', () => {
  it('lista los cursos con su grado y cantidad de alumnos, cada uno con su enlace', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    start('/', recordingStore());
    const link = await screen.findByRole('link', { name: /5\.º B/ });
    expect(link.getAttribute('href')).toBe('/class/C1');
    expect(link.textContent).toContain('Grade: 5 · 3 students');
  });

  it('sin cursos', () => {
    start('/', recordingStore());
    expect(screen.getByText('No classes yet. Create one to start.')).toBeTruthy();
  });
});
