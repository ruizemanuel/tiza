// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Reading } from '@tiza/shared';
import { ClassKeysContext, classKeys } from '../src/app/classes/roster';
import { ReadingContext } from '../src/app/reading/useEngine';
import type { ReadingSession, Routing } from '../src/app/reading/useEngine';
import { memoryKeyStore } from '../src/crypto/keyStore';
import type { SlipEntry } from '../src/data/repo';
import type { ReadingBatchDoc, SlipDoc, TicketDoc } from '../src/data/schema';
import { I18nProvider } from '../src/i18n/i18n';

/*
 * The reading page with the data layer mocked and this device's reading (ReadingContext) set by the test: what is
 * tested is what it shows. The engine, the lock and the capability are tested by useEngine.test.tsx.
 */
const h = vi.hoisted(() => ({
  ticket: null as unknown,
  slips: [] as unknown[],
  batches: [] as unknown[],
  rearms: [] as unknown[][],
  settingsLoaded: true,
}));

const MODELS = ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];
vi.mock('../src/app/session', () => ({
  useSession: () => ({
    user: { uid: 'u1', isAnonymous: false, displayName: null },
    deviceId: 'device-1',
    config: { arbiterAutoAccept: false, models: { reader1: MODELS, reader2: [...MODELS].reverse(), arbiter: [...MODELS].reverse() } },
    settingsLoaded: h.settingsLoaded,
  }),
}));
vi.mock('../src/ai/firebaseModelClient', () => ({ createFirebaseModelClient: () => ({}) }));
vi.mock('../src/data/repo', () => ({
  subscribeTicket: (_uid: string, _id: string, cb: (ticket: unknown) => void) => {
    cb(h.ticket);
    return () => {};
  },
  subscribeClasses: (_uid: string, cb: (classes: unknown[]) => void) => {
    cb([]);
    return () => {};
  },
  subscribeSlips: (_uid: string, _ticketId: string, cb: (slips: unknown[]) => void) => {
    cb(h.slips);
    return () => {};
  },
  subscribeReadings: (_uid: string, _ticketId: string, cb: (batches: unknown[], dropped: number) => void) => {
    cb(h.batches, 0);
    return () => {};
  },
  rearmCloudReads: async (...args: unknown[]) => {
    h.rearms.push(args);
  },
}));

const { Read } = await import('../src/app/pages/Read');

const TICKET_ID = 'K7M2Q9XA';

function ticket(): TicketDoc {
  return {
    topic: 'Fracciones',
    grade: '5',
    language: 'es',
    questions: [
      { n: 1, prompt: '3 × 4 =', type: 'integer', key: '12', acceptEquivalentFractions: false },
      { n: 2, prompt: '1/2 = ?/4', type: 'fraction', key: '2/4', acceptEquivalentFractions: false },
      { n: 3, prompt: '3 en letras', type: 'word', key: 'tres', acceptEquivalentFractions: false },
      { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3', type: 'choice', key: 'A', acceptEquivalentFractions: false },
    ],
    misconceptions: [],
    errorMap: [],
    classId: 'c1',
    status: 'approved',
    layoutId: 'T1',
    createdAt: 1,
    approvedAt: 2,
    generatedBy: null,
    groupOverrides: {},
    demo: false,
  };
}

function slipEntry(seat: number): SlipEntry {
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
    attempts: { captureId, log: {}, exhaustedBoxes: [] },
  };
  return { id: `${TICKET_ID}-${seat}`, doc, hasPendingWrites: false };
}

const nano = (box: number, readerId: 'nano:per_box' | 'nano:boxes_view', raw: string, at: number): Reading & { box: number } => ({
  box,
  readerId,
  kind: readerId === 'nano:per_box' ? 'per_box' : 'boxes_view',
  source: 'ON_DEVICE',
  model: 'gemini-nano',
  raw,
  at,
});

function nanoBatch(seat: number, raws: [string, string][]): ReadingBatchDoc {
  const readings = raws.flatMap(([a, b], i) => [nano(i + 1, 'nano:per_box', a, 10 + i), nano(i + 1, 'nano:boxes_view', b, 20 + i)]);
  return { ticketId: TICKET_ID, seat, captureId: `cap-${seat}`, deviceId: 'device-9', readings };
}

