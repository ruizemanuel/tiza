// shared/test/summarize.test.ts
import { expect, it } from 'vitest';
import { resolveBox, summarizeRun, type AnswerType, type EvalRow, type Reading } from '../src/index';

const rd = (readerId: 'nano:per_box' | 'nano:boxes_view', raw: string, at: number): Reading =>
  ({ readerId, kind: readerId === 'nano:per_box' ? 'per_box' : 'boxes_view', source: 'ON_DEVICE', model: 'gemini-nano', raw, ms: 100, at });
const row = (boxId: string, expected: string, a: string, b: string): EvalRow => {
  const readings = [rd('nano:per_box', a, 1), rd('nano:boxes_view', b, 2)];
  return { sheet: 's1', boxId, type: 'integer', expected, readings, state: resolveBox('integer', readings, { arbiterAutoAccept: true }) };
};

it('counts accepted, disputes and silent errors', () => {
  const s = summarizeRun([row('B01', '7', '7', '7'), row('B02', '48', '49', '48'), row('B03', '12', '72', '72'), row('B04', '9', '', '')],
    { acceptEquivalentFractions: false });
  expect(s.n).toBe(4);
  expect(s.autoAccepted).toBe(3);
  expect(s.autoAcceptRate).toBe(0.75);
  expect(s.byStatus.disputed).toBe(1);
  expect(s.silentErrors).toEqual([
    { sheet: 's1', boxId: 'B03', expected: '12', got: '72' },
    { sheet: 's1', boxId: 'B04', expected: '9', got: null },
  ]);
  expect(s.sharedWrongValues).toBe(2);
  expect(s.perReader['nano:per_box|gemini-nano']).toEqual({ n: 4, correct: 1, avgMs: 100 });
});

it('compares canonicals, accepts the expected blank and counts a wrong tiebreak', () => {
  const arbiter = (raw: string): Reading =>
    ({ readerId: 'cloud:arbiter', kind: 'arbiter', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw, ms: 300, at: 3 });
  const box = (boxId: string, type: AnswerType, expected: string, readings: Reading[]): EvalRow =>
    ({ sheet: 's2', boxId, type, expected, readings, state: resolveBox(type, readings, { arbiterAutoAccept: true }) });
  const pair = (a: string, b: string) => [rd('nano:per_box', a, 1), rd('nano:boxes_view', b, 2)];
  const s = summarizeRun([
    box('B09', 'decimal', '0,5', pair('0.5', '0,50')),
    box('B10', 'integer', '', pair('', ' ')),
    box('B12', 'choice', 'A', [...pair('A', 'B'), arbiter('B')]),
    box('B06', 'fraction', '3/4', pair('6/8', '6/8')),
  ], { acceptEquivalentFractions: true });
  expect(s.byStatus).toMatchObject({ accepted: 2, blank: 1, arbitrated: 1, disputed: 0, pending: 0 });
  expect(s.silentErrors).toEqual([{ sheet: 's2', boxId: 'B12', expected: 'A', got: 'B' }]);
  expect(s.sharedWrongValues).toBe(0);
  expect(s.perReader['nano:per_box|gemini-nano']).toEqual({ n: 4, correct: 4, avgMs: 100 });
  expect(s.perReader['cloud:arbiter|gemini-3.5-flash-lite']).toEqual({ n: 1, correct: 0, avgMs: 300 });
});

it('separates each reader by role and model, and counts the shared value of the allowed pair', () => {
  const cloud = (readerId: 'cloud:boxes_view' | 'cloud:boxes_view_reversed', model: string, raw: string, at: number): Reading =>
    ({ readerId, kind: 'boxes_view', source: 'IN_CLOUD', model, raw, ms: 200, at });
  // c 48 and d 49 with the same model; d 48 with another model completes the pair: c and the second d, both with 48.
  const readings = [
    cloud('cloud:boxes_view', 'gemini-3.5-flash-lite', '48', 1),
    cloud('cloud:boxes_view_reversed', 'gemini-3.5-flash-lite', '49', 2),
    cloud('cloud:boxes_view_reversed', 'gemini-3.1-flash-lite', '48', 3),
  ];
  const state = resolveBox('integer', readings, { arbiterAutoAccept: true });
  const s = summarizeRun([{ sheet: 's3', boxId: 'B01', type: 'integer', expected: '47', readings, state }], { acceptEquivalentFractions: false });
  expect(state).toMatchObject({ status: 'accepted', value: '48' });
  expect(s.perReader).toEqual({
    'cloud:boxes_view|gemini-3.5-flash-lite': { n: 1, correct: 0, avgMs: 200 },
    'cloud:boxes_view_reversed|gemini-3.5-flash-lite': { n: 1, correct: 0, avgMs: 200 },
    'cloud:boxes_view_reversed|gemini-3.1-flash-lite': { n: 1, correct: 0, avgMs: 200 },
  });
  expect(s.sharedWrongValues).toBe(1);
  expect(s.silentErrors).toEqual([{ sheet: 's3', boxId: 'B01', expected: '47', got: '48' }]);
});
