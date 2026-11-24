import { describe, expect, it } from 'vitest';
import { ON_DEVICE_MODEL } from '@tiza/shared';
import type { AnswerType, AttemptLog, BoxState, Reading, RoleAttempts } from '@tiza/shared';
import type { SlipDoc } from '../src/data/schema';
import { boxSources, displayStates, displayStatus, readingOpen, slipSources, slipStates } from '../src/reading/boxStates';
import type { QueueSlip } from '../src/reading/store';

const policy = { arbiterAutoAccept: false };
const M35 = 'gemini-3.5-flash-lite';
const M31 = 'gemini-3.1-flash-lite';
const TYPES: AnswerType[] = ['integer', 'integer', 'choice'];

type BoxReading = Reading & { box: number };

function state(status: BoxState['status'], reason: BoxState['reason'] = null): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates: [], resolvedBy: null, reason };
}

function attempts(over: Partial<RoleAttempts> = {}): RoleAttempts {
  return { count: 1, failures: 0, nextAt: 0, exhausted: false, lastFailure: null, models: [M35], ...over };
}

function slipDoc(over: Partial<SlipDoc> = {}): SlipDoc {
  return {
    ticketId: 'TCKT0001',
    seat: 1,
    captureId: 'cap-1',
    capturedAt: 1,
    capturedBy: 'dev-a',
    boxCount: TYPES.length,
    refined: true,
    cropFlags: TYPES.map(() => false),
    boxFit: TYPES.map(() => 'box' as const),
    sample: false,
    claim: null,
    attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [] },
    ...over,
  };
}

const nanoBox = (box: number, raw: string, at = 1): BoxReading => ({ box, readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at });
const nanoView = (box: number, raw: string, at = 2): BoxReading => ({ box, readerId: 'nano:boxes_view', kind: 'boxes_view', source: 'ON_DEVICE', model: ON_DEVICE_MODEL, raw, at });
const cloudView = (box: number, raw: string, model = M35, at = 3): BoxReading => ({ box, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model, raw, at });
const reversed = (box: number, raw: string, model = M31, at = 4): BoxReading => ({ box, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model, raw, at });
const arbiter = (box: number, raw: string, at = 5, model = M35): BoxReading => ({ box, readerId: 'cloud:arbiter', kind: 'arbiter', source: 'IN_CLOUD', model, raw, at });
const recorded = (r: BoxReading): BoxReading => ({ ...r, source: 'RECORDED' });

describe('displayStatus', () => {
  const failing: AttemptLog = { 'cloud:boxes_view_reversed': attempts({ failures: 1, lastFailure: 'model_error', nextAt: 60_000 }) };

  it.each([
    ['accepted', 'accepted'],
    ['blank', 'blank'],
    ['arbitrated', 'arbitrated'],
    ['reviewed', 'reviewed'],
    ['disputed', 'to_review'],
    ['needs_review', 'to_review'],
  ] as const)('%s → %s', (status, shown) => {
    expect(displayStatus(state(status, status === 'disputed' ? 'disagree' : null), failing)).toBe(shown);
  });

  it('pending con same_model: pendiente, reintentando', () => {
    expect(displayStatus(state('pending', 'same_model'), {})).toBe('pending_retrying');
  });

  it('pending con una clave del registro con fallas y sin agotar: pendiente, reintentando', () => {
    expect(displayStatus(state('pending'), failing)).toBe('pending_retrying');
  });

  it('otro pending: pendiente', () => {
    expect(displayStatus(state('pending'), {})).toBe('pending');
    expect(displayStatus(state('pending'), { 'cloud:boxes_view': attempts() })).toBe('pending');
    expect(displayStatus(state('pending'), { 'cloud:boxes_view': attempts({ failures: 4, count: 4, exhausted: true, lastFailure: 'model_error' }) })).toBe('pending');
  });
});

describe('displayStates', () => {
  it('usa el exhaustedBoxes guardado: un casillero agotado sale needs_review aunque quien mira no tenga receta', () => {
    const slip = slipDoc({ attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [2] } });
    const states = displayStates(slip, [cloudView(1, '4'), cloudView(2, '7'), cloudView(3, 'B')], TYPES, policy);
    expect(states.map((s) => [s.status, s.reason])).toEqual([
      ['pending', null],
      ['needs_review', 'retries_exhausted'],
      ['pending', null],
    ]);
  });

  it('descarta el exhaustedBoxes de otra captura', () => {
    const slip = slipDoc({ attempts: { captureId: 'cap-0', log: {}, exhaustedBoxes: [1, 2, 3] } });
    expect(displayStates(slip, [], TYPES, policy).map((s) => s.status)).toEqual(['pending', 'pending', 'pending']);
  });

  it('un recorte con borde impreso va a revisión', () => {
    const slip = slipDoc({ cropFlags: [false, true, false] });
    const readings = [1, 2, 3].flatMap((n) => [cloudView(n, '7'), reversed(n, '7')]);
    expect(displayStates(slip, readings, ['integer', 'integer', 'integer'], policy).map((s) => [s.status, s.reason])).toEqual([
      ['accepted', null],
      ['needs_review', 'crop_flagged'],
      ['accepted', null],
    ]);
  });
});

describe('slipStates', () => {
  it('pasa los casilleros agotados del plan a resolveBox', () => {
    const log: AttemptLog = { 'cloud:boxes_view_reversed': attempts({ count: 4, failures: 4, exhausted: true, lastFailure: 'model_error', models: [M31] }) };
    const q: QueueSlip = {
      id: 'TCKT0001-1',
      slip: slipDoc({ attempts: { captureId: 'cap-1', log, exhaustedBoxes: [] } }),
      types: TYPES,
      language: 'es',
      readings: [cloudView(1, '4'), cloudView(2, '7'), cloudView(3, 'B')],
    };
    const lists = { reader1: [M35, M31], reader2: [M31, M35], arbiter: [M35, M31] };
    const { states, plan } = slipStates(q, { recipe: 'cloud' }, lists, policy, true, 10);
    expect(plan).toEqual({ calls: [], wakeAt: null, exhaustedBoxes: [1, 2, 3] });
    expect(states.map((s) => s.reason)).toEqual(['retries_exhausted', 'retries_exhausted', 'retries_exhausted']);
  });
});

