// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import type { CaptureContext, CaptureResult } from '../src/capture/captureSlip';
import { generateClassKey, sealRoster } from '../src/crypto/envelope';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { KeyStore } from '../src/crypto/keyStore';
import type { SlipEntry } from '../src/data/repo';
import type { ClassDoc, SlipDoc, TicketDoc } from '../src/data/schema';
import { DEMO_PHOTOS } from '../src/demo/demoAssets';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * La página de captura con la capa de datos simulada: el ticket, los cursos y las tiras los pone la prueba, que también
 * decide qué devuelve captureSlip para cada foto (la captura en sí la prueba captureSlip.test.ts). La cámara del
 * teléfono, soltar fotos de verdad y Firestore sin conexión se comprueban en el navegador (paso 6, del controlador).
 */
const h = vi.hoisted(() => ({
  ticket: null as unknown,
  classes: [] as { id: string; doc: unknown }[],
  slips: [] as unknown[],
  emitSlips: (_slips: unknown[]) => {},
  kind: 'web_desktop' as 'web_desktop' | 'web_mobile',
  captureSlip: vi.fn(),
  putCapture: vi.fn(),
  user: { uid: 'u1', isAnonymous: false, displayName: null },
}));

vi.mock('../src/app/session', () => ({ useSession: () => ({ user: h.user, deviceId: 'device-1' }) }));
vi.mock('../src/data/device', () => ({ deviceKind: () => h.kind }));
vi.mock('../src/capture/captureSlip', () => ({ captureSlip: h.captureSlip }));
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
    h.emitSlips = cb;
    cb(h.slips);
    return () => {};
  },
  putCapture: h.putCapture,
}));

const { Capture } = await import('../src/app/pages/Capture');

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
    ...over,
  };
}

async function classDoc(over: Partial<ClassDoc> = {}): Promise<ClassDoc> {
  return { name: '5B', grade: '5', language: 'es', seatCount: 4, roster: await sealRoster(KEY, CLASS_ID, { names: NAMES }), createdAt: 1, demo: false, ...over };
}

function slipDoc(seat: number, captureId: string, capturedAt: number, over: Partial<SlipDoc> = {}): SlipDoc {
  return {
    ticketId: TICKET_ID,
    seat,
    captureId,
    capturedAt,
    capturedBy: 'device-1',
    boxCount: 4,
    refined: true,
    cropFlags: [false, false, false, false],
    boxFit: ['box', 'box', 'box', 'box'],
    sample: false,
    claim: null,
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
    ...over,
  };
}

const entry = (doc: SlipDoc, hasPendingWrites = false): SlipEntry => ({ id: `${doc.ticketId}-${doc.seat}`, doc, hasPendingWrites });

/** Lo que devuelve captureSlip para una tira guardable del N.º `seat`. */
function captured(seat: number, captureId: string, capturedAt: number, over: Partial<SlipDoc> = {}): CaptureResult {
  const slip = slipDoc(seat, captureId, capturedAt, over);
  const boxes = [3, 4, 5, 6].map((b) => Uint8Array.of(b));
  return {
    ok: true,
    captured: { slip, images: { ticketId: TICKET_ID, seat, captureId, boxesView: Uint8Array.of(1), boxesViewReversed: Uint8Array.of(2), boxes, deleteAfter: null } },
  };
}

const rejected = (reason: string, detail = ''): CaptureResult => ({ ok: false, reason, detail }) as CaptureResult;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function storeWith(key: Uint8Array | null): Promise<KeyStore> {
  const store = memoryKeyStore();
  if (key) await store.save(CLASS_ID, key);
  return store;
}

