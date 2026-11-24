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

  it('pending with same_model: pending, retrying', () => {
    expect(displayStatus(state('pending', 'same_model'), {})).toBe('pending_retrying');
  });

  it('pending with a registry key with failures and not exhausted: pending, retrying', () => {
    expect(displayStatus(state('pending'), failing)).toBe('pending_retrying');
  });

  it('another pending: pending', () => {
    expect(displayStatus(state('pending'), {})).toBe('pending');
    expect(displayStatus(state('pending'), { 'cloud:boxes_view': attempts() })).toBe('pending');
    expect(displayStatus(state('pending'), { 'cloud:boxes_view': attempts({ failures: 4, count: 4, exhausted: true, lastFailure: 'model_error' }) })).toBe('pending');
  });
});

describe('displayStates', () => {
  it('uses the saved exhaustedBoxes: an exhausted box comes out needs_review even if the viewer has no recipe', () => {
    const slip = slipDoc({ attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [2] } });
    const states = displayStates(slip, [cloudView(1, '4'), cloudView(2, '7'), cloudView(3, 'B')], TYPES, policy);
    expect(states.map((s) => [s.status, s.reason])).toEqual([
      ['pending', null],
      ['needs_review', 'retries_exhausted'],
      ['pending', null],
    ]);
  });

  it('discards the exhaustedBoxes of another capture', () => {
    const slip = slipDoc({ attempts: { captureId: 'cap-0', log: {}, exhaustedBoxes: [1, 2, 3] } });
    expect(displayStates(slip, [], TYPES, policy).map((s) => s.status)).toEqual(['pending', 'pending', 'pending']);
  });

  it('a crop with a printed edge goes to review', () => {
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
  it('passes the exhausted boxes of the plan to resolveBox', () => {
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
  it('a RECORDED pair gives only RECORDED', () => {
    expect(boxSources([recorded(cloudView(1, '4')), recorded(reversed(1, '4'))])).toEqual({ sources: ['RECORDED'], models: [M35, M31] });
  });

  it('a nano:per_box plus cloud:boxes_view pair gives ON_DEVICE and IN_CLOUD', () => {
    expect(boxSources([cloudView(1, '4'), nanoBox(1, '4')])).toEqual({ sources: ['ON_DEVICE', 'IN_CLOUD'], models: [ON_DEVICE_MODEL, M35] });
  });

  it('only the primary ones that hold the state and the last arbiter', () => {
    // Three primary roles: the pair is the first two (Nano and the view); the reversed view and the first arbiter do
    // not count.
    const readings = [nanoBox(1, '4', 1), cloudView(1, '4', M35, 3), reversed(1, '4', 'gemini-4-hydrogen', 4), arbiter(1, '4', 5, 'gemini-3.8-flash'), arbiter(1, '4', 9, M31)];
    expect(boxSources(readings)).toEqual({ sources: ['ON_DEVICE', 'IN_CLOUD'], models: [ON_DEVICE_MODEL, M35, M31] });
    expect(boxSources([cloudView(1, '4'), reversed(1, '4'), recorded(nanoBox(1, '4', 9))])).toEqual({ sources: ['IN_CLOUD'], models: [M35, M31] });
    expect(boxSources([nanoBox(1, '4'), nanoView(1, '4')])).toEqual({ sources: ['ON_DEVICE'], models: [ON_DEVICE_MODEL] });
  });

  it('readings by the teacher are not a source', () => {
    const teacher: Reading = { readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw: '4', at: 9 };
    expect(boxSources([teacher])).toEqual({ sources: [], models: [] });
  });

  it('slipSources: the union of the boxes, without repeats and in the order ON_DEVICE, IN_CLOUD, RECORDED', () => {
    const readings = [recorded(cloudView(2, '7')), recorded(reversed(2, '7')), cloudView(1, '4'), reversed(1, '4'), nanoBox(3, 'B'), nanoView(3, 'B')];
    expect(slipSources(readings)).toEqual({ sources: ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'], models: [M35, M31, ON_DEVICE_MODEL] });
  });
});

describe('readingOpen', () => {
  const q = (readings: BoxReading[], over: Partial<SlipDoc> = {}): QueueSlip => ({ id: 'TCKT0001-1', slip: slipDoc(over), types: TYPES, language: 'es', readings });
  const pair = (n: number, raw: string) => [cloudView(n, raw), reversed(n, raw)];

  it('open with a pending box or a disputed one with no arbiter', () => {
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B')]))).toBe(true);
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C')]))).toBe(true);
  });

  it('closed when every box ended up accepted or with an arbiter', () => {
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), ...pair(3, 'B')]))).toBe(false);
    expect(readingOpen(q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C'), arbiter(3, 'B', 9, 'gemini-3.8-flash')]))).toBe(false);
  });

  // Task 18, controller amendment: "Read now in the cloud" has to be able to finish what the device could not.
  const exhausted3: Partial<SlipDoc> = { attempts: { captureId: 'cap-1', log: {}, exhaustedBoxes: [3] } };

  it('open with a box to review that another reading can resolve: retries_exhausted or same_model', () => {
    const none = q([...pair(1, '4'), ...pair(2, '7')], exhausted3);
    expect(displayStates(none.slip, none.readings, none.types, policy)[2]).toMatchObject({ status: 'needs_review', reason: 'retries_exhausted' });
    expect(readingOpen(none)).toBe(true);
    const sameModel = q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'B', M35)], exhausted3);
    expect(displayStates(sameModel.slip, sameModel.readings, sameModel.types, policy)[2]).toMatchObject({ status: 'needs_review', reason: 'same_model' });
    expect(readingOpen(sameModel)).toBe(true);
  });

  it('closed with a box to review that another reading does not change: arbiter_unconfirmed, crop_flagged, word_local or improper_fraction', () => {
    const cases: [string, QueueSlip][] = [
      ['arbiter_unconfirmed', q([...pair(1, '4'), ...pair(2, '7'), cloudView(3, 'B'), reversed(3, 'C'), arbiter(3, 'D', 9, 'gemini-3.8-flash')])],
      ['crop_flagged', q([...pair(1, '4'), ...pair(2, '7'), ...pair(3, 'B')], { cropFlags: [false, false, true] })],
      ['word_local', { ...q([...pair(1, '4'), ...pair(2, '7'), nanoBox(3, 'gato'), nanoView(3, 'gato')]), types: ['integer', 'integer', 'word'] }],
      // In set B, both cloud models read "8 1/2" the same way as "81/2": rereading does not fix it and would spend
      // quota.
      ['improper_fraction', { ...q([...pair(1, '4'), ...pair(2, '7'), ...pair(3, '81/2')]), types: ['integer', 'integer', 'fraction'] }],
    ];
    for (const [reason, slip] of cases) {
      expect(displayStates(slip.slip, slip.readings, slip.types, policy)[2], reason).toMatchObject({ status: 'needs_review', reason });
      expect(readingOpen(slip), reason).toBe(false);
    }
  });
});
