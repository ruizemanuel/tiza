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
 * The class pages with the data layer mocked: Firestore is set by the test and the keys go to a store in memory. The
 * real connection, IndexedDB and the camera are checked in the browser.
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

/** An in-memory store that records each save in `h.calls`, and that can fail to save. */
function recordingStore(failSave = false): KeyStore {
  const inner = memoryKeyStore();
  return {
    ...inner,
    async save(classId, key) {
      h.calls.push(`saveKey:${classId}`);
      if (failSave) throw new Error('IndexedDB not available');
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

describe('create a class', () => {
  it('saves the key before creating, seals the list tied to the id and shows the code; "Go to the class" asks for "I saved it"', async () => {
    const store = recordingStore();
    start('/class/new', store);
    type('Name of the class', '5.º B');
    type('Grade', '5');
    type('Number of students', '3');
    type('Names (optional)', 'Ava M.\n\nBruno T.');
    // The names do not go to the page translation.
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

  it('without names: a sealed (empty) list is still saved, which opens with the saved key; the language comes from the interface', async () => {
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

  it('the class language follows the interface language (the settings arrive after loading) until the teacher chooses one', () => {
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

  it('if the key cannot be saved on this device: an error and nothing is created', async () => {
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

  it('missing fields or extra lines: it creates nothing and says so', async () => {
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

  it('"Print" prints the sheet: class, grade and code, without student names', async () => {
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
    expect(sheet?.textContent).toContain(document.querySelector('.tz-code')?.textContent ?? 'no code');
    expect(sheet?.textContent).not.toContain('Ava');
    // The code is a secret: the page translation does not send it, not even from the printed sheet.
    expect(sheet?.querySelector('.tz-recovery-sheet__code')?.getAttribute('translate')).toBe('no');
    vi.unstubAllGlobals();
  });
});

describe('the class page', () => {
  it('without a key: the numbers and the notice; the recovery code typed on several lines brings the names', async () => {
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

  it('a valid code from another key, or mistyped: it saves nothing and says so', async () => {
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

  it('scan: a link code from another class is rejected; the one of this class saves the key', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    start('/class/C1', store);
    await screen.findByText('Scan the link code');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('image/*');
    expect(input.getAttribute('capture')).toBe('environment');
    const photo = new File(['x'], 'qr.png', { type: 'image/png' });

    h.detectQrs.mockResolvedValue([{ text: 'something that is not Tiza' }, { text: encodeLinkPayload('OTHER', KEY) }]);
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

  it('with the key: the names, and the link QR only when asked for', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    const store = recordingStore();
    await store.save('C1', KEY);
    start('/class/C1', store);
    expect(await screen.findByText('No. 1 · Ava M.')).toBeTruthy();
    // The list with the names in the clear does not go to the page translation.
    expect(screen.getByText('No. 1 · Ava M.').closest('ol')?.getAttribute('translate')).toBe('no');
    expect(screen.queryByRole('img', { name: 'Link code of this class' })).toBeNull();
    click('Show the link code');
    expect(screen.getByRole('img', { name: 'Link code of this class' })).toBeTruthy();
    click('Hide the code');
    expect(screen.queryByRole('img', { name: 'Link code of this class' })).toBeNull();
  });

  it('with the key: "Show the recovery code" shows the code of the saved key and prints it', async () => {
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

  it('without a key, or with one that does not open the list: the recovery code is not offered', async () => {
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

  it('editing the names: the new text is sealed again with the class key', async () => {
    const doc = await classDoc();
    h.classes = [{ id: 'C1', doc }];
    const store = recordingStore();
    await store.save('C1', KEY);
    h.updateClassRoster.mockImplementation(async (_uid: string, _classId: string, roster: Uint8Array | null) => {
      // Like Firestore: the local write reaches whoever listens right away.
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

  it('a class without names (empty sealed list): with the key, "Add names" seals them with it', async () => {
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

  it('a class without names (empty sealed list): without the key, a code from another key is rejected and the right one is accepted', async () => {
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

  it('"New ticket" carries the class, and each ticket links to its page', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    h.tickets = [{ id: 'TICKET01', doc: { topic: 'Fractions', status: 'draft' } }];
    start('/class/C1', recordingStore());
    const newTicket = await screen.findByRole('link', { name: 'New ticket' });
    expect(newTicket.getAttribute('href')).toBe('/ticket/new?classId=C1');
    expect(screen.getByRole('link', { name: /Fractions/ }).getAttribute('href')).toBe('/ticket/TICKET01');
  });

  it('a class that does not exist', async () => {
    start('/class/NOPE', recordingStore());
    expect(await screen.findByText('This class does not exist, or it belongs to another account.')).toBeTruthy();
  });
});

describe('home', () => {
  it('lists the classes with their grade and number of students, each with its link', async () => {
    h.classes = [{ id: 'C1', doc: await classDoc() }];
    start('/', recordingStore());
    const link = await screen.findByRole('link', { name: /5\.º B/ });
    expect(link.getAttribute('href')).toBe('/class/C1');
    expect(link.textContent).toContain('Grade: 5 · 3 students');
  });

  it('without classes', () => {
    start('/', recordingStore());
    expect(screen.getByText('No classes yet. Create one to start.')).toBeTruthy();
  });
});