describe('boxSources y slipSources', () => {
  it('un par RECORDED da solo RECORDED', () => {
    expect(boxSources([recorded(cloudView(1, '4')), recorded(reversed(1, '4'))])).toEqual({ sources: ['RECORDED'], models: [M35, M31] });
  });

  it('un par nano:per_box más cloud:boxes_view da ON_DEVICE e IN_CLOUD', () => {
    expect(boxSources([cloudView(1, '4'), nanoBox(1, '4')])).toEqual({ sources: ['ON_DEVICE', 'IN_CLOUD'], models: [ON_DEVICE_MODEL, M35] });
  });

  it('solo las primarias que sostienen el estado y el último árbitro', () => {
    // Tres roles primarios: el par son los dos primeros (Nano y la vista); la vista invertida y el primer árbitro no cuentan.
    const readings = [nanoBox(1, '4', 1), cloudView(1, '4', M35, 3), reversed(1, '4', 'gemini-4-hydrogen', 4), arbiter(1, '4', 5, 'gemini-3.8-flash'), arbiter(1, '4', 9, M31)];
    expect(boxSources(readings)).toEqual({ sources: ['ON_DEVICE', 'IN_CLOUD'], models: [ON_DEVICE_MODEL, M35, M31] });
    expect(boxSources([cloudView(1, '4'), reversed(1, '4'), recorded(nanoBox(1, '4', 9))])).toEqual({ sources: ['IN_CLOUD'], models: [M35, M31] });
    expect(boxSources([nanoBox(1, '4'), nanoView(1, '4')])).toEqual({ sources: ['ON_DEVICE'], models: [ON_DEVICE_MODEL] });
  });

  it('las lecturas del docente no son una fuente', () => {
    const teacher: Reading = { readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw: '4', at: 9 };
    expect(boxSources([teacher])).toEqual({ sources: [], models: [] });
  });

  it('slipSources: la unión de los casilleros, sin repetir y en el orden ON_DEVICE, IN_CLOUD, RECORDED', () => {
    const readings = [recorded(cloudView(2, '7')), recorded(reversed(2, '7')), cloudView(1, '4'), reversed(1, '4'), nanoBox(3, 'B'), nanoView(3, 'B')];
    expect(slipSources(readings)).toEqual({ sources: ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'], models: [M35, M31, ON_DEVICE_MODEL] });
  });
});

describe('readingOpen', () => {
  const q = (readings: BoxReading[], over: Partial<SlipDoc> = {}): QueueSlip => ({ id: 'TCKT0001-1', slip: slipDoc(over), types: TYPES, language: 'es', readings });
  const pair = (n: number, raw: string) => [cloudView(n, raw), reversed(n, raw)];

  it('abierta con un casillero pendiente o en disputa sin árbitro', () => {
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B')]))).toBe(true);
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C')]))).toBe(true);
  });

  it('cerrada cuando cada casillero quedó aceptado o con árbitro', () => {
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), ...pair(3, 'B')]))).toBe(false);
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C'), arbiter(3, 'B', 9, 'gemini-3.8-flash')]))).toBe(false);
  });

  // Tarea 18, enmienda del controlador: "Leer ahora en la nube" tiene que poder terminar lo que el equipo no pudo.
  const exhausted3: Partial<SlipDoc> = { attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [3] } };

  it('abierta con un casillero a revisión que otra lectura puede resolver: retries_exhausted o same_model', () => {
    const none = q([...pair(1, '4'), ...pair(2, '7')], exhausted3);
    expect(displayStates(none.slip, none.readings, none.types, policy)[2]).toMatchObject({ status: 'needs_review', reason: 'retries_exhausted' });
    expect(readingOpen(none)).toBe(true);
    const sameModel = q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'B', M35)], exhausted3);
    expect(displayStates(sameModel.slip, sameModel.readings, sameModel.types, policy)[2]).toMatchObject({ status: 'needs_review', reason: 'same_model' });
    expect(readingOpen(sameModel)).toBe(true);
  });

  it('cerrada con un casillero a revisión que otra lectura no cambia: arbiter_unconfirmed, crop_flagged, word_local o improper_fraction', () => {
    const cases: [string, QueueSlip][] = [
      ['arbiter_unconfirmed', q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C'), arbiter(3, 'D', 9, 'gemini-3.8-flash')])],
      ['crop_flagged', q([...pair(1, '4'), ...pair(2, '7'), ...pair(3, 'B')], { cropFlags: [false, false, true] })],
      ['word_local', { ...q([...pair(1, '4'), ...pair(2, '7'), nanoBox(3, 'gato'), nanoView(3, 'gato')]), types: ['integer', 'integer', 'word'] }],
      // En el conjunto B, los dos modelos de nube leyeron igual «8 1/2» como «81/2»: releer no lo arregla y gastaría cuota.
      ['improper_fraction', { ...q([...pair(1, '4'), ...pair(2, '7'), ...pair(3, '81/2')]), types: ['integer', 'integer', 'fraction'] }],
    ];
    for (const [reason, slip] of cases) {
      expect(displayStates(slip.slip, slip.readings, slip.types, policy)[2], reason).toMatchObject({ status: 'needs_review', reason });
      expect(readingOpen(slip), reason).toBe(false);
    }
  });
});
