// shared/test/summarize.test.ts
import { expect, it } from 'vitest';
import { resolveBox, summarizeRun, type AnswerType, type EvalRow, type Reading } from '../src/index';

const rd = (readerId: string, raw: string, at: number): Reading =>
  ({ readerId, kind: readerId.endsWith('per_box') ? 'per_box' : 'boxes_view', source: 'ON_DEVICE', raw, ms: 100, at });
const row = (boxId: string, expected: string, a: string, b: string): EvalRow => {
  const readings = [rd('nano:per_box', a, 1), rd('nano:boxes_view', b, 2)];
  return { sheet: 's1', boxId, type: 'integer', expected, readings, state: resolveBox('integer', readings, { arbiterAutoAccept: true }) };
};

it('cuenta aceptados, disputas y errores silenciosos', () => {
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
  expect(s.perReader['nano:per_box']).toEqual({ n: 4, correct: 1, avgMs: 100 });
});

it('compara canónicos, acepta el blanco esperado y cuenta un desempate equivocado', () => {
  const arbiter = (raw: string): Reading =>
    ({ readerId: 'cloud:m:arbiter', kind: 'arbiter', source: 'IN_CLOUD', raw, ms: 300, at: 3 });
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
  expect(s.perReader['nano:per_box']).toEqual({ n: 4, correct: 4, avgMs: 100 });
  expect(s.perReader['cloud:m:arbiter']).toEqual({ n: 1, correct: 0, avgMs: 300 });
});
