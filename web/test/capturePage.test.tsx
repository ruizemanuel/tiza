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
 * The capture page with the data layer mocked: the ticket, the classes and the slips are set by the test, which also
 * decides what captureSlip returns for each photo (the capture itself is tested by captureSlip.test.ts). The phone
 * camera, dropping real photos and Firestore offline are checked in the browser (step 6, by the controller).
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

/** What captureSlip returns for a savable slip of seat `seat`. */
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

describe('capture page', () => {
  it('a draft is not captured: it says so and leads to editing it', () => {
    h.ticket = ticket({ status: 'draft', approvedAt: null });
    start(memoryKeyStore());
    expect(screen.getByText('This ticket is a draft. Approve it before capturing its slips.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to edit' }).getAttribute('href')).toBe(`/ticket/${TICKET_ID}/edit`);
    expect(fileInputs()).toHaveLength(0);
  });

  it('top: how many submitted and who is missing, with the names if the roster opens on this device', async () => {
    h.slips = [entry(slipDoc(2, 'a', 1)), entry(slipDoc(4, 'b', 1), true)];
    start(await storeWith(KEY));
    expect(await screen.findByText('Missing: No. 1 · Ava M., No. 3 · Bruno T.')).toBeTruthy();
    expect(screen.getByText('2 of 4 handed in.')).toBeTruthy();
    expect(screen.getByText('Missing: No. 1 · Ava M., No. 3 · Bruno T.').getAttribute('translate')).toBe('no');
    // When all arrive, nobody is missing any more.
    act(() => h.emitSlips([1, 2, 3, 4].map((s) => entry(slipDoc(s, `c${s}`, 1)))));
    expect(screen.getByText('4 of 4 handed in.')).toBeTruthy();
    expect(screen.queryByText(/Missing/)).toBeNull();
  });

  it('in Spanish, as in the brief: "Entregaron 1 de 4. Faltan: N.º 1 · Ava M., …"', async () => {
    h.slips = [entry(slipDoc(4, 'a', 1))];
    start(await storeWith(KEY), 'es');
    expect(await screen.findByText('Faltan: N.º 1 · Ava M., N.º 2, N.º 3 · Bruno T.')).toBeTruthy();
    expect(screen.getByText('Entregaron 1 de 4.')).toBeTruthy();
    expect(document.querySelector('.tz-capture__summary')?.textContent).toBe('Entregaron 1 de 4. Faltan: N.º 1 · Ava M., N.º 2, N.º 3 · Bruno T.');
  });

  it('without the class key, only numbers are missing', async () => {
    h.slips = [entry(slipDoc(2, 'a', 1))];
    start(memoryKeyStore());
    expect(await screen.findByText('Missing: No. 1, No. 3, No. 4')).toBeTruthy();
    expect(screen.getByText('1 of 4 handed in.')).toBeTruthy();
  });

  it('on the computer: a drop zone and a multiple image picker, no camera', async () => {
    start(memoryKeyStore());
    expect(await screen.findByText('Drop the photos of the slips here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Take a photo' })).toBeNull();
    expect(fileInputs()).toHaveLength(1);
    expect(chooser().accept).toBe('image/*');
    expect(chooser().getAttribute('capture')).toBeNull();
  });

  it('on the phone: "Take a photo" opens the rear camera and "Choose photos" the multiple picker', async () => {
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

  it('dropping photos on the zone processes them', async () => {
    h.captureSlip.mockResolvedValue(rejected('no_qr'));
    start(memoryKeyStore());
    const zone = (await screen.findByText('Drop the photos of the slips here')).closest('.tz-drop')!;
    await act(async () => fireEvent.drop(zone, { dataTransfer: { files: [photo('a.jpg')] } }));
    await waitFor(() => expect(cardText(0)).toContain('Both QR codes have to be visible'));
    expect(h.captureSlip).toHaveBeenCalledTimes(1);
  });

  it('processes the photos one at a time and saves each slip with putCapture, with the ticket context', async () => {
    const first = deferred<CaptureResult>();
    h.captureSlip.mockReturnValueOnce(first.promise).mockResolvedValueOnce(rejected('other_ticket', 'R2X5K7QA'));
    start(await storeWith(KEY));
    await screen.findByText('0 of 4 handed in.');
    // Two choices in a row, like two camera photos: the second waits for the first to finish.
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

    // The cards: the newest on top. The saved one carries the number, the name and its 4 crops.
    await waitFor(() => expect(cardText(0)).toContain('This slip is from ticket R2X5K7QA'));
    expect(cardText(0)).toContain('Not saved');
    expect(cardText(1)).toContain('No. 1 · Ava M.');
    expect(cardText(1)).toContain('Saved on this device');
    expect(cardText(1)).not.toContain('Replaces');
    const crops = Array.from(cards()[1].querySelectorAll('img'));
    expect(crops.map((img) => [img.getAttribute('src'), img.getAttribute('alt')])).toEqual([1, 2, 3, 4].map((n) => [`blob:crop-${n}`, `Box ${n}`]));
  });

  it('saved on this device while the slip has pending writes; synced when it no longer does', async () => {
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

  it('a slip already captured is replaced on its own and the card says so; the old card stays replaced', async () => {
    h.slips = [entry(slipDoc(2, 'old', 10))];
    h.captureSlip.mockResolvedValueOnce(captured(2, 'new-a', 50)).mockResolvedValueOnce(captured(2, 'new-b', 60));
    start(memoryKeyStore());
    await screen.findByText('1 of 4 handed in.');
    await choose(photo('a.jpg'));
    await waitFor(() => expect(cardText(0)).toContain('Replaces the previous photo of this number.'));
    // The subscription still brings the old capture: the new one stays saved on this device, not replaced.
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

  it('two photos of the same number before the subscription brings the first: the second also says it replaces', async () => {
    h.captureSlip.mockResolvedValueOnce(captured(1, 'new-a', 50)).mockResolvedValueOnce(captured(1, 'new-b', 60));
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'), photo('b.jpg'));
    await waitFor(() => expect(h.putCapture).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(cardText(0)).toContain('Saved on this device'));
    expect(cardText(0)).toContain('Replaces the previous photo of this number.');
    expect(cardText(1)).not.toContain('Replaces');
  });

  it('an unrefined slip warns that everything goes to review, with "Take another" and "Keep it"', async () => {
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

  it('each rejection carries its advice', async () => {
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
      [rejected('decode_failed', 'the browser cannot decode the image'), 'This file could not be opened as a photo'],
      [rejected('images_too_large', '7000000'), 'The images of this slip are too heavy to save, even at a lower quality: take it again with more light'],
      [rejected('photo_too_large', '8160x6120'), "The photo is too large: use the camera's 12 MP mode"],
    ];
    for (const [result] of cases) h.captureSlip.mockResolvedValueOnce(result);
    start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(...cases.map((_, k) => photo(`${k}.jpg`)));
    await waitFor(() => expect(h.captureSlip).toHaveBeenCalledTimes(cases.length));
    // The newest on top: the last photo is the first card.
    await waitFor(() => expect(cardText(0)).toContain(cases[cases.length - 1][1]));
    cases.forEach(([, text], k) => expect(cardText(cases.length - 1 - k), String(k)).toContain(text));
    expect(h.putCapture).not.toHaveBeenCalled();
  });

  it('if it cannot be processed or saved, the card says so', async () => {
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

  it('"Use sample photos" only in the demo and with the demo ticket', async () => {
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

  it('"Use sample photos" downloads the 12 photos one at a time, each in its turn, and captures them with sample: true', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    h.user = { uid: 'anon', isAnonymous: true, displayName: null };
    const fetched: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        // Photo 4 is not on Hosting (the app answers with its page), and photo 5 does not arrive.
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
    // Only one photo downloaded while the first is processing; the button waits.
    expect(fetched).toEqual(['/demo/photos/iphone16-1.jpg']);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(cards()).toHaveLength(12);

    await act(async () => first.resolve(captured(1, 'new-1', 50, { sample: true })));
    await waitFor(() => expect(fetched).toHaveLength(12));
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    expect(fetched).toEqual(DEMO_PHOTOS);
    // Ten reached captureSlip, each as an image file and with sample: true.
    expect(h.captureSlip).toHaveBeenCalledTimes(10);
    for (const [file, ctx] of h.captureSlip.mock.calls as [File, CaptureContext][]) {
      expect(file).toBeInstanceOf(File);
      expect(file.type).toBe('image/jpeg');
      expect(ctx.sample).toBe(true);
    }
    expect((h.captureSlip.mock.calls[0][0] as File).name).toBe('iphone16-1.jpg');
    expect(h.putCapture).toHaveBeenCalledTimes(1);
    // The newest on top: photo 4 is the ninth card, photo 5 the eighth. Each offers to download it again, alone.
    expect(cardText(8)).toContain('This sample photo could not be downloaded.');
    expect(cardText(7)).toContain('This sample photo could not be downloaded.');
    expect(cardText(8)).not.toContain('Try again');
    expect(cardText(0)).toContain('Both QR codes have to be visible');
    expect(screen.getAllByRole('button', { name: 'Download it again' })).toHaveLength(2);

    // A photo chosen afterwards stays with sample: false.
    await choose(photo('mine.jpg'));
    await waitFor(() => expect(h.captureSlip).toHaveBeenCalledTimes(11));
    expect((h.captureSlip.mock.calls[10][1] as CaptureContext).sample).toBe(false);
  });

  it('"Download it again" downloads only that sample photo again, in the same card, without touching the others', async () => {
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
    // The same card (Photo 4), now with the capture result; there are still 12.
    expect(cards()).toHaveLength(12);
    await waitFor(() => expect(cardText(8)).toContain('Both QR codes have to be visible'));
    expect(cardText(8)).toContain('Photo 4');
    expect(screen.queryByRole('button', { name: 'Download it again' })).toBeNull();
  });

  it('on leaving, it revokes the URLs of the crops', async () => {
    h.captureSlip.mockResolvedValue(captured(1, 'new-1', 50));
    const view = start(memoryKeyStore());
    await screen.findByText('0 of 4 handed in.');
    await choose(photo('a.jpg'));
    await waitFor(() => expect(cards()[0].querySelectorAll('img')).toHaveLength(4));
    view.unmount();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url)).toEqual([1, 2, 3, 4].map((n) => `blob:crop-${n}`));
  });
});