const ROUTING: Routing = { preference: 'auto', cloudImagesEnabled: true, localReading2: 'nano', deviceCanReadLocal: true, localReaderActiveWithin24h: true, online: true };

function session(over: Partial<ReadingSession> = {}): ReadingSession {
  return {
    capability: 'ready',
    enabling: null,
    enableFailed: false,
    enable: vi.fn(),
    engine: 'running',
    progress: null,
    routing: ROUTING,
    isForced: () => false,
    forceCloud: vi.fn(),
    reportLocalFailure: vi.fn(),
    ...over,
  };
}

function start(reading: ReadingSession) {
  return render(
    <I18nProvider lang="en" onLangChange={() => {}}>
      <ClassKeysContext value={classKeys(memoryKeyStore())}>
        <ReadingContext value={reading}>
          <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/read`]}>
            <Routes>
              <Route path="/ticket/:ticketId/read" element={<Read />} />
            </Routes>
          </MemoryRouter>
        </ReadingContext>
      </ClassKeysContext>
    </I18nProvider>,
  );
}

const counts = () => within(screen.getByRole('list', { name: 'Boxes by state' })).getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  h.rearms = [];
  h.settingsLoaded = true;
  h.ticket = ticket();
  // Seat 1: Q1 disputed, Q2 and Q4 accepted, Q3 (word read by Nano) needs review. Seat 2: no readings.
  h.slips = [slipEntry(1), slipEntry(2)];
  h.batches = [
    nanoBatch(1, [
      ['3', '8'],
      ['2/4', '2/4'],
      ['tres', 'tres'],
      ['A', 'A'],
    ]),
  ];
});
afterEach(cleanup);

describe('reading page', () => {
  it('how many boxes are in each state, and each slip with the state of its boxes and the source of its readings', () => {
    start(session());
    expect(counts()).toEqual(['2Accepted', '0Blank', '4Pending', '0Pending, retrying', '2To review', '0Reviewed']);
    const [first, second] = [...document.querySelectorAll<HTMLElement>('.tz-read-slip')];
    expect(within(first).getByRole('heading').textContent).toBe('No. 1');
    expect(within(first).getAllByText(/^(Accepted|To review)$/).map((e) => e.textContent)).toEqual(['To review', 'Accepted', 'To review', 'Accepted']);
    expect(within(first).getByRole('button', { name: /On a device/ })).toBeTruthy();
    expect(within(second).getAllByText('Pending')).toHaveLength(4);
    expect(within(second).queryByRole('button', { name: /On a device|In the cloud/ })).toBeNull();
  });

  it('"This device": reads locally, the recipe that follows and "Reading 12 of 36 on this device"', () => {
    start(session({ progress: { slipId: `${TICKET_ID}-1`, done: 12, total: 36, recipe: 'local', demoLimit: false, demoUncountable: false } }));
    expect(screen.getByText('This device reads slips with Gemini Nano.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Turn on reading on this device' })).toBeNull();
    expect(screen.getByText('Next readings: on this device')).toBeTruthy();
    expect(screen.getByText('Reading 12 of 36 on this device')).toBeTruthy();
  });

  it('no local reading: the button to turn it on; with the computer active within 24 h, the notice; "Read now in the cloud" marks the ticket', () => {
    const reading = session({ capability: 'unavailable', routing: { ...ROUTING, deviceCanReadLocal: false } });
    start(reading);
    fireEvent.click(screen.getByRole('button', { name: 'Turn on reading on this device' }));
    expect(reading.enable).toHaveBeenCalled();
    expect(screen.getByText('Your computer was active in the last 24 hours: it will read these slips')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Read now in the cloud' }));
    expect(reading.forceCloud).toHaveBeenCalledWith(TICKET_ID);
  });

  it('a ticket marked for the cloud says so, and the recipe that follows is the cloud', () => {
    start(session({ capability: 'unavailable', routing: { ...ROUTING, deviceCanReadLocal: false }, isForced: (id) => id === TICKET_ID }));
    expect(screen.queryByRole('button', { name: 'Read now in the cloud' })).toBeNull();
    expect(screen.getByText("This ticket's slips are read in the cloud now.")).toBeTruthy();
    expect(screen.getByText('Next readings: in the cloud')).toBeTruthy();
  });

  it('no device can read: the notice and "Enter by hand", which opens the review with ?manual=1; without the cloud there is no "Read now"', () => {
    start(session({ capability: 'unavailable', routing: { ...ROUTING, preference: 'devices_only', deviceCanReadLocal: false, localReaderActiveWithin24h: false } }));
    expect(screen.getByText(/No device can read: turn on reading on a computer with Gemini Nano/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Enter by hand' }).getAttribute('href')).toBe(`/ticket/${TICKET_ID}/review?manual=1`);
    expect(screen.queryByRole('button', { name: 'Read now in the cloud' })).toBeNull();
  });

  describe('"Read now in the cloud" only with some slip open (task 18, m1)', () => {
    /**
     * Slip 1 resolved: the four boxes accepted, except Nano's word, which needs review (another reading does not
     * change it).
     */
    const settled = () => {
      h.slips = [slipEntry(1)];
      h.batches = [
        nanoBatch(1, [
          ['3', '3'],
          ['2/4', '2/4'],
          ['tres', 'tres'],
          ['A', 'A'],
        ]),
      ];
    };
    const noLocal = { capability: 'unavailable' as const, routing: { ...ROUTING, deviceCanReadLocal: false } };

    it('with all slips resolved: neither the button nor the notice that they are read in the cloud', () => {
      settled();
      start(session(noLocal));
      expect(counts()).toEqual(['3Accepted', '0Blank', '0Pending', '0Pending, retrying', '1To review', '0Reviewed']);
      expect(screen.queryByRole('button', { name: 'Read now in the cloud' })).toBeNull();
      cleanup();
      start(session({ ...noLocal, isForced: (id) => id === TICKET_ID }));
      expect(screen.queryByText("This ticket's slips are read in the cloud now.")).toBeNull();
    });

    it('a slip with an exhausted box stays open: the button is there', () => {
      // Box 1 with no readings and exhausted: needs review by retries_exhausted, which another recipe can read.
      const entry = slipEntry(1);
      entry.doc = { ...entry.doc, attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [1] } };
      const batch = nanoBatch(1, [
        ['3', '3'],
        ['2/4', '2/4'],
        ['tres', 'tres'],
        ['A', 'A'],
      ]);
      h.slips = [entry];
      h.batches = [{ ...batch, readings: batch.readings.filter((r) => r.box !== 1) }];
      start(session(noLocal));
      expect(counts()).toEqual(['2Accepted', '0Blank', '0Pending', '0Pending, retrying', '2To review', '0Reviewed']);
      expect(screen.getByRole('button', { name: 'Read now in the cloud' })).toBeTruthy();
    });
  });

  describe('"Read now in the cloud" with the cloud readings exhausted (M3)', () => {
    const noLocal = { capability: 'unavailable' as const, routing: { ...ROUTING, deviceCanReadLocal: false } };
    const exhausted = { count: 4, failures: 4, nextAt: 500, exhausted: true, lastFailure: 'model_error', models: ['gemini-3.5-flash-lite'] };
    /** Slip 1, read by cloud reading 1, with reading 2 exhausted: the four boxes need review. */
    const exhaustedInCloud = () => {
      const entry = slipEntry(1);
      const log = { 'cloud:boxes_view': { ...exhausted, count: 1, failures: 0, nextAt: 100, exhausted: false, lastFailure: null }, 'cloud:boxes_view_reversed': exhausted };
      entry.doc = { ...entry.doc, attempts: { captureId: 'cap-1', log, exhaustedBoxes: [1, 2, 3, 4] } };
      h.slips = [entry];
      const reading = (box: number, raw: string): Reading & { box: number } => ({ box, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.1-flash-lite', raw, at: 50 });
      h.batches = [{ ticketId: TICKET_ID, seat: 1, captureId: 'cap-1', deviceId: 'device-9', readings: [reading(1, '12'), reading(2, '2/4'), reading(3, 'tres'), reading(4, 'A')] }];
    };
    const MARK = { captureId: 'cap-1', keys: { 'cloud:boxes_view_reversed': { count: 4, nextAt: 500 } } };

    it('marked with nothing left to try: says so and offers the button again; on click, writes the slip mark and says it is read in the cloud', () => {
      exhaustedInCloud();
      const reading = session({ ...noLocal, isForced: (id) => id === TICKET_ID });
      start(reading);
      expect(counts()).toEqual(['0Accepted', '0Blank', '0Pending', '0Pending, retrying', '4To review', '0Reviewed']);
      expect(screen.queryByText("This ticket's slips are read in the cloud now.")).toBeNull();
      expect(screen.getByText("No cloud reading is left to try on this ticket's slips.")).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Read now in the cloud' }));
      expect(h.rearms).toEqual([['u1', `${TICKET_ID}-1`, MARK]]);
      expect(reading.forceCloud).toHaveBeenCalledWith(TICKET_ID);
      expect(screen.getByText("This ticket's slips are read in the cloud now.")).toBeTruthy();
      expect(screen.queryByText(/No cloud reading is left/)).toBeNull();
    });

    it('with the mark already saved on the slip, the marked ticket says it is read in the cloud', () => {
      exhaustedInCloud();
      const [entry] = h.slips as SlipEntry[];
      entry.doc = { ...entry.doc, cloudRearm: MARK };
      start(session({ ...noLocal, isForced: (id) => id === TICKET_ID }));
      expect(screen.getByText("This ticket's slips are read in the cloud now.")).toBeTruthy();
    });

    it('not marked: the button; on click, only the slips with exhausted cloud readings get a mark', () => {
      exhaustedInCloud();
      h.slips = [...h.slips, slipEntry(2)];
      const reading = session(noLocal);
      start(reading);
      fireEvent.click(screen.getByRole('button', { name: 'Read now in the cloud' }));
      expect(h.rearms).toEqual([['u1', `${TICKET_ID}-1`, MARK]]);
      expect(reading.forceCloud).toHaveBeenCalledWith(TICKET_ID);
    });

    it('in Spanish', () => {
      exhaustedInCloud();
      render(
        <I18nProvider lang="es" onLangChange={() => {}}>
          <ClassKeysContext value={classKeys(memoryKeyStore())}>
            <ReadingContext value={session({ ...noLocal, isForced: () => true })}>
              <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/read`]}>
                <Routes>
                  <Route path="/ticket/:ticketId/read" element={<Read />} />
                </Routes>
              </MemoryRouter>
            </ReadingContext>
          </ClassKeysContext>
        </I18nProvider>,
      );
      expect(screen.getByText('No queda ninguna lectura en la nube por probar en las tiras de este ticket.')).toBeTruthy();
    });
  });

  describe("the demo visitor's daily cap pauses the cloud", () => {
    const noLocal = { capability: 'unavailable' as const, routing: { ...ROUTING, deviceCanReadLocal: false } };
    const atLimit = { slipId: null, done: 0, total: 2, recipe: null, demoLimit: true, demoUncountable: false };
    const NOTICE =
      "You've reached this demo's daily cloud limit for this visitor. Your own photos will be read tomorrow, or turn on reading on this device; the sample photos use the recorded reading.";

    it('says so, does not say the slips are read in the cloud, and "Read now in the cloud" is off with that reason', () => {
      start(session({ ...noLocal, isForced: (id) => id === TICKET_ID, progress: atLimit }));
      const notice = screen.getByText(NOTICE);
      expect(screen.queryByText("This ticket's slips are read in the cloud now.")).toBeNull();
      expect(screen.queryByText(/No cloud reading is left/)).toBeNull();
      expect(screen.queryByText('Next readings: in the cloud')).toBeNull();
      const button = screen.getByRole('button', { name: 'Read now in the cloud' }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-describedby')).toBe(notice.id);
    });

    it('without marking the ticket, too', () => {
      start(session({ ...noLocal, progress: atLimit }));
      expect(screen.getByText(NOTICE)).toBeTruthy();
      expect((screen.getByRole('button', { name: 'Read now in the cloud' }) as HTMLButtonElement).disabled).toBe(true);
    });

    it('with local reading ready, says this device keeps reading', () => {
      start(session({ progress: atLimit }));
      expect(
        screen.getByText(
          "You've reached this demo's daily cloud limit for this visitor. This device keeps reading your own photos with Gemini Nano, and what needs the cloud waits until tomorrow; the sample photos use the recorded reading.",
        ),
      ).toBeTruthy();
    });

    it('demo cap notice with Nano ready and the cloud recipe (forced ticket): uses read.demoLimit, not the .local variant', () => {
      // Nano is ready, but the ticket marked for the cloud follows the cloud recipe: this device does not read its
      // slips.
      start(session({ isForced: (id) => id === TICKET_ID, progress: atLimit }));
      expect(screen.getByText(NOTICE)).toBeTruthy();
      expect(screen.queryByText(/This device keeps reading your own photos/)).toBeNull();
    });

    it('without the pause, no notice', () => {
      start(session({ ...noLocal, progress: { ...atLimit, demoLimit: false } }));
      expect(screen.queryByText(/daily cloud limit/)).toBeNull();
      expect((screen.getByRole('button', { name: 'Read now in the cloud' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('in Spanish', () => {
      render(
        <I18nProvider lang="es" onLangChange={() => {}}>
          <ClassKeysContext value={classKeys(memoryKeyStore())}>
            <ReadingContext value={session({ ...noLocal, progress: atLimit })}>
              <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/read`]}>
                <Routes>
                  <Route path="/ticket/:ticketId/read" element={<Read />} />
                </Routes>
              </MemoryRouter>
            </ReadingContext>
          </ClassKeysContext>
        </I18nProvider>,
      );
      expect(
        screen.getByText(
          'Llegaste al límite diario de la nube de esta demo para este visitante. Tus propias fotos se leen mañana, o activá la lectura en este equipo; las fotos de ejemplo usan la lectura grabada.',
        ),
      ).toBeTruthy();
      cleanup();
      render(
        <I18nProvider lang="es" onLangChange={() => {}}>
          <ClassKeysContext value={classKeys(memoryKeyStore())}>
            <ReadingContext value={session({ progress: atLimit })}>
              <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/read`]}>
                <Routes>
                  <Route path="/ticket/:ticketId/read" element={<Read />} />
                </Routes>
              </MemoryRouter>
            </ReadingContext>
          </ClassKeysContext>
        </I18nProvider>,
      );
      expect(
        screen.getByText(
          'Llegaste al límite diario de la nube de esta demo para este visitante. Este equipo sigue leyendo tus propias fotos con Gemini Nano, y lo que necesita la nube espera hasta mañana; las fotos de ejemplo usan la lectura grabada.',
        ),
      ).toBeTruthy();
    });
  });

  describe('the demo cannot count its cloud calls (D5)', () => {
    const uncountable = { slipId: null, done: 0, total: 2, recipe: null, demoLimit: false, demoUncountable: true };
    const cloudRecipe = { capability: 'unavailable' as const, routing: { ...ROUTING, deviceCanReadLocal: false, localReaderActiveWithin24h: false } };
    const NOTICE =
      "This demo can't count its cloud calls right now, so cloud reading is paused for a few minutes. Your own photos wait; the sample photos use the recorded reading.";
    const NOTICE_LOCAL =
      "This demo can't count its cloud calls right now, so cloud reading is paused for a few minutes. This device keeps reading your own photos with Gemini Nano, and what needs the cloud waits; the sample photos use the recorded reading.";

    it('with progress.demoUncountable and the cloud recipe, shows read.demoUncountable and "Read now in the cloud" disabled with that reason', () => {
      start(session({ ...cloudRecipe, progress: uncountable }));
      const notice = screen.getByText(NOTICE);
      expect(screen.queryByText(NOTICE_LOCAL)).toBeNull();
      expect(screen.queryByText(/daily cloud limit/)).toBeNull();
      expect(screen.queryByText('Next readings: in the cloud')).toBeNull();
      const button = screen.getByRole('button', { name: 'Read now in the cloud' }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-describedby')).toBe(notice.id);
    });

    it('with the local recipe, shows the .local variant', () => {
      start(session({ progress: uncountable }));
      const notice = screen.getByText(NOTICE_LOCAL);
      expect(screen.queryByText(NOTICE)).toBeNull();
      expect(screen.getByText('Next readings: on this device')).toBeTruthy();
      const button = screen.getByRole('button', { name: 'Read now in the cloud' }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-describedby')).toBe(notice.id);
    });

    it('without the pause, no notice', () => {
      start(session({ ...cloudRecipe, progress: { ...uncountable, demoUncountable: false } }));
      expect(screen.queryByText(/can't count its cloud calls/)).toBeNull();
      expect((screen.getByRole('button', { name: 'Read now in the cloud' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it('in Spanish', () => {
      render(
        <I18nProvider lang="es" onLangChange={() => {}}>
          <ClassKeysContext value={classKeys(memoryKeyStore())}>
            <ReadingContext value={session({ ...cloudRecipe, progress: uncountable })}>
              <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/read`]}>
                <Routes>
                  <Route path="/ticket/:ticketId/read" element={<Read />} />
                </Routes>
              </MemoryRouter>
            </ReadingContext>
          </ClassKeysContext>
        </I18nProvider>,
      );
      expect(
        screen.getByText(
          'Esta demo no puede contar sus llamadas a la nube en este momento, así que la lectura en la nube queda en pausa unos minutos. Tus propias fotos esperan; las fotos de ejemplo usan la lectura grabada.',
        ),
      ).toBeTruthy();
    });
  });

  it('no connection: the slips wait', () => {
    start(session({ routing: { ...ROUTING, preference: 'cloud', online: false } }));
    expect(screen.getByText('No connection: the slips wait')).toBeTruthy();
  });

  it('no connection and settings not loaded: the slips wait for the connection, not "no device can read" nor "waits for the computer"', () => {
    // Without the saved settings, the router assumes "Only my devices" (useEngine): the real preference is unknown.
    const offline = (localReaderActiveWithin24h: boolean) => ({
      capability: 'unavailable' as const,
      routing: { ...ROUTING, preference: 'devices_only' as const, deviceCanReadLocal: false, localReaderActiveWithin24h, online: false },
    });
    const OFFLINE = 'No connection: the slips wait';
    const COMPUTER = 'Your computer was active in the last 24 hours: it will read these slips';

    // With "Only my devices" saved, the usual notices are true.
    start(session(offline(false)));
    expect(screen.getByText(/No device can read/)).toBeTruthy();
    cleanup();
    start(session(offline(true)));
    expect(screen.getByText(COMPUTER)).toBeTruthy();
    cleanup();

    h.settingsLoaded = false;
    start(session(offline(false)));
    expect(screen.getByText(OFFLINE)).toBeTruthy();
    expect(screen.queryByText(/No device can read/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Enter by hand' })).toBeNull();
    cleanup();
    start(session(offline(true)));
    expect(screen.getByText(OFFLINE)).toBeTruthy();
    expect(screen.queryByText(COMPUTER)).toBeNull();
  });

  // Task 2b: with a connection but without the saved settings (Firestore down, or its listener failed), the router
  // assumes "Only my devices": "no device can read" or "waits for the computer" might not be true.
  describe('settings not loaded (task 2b)', () => {
    const SETTINGS = 'Waiting for your settings: the slips wait';
    const OFFLINE = 'No connection: the slips wait';
    const COMPUTER = 'Your computer was active in the last 24 hours: it will read these slips';
    const noLocal = (online: boolean, localReaderActiveWithin24h = false) => ({
      capability: 'unavailable' as const,
      routing: { ...ROUTING, preference: 'devices_only' as const, deviceCanReadLocal: false, localReaderActiveWithin24h, online },
    });

    it('online, settings not loaded, no local reader: shows read.wait.settings, not read.none or read.wait.computer', () => {
      h.settingsLoaded = false;
      start(session(noLocal(true)));
      expect(screen.getByText(SETTINGS)).toBeTruthy();
      expect(screen.queryByText(/No device can read/)).toBeNull();
      expect(screen.queryByRole('link', { name: 'Enter by hand' })).toBeNull();
      cleanup();
      start(session(noLocal(true, true)));
      expect(screen.getByText(SETTINGS)).toBeTruthy();
      expect(screen.queryByText(COMPUTER)).toBeNull();
    });

    it('offline, settings not loaded: still read.wait.offline', () => {
      h.settingsLoaded = false;
      start(session(noLocal(false)));
      expect(screen.getByText(OFFLINE)).toBeTruthy();
      expect(screen.queryByText(SETTINGS)).toBeNull();
    });

    it('settings loaded: read.none as before', () => {
      start(session(noLocal(true)));
      expect(screen.getByText(/No device can read/)).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Enter by hand' })).toBeTruthy();
      expect(screen.queryByText(SETTINGS)).toBeNull();
      cleanup();
      start(session(noLocal(true, true)));
      expect(screen.getByText(COMPUTER)).toBeTruthy();
      expect(screen.queryByText(SETTINGS)).toBeNull();
    });

    it('in Spanish', () => {
      h.settingsLoaded = false;
      render(
        <I18nProvider lang="es" onLangChange={() => {}}>
          <ClassKeysContext value={classKeys(memoryKeyStore())}>
            <ReadingContext value={session(noLocal(true))}>
              <MemoryRouter initialEntries={[`/ticket/${TICKET_ID}/read`]}>
                <Routes>
                  <Route path="/ticket/:ticketId/read" element={<Read />} />
                </Routes>
              </MemoryRouter>
            </ReadingContext>
          </ClassKeysContext>
        </I18nProvider>,
      );
      expect(screen.getByText('Esperando tus ajustes: las tiras esperan')).toBeTruthy();
    });
  });

  it('no connection, a forced ticket does not show read.forced or read.forcedNone, and shows the no-connection notice', () => {
    const forcedNoLocal = { capability: 'unavailable' as const, isForced: (id: string) => id === TICKET_ID };
    const routing = (online: boolean) => ({ routing: { ...ROUTING, deviceCanReadLocal: false, online } });
    const FORCED = "This ticket's slips are read in the cloud now.";
    const FORCED_NONE = "No cloud reading is left to try on this ticket's slips.";

    // With cloud work: with a connection it says they are read there; with no connection, only that the slips wait.
    start(session({ ...forcedNoLocal, ...routing(true) }));
    expect(screen.getByText(FORCED)).toBeTruthy();
    cleanup();
    start(session({ ...forcedNoLocal, ...routing(false) }));
    expect(screen.getByText('No connection: the slips wait')).toBeTruthy();
    expect(screen.queryByText(FORCED)).toBeNull();
    expect(screen.queryByText(FORCED_NONE)).toBeNull();
    cleanup();

    // With nothing left to try in the cloud (both cloud readings exhausted): with a connection it says so; with no
    // connection, neither.
    const entry = slipEntry(1);
    const spent = { count: 4, failures: 4, nextAt: 500, exhausted: true, lastFailure: 'model_error', models: ['gemini-3.5-flash-lite'] };
    entry.doc = { ...entry.doc, attempts: { captureId: 'cap-1', log: { 'cloud:boxes_view': spent, 'cloud:boxes_view_reversed': spent }, exhaustedBoxes: [1, 2, 3, 4] } };
    h.slips = [entry];
    h.batches = [];
    start(session({ ...forcedNoLocal, ...routing(true) }));
    expect(screen.getByText(FORCED_NONE)).toBeTruthy();
    cleanup();
    start(session({ ...forcedNoLocal, ...routing(false) }));
    expect(screen.queryByText(FORCED)).toBeNull();
    expect(screen.queryByText(FORCED_NONE)).toBeNull();
  });

  it('the engine runs in another tab: the counts and slips are visible, and the two buttons are off with the reason', () => {
    start(session({ engine: 'other_tab', capability: 'unavailable', routing: { ...ROUTING, deviceCanReadLocal: false } }));
    expect(counts()).toHaveLength(6);
    const reason = screen.getByText('Reading runs in another tab of this browser');
    for (const name of ['Read now in the cloud', 'Turn on reading on this device']) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-describedby')).toBe(reason.id);
    }
  });
});