function start(store: KeyStore, lang: 'en' | 'es' = 'en', ticketId = TICKET_ID) {
  return render(
    <I18nProvider lang={lang} onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(store)}>
        <MemoryRouter initialEntries={[`/ticket/${ticketId}/capture`]}>
          <Routes>
            <Route path="/ticket/:ticketId/capture" element={<Capture />} />
          </Routes>
        </MemoryRouter>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

const fileInputs = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
const chooser = () => fileInputs().find((i) => i.multiple)!;
const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' });
const cards = () => Array.from(document.querySelectorAll('.tz-capture-card'));
const cardText = (k: number) => cards()[k]?.textContent ?? '';

async function choose(...files: File[]) {
  await act(async () => fireEvent.change(chooser(), { target: { files } }));
}

let objectUrls = 0;

beforeEach(async () => {
  h.user = { uid: 'u1', isAnonymous: false, displayName: null };
  h.ticket = ticket();
  h.classes = [{ id: CLASS_ID, doc: await classDoc() }];
  h.slips = [];
  h.kind = 'web_desktop';
  h.captureSlip.mockReset();
  h.putCapture.mockReset();
  h.putCapture.mockResolvedValue(undefined);
  objectUrls = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:crop-${++objectUrls}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('página de captura', () => {
  it('un borrador no se captura: lo dice y lleva a editarlo', () => {
    h.ticket = ticket({ status: 'draft', approvedAt: null });
    start(memoryKeyStore());
    expect(screen.getByText('This ticket is a draft. Approve it before capturing its slips.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to edit' }).getAttribute('href')).toBe(`/ticket/${TICKET_ID}/edit`);
    expect(fileInputs()).toHaveLength(0);
  });

  it('arriba: cuántos entregaron y quiénes faltan, con los nombres si la lista abre en este equipo', async () => {
    h.slips = [entry(slipDoc(2, 'a', 1)), entry(slipDoc(4, 'b', 1), true)];
    start(await storeWith(KEY));
    expect(await screen.findByText('Missing: No. 1 · Ava M., No. 3 · Bruno T.')).toBeTruthy();
    expect(screen.getByText('2 of 4 handed in.')).toBeTruthy();
    expect(screen.getByText('Missing: No. 1 · Ava M., No. 3 · Bruno T.').getAttribute('translate')).toBe('no');
    // Cuando llegan todas, ya no falta nadie.
    act(() => h.emitSlips([1, 2, 3, 4].map((s) => entry(slipDoc(s, `c${s}`, 1)))));
    expect(screen.getByText('4 of 4 handed in.')).toBeTruthy();
    expect(screen.queryByText(/Missing/)).toBeNull();
  });

  it('en español, como en el brief: "Entregaron 1 de 4. Faltan: N.º 1 · Ava M., …"', async () => {
    h.slips = [entry(slipDoc(4, 'a', 1))];
    start(await storeWith(KEY), 'es');
    expect(await screen.findByText('Faltan: N.º 1 · Ava M., N.º 2, N.º 3 · Bruno T.')).toBeTruthy();
    expect(screen.getByText('Entregaron 1 de 4.')).toBeTruthy();
    expect(document.querySelector('.tz-capture__summary')?.textContent).toBe('Entregaron 1 de 4. Faltan: N.º 1 · Ava M., N.º 2, N.º 3 · Bruno T.');
  });

  it('sin la clave del curso, faltan solo números', async () => {
    h.slips = [entry(slipDoc(2, 'a', 1))];
    start(memoryKeyStore());
    expect(await screen.findByText('Missing: No. 1, No. 3, No. 4')).toBeTruthy();
    expect(screen.getByText('1 of 4 handed in.')).toBeTruthy();
  });

  it('en la compu: zona para soltar y un selector múltiple de imágenes, sin cámara', async () => {
    start(memoryKeyStore());
    expect(await screen.findByText('Drop the photos of the slips here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull();
    expect(fileInputs()).toHaveLength(1);
    expect(chooser().accept).toBe('image/*');
    expect(chooser().getAttribute('capture')).toBeNull();
  });

  it('en el teléfono: "Take a photo" abre la cámara trasera y "Choose photos" el selector múltiple', async () => {
    h.kind = 'web_mobile';
    start(memoryKeyStore());
    const take = await screen.findByRole('button', { name: 'Take a photo' });
    const camera = fileInputs().find((i) => !i.multiple)!;
    expect(camera.accept).toBe('image/*');
    expect(camera.getAttribute('capture')).toBe('environment');
    expect(chooser().accept).toBe('image/*');
    const clicks = vi.spyOn(camera, 'click');
    fireEvent.click(take);
    expect(clicks).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Drop the photos of the slips here')).toBeNull();
  });

  it('soltar fotos en la zona las procesa', async () => {
    h.captureSlip.mockResolvedValue(rejected('no_qr'));
    start(memoryKeyStore());
    const zone = (await screen.findByText('Drop the photos of the slips here')).closest('.tz-drop')!;
    await act(async () => fireEvent.drop(zone, { dataTransfer: { files: [photo('a.jpg')] } }));
    await waitFor(() => expect(cardText(0)).toContain('Both QR codes have to be visible'));
    expect(h.captureSlip).toHaveBeenCalledTimes(1);
  });

  it('procesa las fotos de a una y guarda cada tira con putCapture, con el contexto del ticket', async () => {
    const first = deferred<CaptureResult>();
    h.captureSlip.mockReturnValueOnce(first.promise).mockResolvedValueOnce(rejected('other_ticket', 'R2X5K7QA'));
    start(await storeWith(KEY));
    await screen.findByText('0 of 4 handed in.');
    // Dos elecciones seguidas, como dos fotos de la cámara: la segunda espera a que termine la primera.
    await choose(photo('a.jpg'));
    await choose(photo('b.jpg'));
    expect(h.captureSlip).toHaveBeenCalledTimes(1);
    const ctx = h.captureSlip.mock.calls[0][1] as CaptureContext;
    expect({ ...ctx, now: 0, newId: null }).toEqual({ ticketId: TICKET_ID, boxCount: 4, seatCount: 4, deviceId: 'device-1', now: 0, newId: null, sample: false });
    expect(ctx.newId()).not.toBe(ctx.newId());
    expect(cardText(0)).toContain('Photo 2');
    expect(cardText(0)).toContain('Waiting');
    expect(cardText(1)).toContain('Processing…');

    await act(async () => first.resolve(captured(1, 'new-1', 50)));
    await waitFor(() => expect(h.captureSlip).toHaveBeenCalledTimes(2));
    const [uid, slip, images] = h.putCapture.mock.calls[0];
    expect(uid).toBe('u1');
    expect(slip).toEqual(slipDoc(1, 'new-1', 50));
    expect(images).toEqual({ boxesView: Uint8Array.of(1), boxesViewReversed: Uint8Array.of(2), boxes: [3, 4, 5, 6].map((b) => Uint8Array.of(b)) });

    // Las tarjetas: la más nueva arriba. La guardada lleva el número, el nombre y sus 4 recortes.
    await waitFor(() => expect(cardText(0)).toContain('This slip is from ticket R2X5K7QA'));
    expect(cardText(0)).toContain('Not saved');
    expect(cardText(1)).toContain('No. 1 · Ava M.');
    expect(cardText(1)).toContain('Saved on this device');
    expect(cardText(1)).not.toContain('Replaces');
    const crops = Array.from(cards()[1].querySelectorAll('img'));
    expect(crops.map((img) => [img.getAttribute('src'), img.getAttribute('alt')])).toEqual([1, 2, 3, 4].map((n) => [`blob:crop-${n}`, `Box ${n}`]));
  });

  it('guardada en este equipo mientras la tira tiene escrituras pendientes; sincronizada cuando ya no', async () => {
    h.captureSlip.mockResolvedValue(captured(3, 'new-3', 50));
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'));
    await waitFor(() => expect(cardText(0)).toContain('Saved on this device'));
    act(() => h.emitSlips([entry(slipDoc(3, 'new-3', 50), true)]));
    expect(cardText(0)).toContain('Saved on this device');
    expect(screen.getByText('1 of 4 handed in.')).toBeTruthy();
    act(() => h.emitSlips([entry(slipDoc(3, 'new-3', 50), false)]));
    expect(cardText(0)).toContain('Synced');
  });

  it('una tira ya capturada se reemplaza sola y la tarjeta lo dice; la tarjeta vieja queda reemplazada', async () => {
    h.slips = [entry(slipDoc(2, 'old', 10))];
    h.captureSlip.mockResolvedValueOnce(captured(2, 'new-a', 50)).mockResolvedValueOnce(captured(2, 'new-b', 60));
    start(memoryKeyStore());
    await screen.findByText('1 of 4 handed in.');
    await choose(photo('a.jpg'));
    await waitFor(() => expect(cardText(0)).toContain('Replaces the previous photo of this number.'));
    // La suscripción todavía trae la captura vieja: la nueva sigue guardada en este equipo, no reemplazada.
    expect(cardText(0)).toContain('Saved on this device');
    act(() => h.emitSlips([entry(slipDoc(2, 'new-a', 50), true)]));

    await choose(photo('b.jpg'));
    await waitFor(() => expect(h.putCapture).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(cards()).toHaveLength(2));
    act(() => h.emitSlips([entry(slipDoc(2, 'new-b', 60), false)]));
    expect(cardText(0)).toContain('Replaces the previous photo of this number.');
    expect(cardText(0)).toContain('Synced');
    expect(cardText(1)).toContain('Replaced by a later photo');
    expect(screen.getByText('1 of 4 handed in.')).toBeTruthy();
  });

  it('dos fotos del mismo número antes de que la suscripción traiga la primera: la segunda también dice que reemplaza', async () => {
    h.captureSlip.mockResolvedValueOnce(captured(1, 'new-a', 50)).mockResolvedValueOnce(captured(1, 'new-b', 60));
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'), photo('b.jpg'));
    await waitFor(() => expect(h.putCapture).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(cardText(0)).toContain('Saved on this device'));
    expect(cardText(0)).toContain('Replaces the previous photo of this number.');
    expect(cardText(1)).not.toContain('Replaces');
  });

  it('una tira sin refinar avisa que todo va a revisión, con "Take another" y "Keep it"', async () => {
    h.captureSlip.mockResolvedValue(captured(1, 'new-1', 50, { refined: false, cropFlags: [true, true, true, true], boxFit: ['slip', 'slip', 'slip', 'slip'] }));
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'));
    const warning = 'I could not line up the printed boxes: every answer on this slip will go to review. Take it again?';
    expect(await screen.findByText(warning)).toBeTruthy();
    const clicks = vi.spyOn(chooser(), 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Take another' }));
    expect(clicks).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByText(warning)).toBeNull();
    expect(cardText(0)).toContain('Saved on this device');
  });

  it('cada rechazo lleva su consejo', async () => {
    const cases: [CaptureResult, string][] = [
      [rejected('no_qr'), 'Both QR codes have to be visible'],
      [rejected('one_qr'), 'Both QR codes have to be visible'],
      [rejected('multiple_slips'), 'One slip per photo'],
      [rejected('bad_payload'), 'This is not a Tiza slip'],
      [rejected('bad_geometry'), 'Take it again: the slip looks folded or the photo is blurred'],
      [rejected('out_of_frame'), 'Some boxes were cut off'],
      [rejected('too_small'), 'Move closer'],
      [rejected('other_ticket', 'R2X5K7QA'), 'This slip is from ticket R2X5K7QA'],
      [rejected('seat_out_of_range', '15'), 'No. 15 is not in this class'],
      [rejected('decode_failed', 'el navegador no puede decodificar la imagen'), 'This file could not be opened as a photo'],
      [rejected('images_too_large', '7000000'), 'The images of this slip are too heavy to save, even at a lower quality: take it again with more light'],
      [rejected('photo_too_large', '8160x6120'), "The photo is too large: use the camera's 12 MP mode"],
    ];
    for (const [result] of cases) h.captureSlip.mockResolvedValueOnce(result);
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(...cases.map((_, k) => photo(`${k}.jpg`)));
    await waitFor(() => expect(h.captureSlip).toHaveBeenCalledTimes(cases.length));
    // La más nueva arriba: la última foto es la primera tarjeta.
    await waitFor(() => expect(cardText(0)).toContain(cases[cases.length - 1][1]));
    cases.forEach(([, text], k) => expect(cardText(cases.length - 1 - k), String(k)).toContain(text));
    expect(h.putCapture).not.toHaveBeenCalled();
  });

  it('si no se puede procesar o guardar, la tarjeta lo dice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.captureSlip.mockRejectedValueOnce(new Error('zxing')).mockResolvedValueOnce(captured(1, 'new-1', 50));
    h.putCapture.mockRejectedValueOnce(new Error('quota'));
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'), photo('b.jpg'));
    await waitFor(() => expect(cardText(0)).toContain('This slip could not be saved. Try again.'));
    expect(cardText(1)).toContain('This photo could not be processed. Try again.');
    expect(screen.getByText('0 of 4 handed in.')).toBeTruthy();
  });

  it('"Use sample photos" solo en la demo y con el ticket de la demo', async () => {
    start(memoryKeyStore(), 'en', 'DEM00001');
    await screen.findByText('0 of 4 handed in.');
    expect(screen.queryByRole('button', { name: 'Use sample photos' })).toBeNull();
    cleanup();
    h.user = { uid: 'anon', isAnonymous: true, displayName: null };
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    expect(screen.queryByRole('button', { name: 'Use sample photos' })).toBeNull();
    cleanup();
    start(memoryKeyStore(), 'en', 'DEM00001');
    expect(await screen.findByRole('button', { name: 'Use sample photos' })).toBeTruthy();
  });

  it('"Use sample photos" baja las 12 fotos de a una, cada una en su turno, y las captura con sample: true', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.user = { uid: 'anon', isAnonymous: true, displayName: null };
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        // La 4 no está en Hosting (la app contesta su página), y la 5 no llega.
        if (url.endsWith('-4.jpg')) return { ok: true, status: 200, blob: async () => new Blob(['<html>'], { type: 'text/html' }) };
        if (url.endsWith('-5.jpg')) return { ok: false, status: 404, blob: async () => new Blob([]) };
        return { ok: true, status: 200, blob: async () => new Blob(['jpg'], { type: 'image/jpeg' }) };
      }),
    );
    const first = deferred<CaptureResult>();
    h.captureSlip.mockReturnValueOnce(first.promise).mockResolvedValue(rejected('no_qr'));
    start(memoryKeyStore(), 'en', 'DEM00001');
    const button = await screen.findByRole('button', { name: 'Use sample photos' });
    await act(async () => fireEvent.click(button));
    // Una sola foto bajada mientras la primera se procesa; el botón espera.
    expect(fetched).toEqual(['/demo/photos/iphone16-1.jpg']);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(cards()).toHaveLength(12);

    await act(async () => first.resolve(captured(1, 'new-1', 50, { sample: true })));
    await waitFor(() => expect(fetched).toHaveLength(12));
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(fetched).toEqual(DEMO_PHOTOS);
    // Diez llegaron a captureSlip, cada una como un archivo de imagen y con sample: true.
    expect(h.captureSlip).toHaveBeenCalledTimes(10);
    for (const [file, ctx] of h.captureSlip.mock.calls as [File, CaptureContext][]) {
      expect(file).toBeInstanceOf(File);
      expect(file.type).toBe('image/jpeg');
      expect(ctx.sample).toBe(true);
    }
    expect((h.captureSlip.mock.calls[0][0] as File).name).toBe('iphone16-1.jpg');
    expect(h.putCapture).toHaveBeenCalledTimes(1);
    // La más nueva arriba: la foto 4 es la novena tarjeta, la 5 la octava. Cada una ofrece bajarla de nuevo, sola.
    expect(cardText(8)).toContain('This sample photo could not be downloaded.');
    expect(cardText(7)).toContain('This sample photo could not be downloaded.');
    expect(cardText(8)).not.toContain('Try again');
    expect(cardText(0)).toContain('Both QR codes have to be visible');
    expect(screen.getAllByRole('button', { name: 'Download it again' })).toHaveLength(2);

    // Una foto elegida después sigue con sample: false.
    await choose(photo('mine.jpg'));
    await waitFor(() => expect(h.captureSlip).toHaveBeenCalledTimes(11));
    expect((h.captureSlip.mock.calls[10][1] as CaptureContext).sample).toBe(false);
  });

  it('"Download it again" vuelve a bajar solo esa foto de ejemplo, en la misma tarjeta, sin tocar las demás', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.user = { uid: 'anon', isAnonymous: true, displayName: null };
    const fetched: string[] = [];
    let fourFails = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        if (url.endsWith('-4.jpg') && fourFails) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, blob: async () => new Blob(['jpg'], { type: 'image/jpeg' }) };
      }),
    );
    h.captureSlip.mockResolvedValue(rejected('no_qr'));
    start(memoryKeyStore(), 'en', 'DEM00001');
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Use sample photos' })));
    await waitFor(() => expect(fetched).toHaveLength(12));
    await waitFor(() => expect(cardText(8)).toContain('This sample photo could not be downloaded.'));
    expect(h.captureSlip).toHaveBeenCalledTimes(11);

    fourFails = false;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Download it again' })));
    await waitFor(() => expect(h.captureSlip).toHaveBeenCalledTimes(12));
    expect(fetched.slice(12)).toEqual(['/demo/photos/motog32-4.jpg']);
    const [file, ctx] = h.captureSlip.mock.calls[11] as [File, CaptureContext];
    expect([file.name, ctx.sample]).toEqual(['motog32-4.jpg', true]);
    // La misma tarjeta (Photo 4), ahora con el resultado de la captura; siguen siendo 12.
    expect(cards()).toHaveLength(12);
    await waitFor(() => expect(cardText(8)).toContain('Both QR codes have to be visible'));
    expect(cardText(8)).toContain('Photo 4');
    expect(screen.queryByRole('button', { name: 'Download it again' })).toBeNull();
  });

  it('al salir, revoca las URLs de los recortes', async () => {
    h.captureSlip.mockResolvedValue(captured(1, 'new-1', 50));
    const view = start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'));
    await waitFor(() => expect(cards()[0].querySelectorAll('img')).toHaveLength(4));
    view.unmount();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url)).toEqual([1, 2, 3, 4].map((n) => `blob:crop-${n}`));
  });
});
