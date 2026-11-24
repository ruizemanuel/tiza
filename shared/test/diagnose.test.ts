// shared/test/diagnose.test.ts
import { describe, expect, it } from 'vitest';
import vectors from '../vectors/diagnosis.json';
import {
  classifyAnswer,
  diagnose,
  type BoxState,
  type BoxStatus,
  type Classification,
  type ErrorMapEntry,
  type GroupKey,
  type Question,
  type SlipResult,
  type TicketContent,
} from '../src/index';

/** A complete box from the fields the diagnosis uses. */
function box(b: { status: string; value: string | null; blank: boolean; illegible: boolean }): BoxState {
  return { candidates: [], resolvedBy: null, reason: null, ...b, status: b.status as BoxStatus };
}

/** Freezes the object and everything that hangs from it: if the function modifies it, it throws. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}

describe('diagnose', () => {
  it.each(vectors)('$name', (v) => {
    const slips: SlipResult[] = v.slips.map((s) => ({ seat: s.seat, boxes: s.boxes.map(box) }));
    const d = diagnose(
      deepFreeze(v.ticket as TicketContent),
      deepFreeze(v.seats),
      deepFreeze(slips),
      deepFreeze(v.confirmed as Classification[]),
      deepFreeze(v.suggested as Classification[]),
      deepFreeze(v.overrides as Record<number, GroupKey>),
    );
    expect({ submitted: d.submitted, missing: d.missing, questions: d.questions, groups: d.groups }).toEqual(v.expect);
    // groupOf says the same as groups, for all the students and nobody else.
    expect(d.groupOf).toEqual(Object.fromEntries(v.expect.groups.flatMap((g) => g.seats.map((s) => [s, g.key]))));
  });
});

const P1: Question = { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: false };
const P1eq: Question = { ...P1, acceptEquivalentFractions: true };
const INT: Question = { n: 2, prompt: 'Lado de un cuadrado de perímetro 12 cm', type: 'integer', key: '3', acceptEquivalentFractions: false };
const MAP: ErrorMapEntry[] = [
  { question: 1, answer: '2/5', misconceptionId: 'm1' },
  { question: 1, answer: '10/12', misconceptionId: 'm2' },
  { question: 2, answer: '4', misconceptionId: 'm1' },
];
const accepted = (value: string) => box({ status: 'accepted', value, blank: false, illegible: false });
const classify = (q: Question, b: BoxState, confirmed: Classification[] = [], suggested: Classification[] = []) =>
  classifyAnswer(q, b, MAP, confirmed, suggested);

describe('classifyAnswer', () => {
  it.each(['pending', 'disputed', 'needs_review', 'otro'])('1. state %s: unresolved, even if it carries a value', (status) => {
    expect(classify(P1, box({ status, value: '5/6', blank: false, illegible: false }))).toEqual({ kind: 'unresolved' });
  });
  it('1. an unresolved state beats the blank and illegible marks', () => {
    expect(classify(P1, box({ status: 'needs_review', value: null, blank: true, illegible: true }))).toEqual({ kind: 'unresolved' });
  });
  it.each(['accepted', 'blank', 'arbitrated', 'reviewed'])('2. state %s: the marks rule, illegible before blank', (status) => {
    expect(classify(P1, box({ status, value: null, blank: false, illegible: true }))).toEqual({ kind: 'illegible' });
    expect(classify(P1, box({ status, value: null, blank: true, illegible: true }))).toEqual({ kind: 'illegible' });
    expect(classify(P1, box({ status, value: null, blank: true, illegible: false }))).toEqual({ kind: 'blank' });
  });
  it('2. without a mark and without a value (an odd document) counts as blank', () => {
    expect(classify(P1, box({ status: 'blank', value: null, blank: false, illegible: false }))).toEqual({ kind: 'blank' });
    expect(classify(P1, box({ status: 'accepted', value: '  ', blank: false, illegible: false }))).toEqual({ kind: 'blank' });
  });
  it('3. a value that does not normalize to the type: unclassified with the text as it is', () => {
    const teacher = (value: string) => box({ status: 'reviewed', value, blank: false, illegible: false });
    expect(classify(INT, teacher('3 cm'))).toEqual({ kind: 'unclassified', answer: '3 cm' });
    expect(classify(INT, teacher(' tres  cm '))).toEqual({ kind: 'unclassified', answer: ' tres  cm ' });
    expect(classify(P1, teacher('5/6 o 1/2'))).toEqual({ kind: 'unclassified', answer: '5/6 o 1/2' });
  });
  it('4. matches the key: correct; 10/12 only with the equivalence on', () => {
    expect(classify(P1, accepted('5/6'))).toEqual({ kind: 'correct' });
    expect(classify(INT, box({ status: 'reviewed', value: '3', blank: false, illegible: false }))).toEqual({ kind: 'correct' });
    expect(classify(P1eq, accepted('10/12'))).toEqual({ kind: 'correct' });
    expect(classify(P1, accepted('10/12'))).not.toEqual({ kind: 'correct' });
  });
  it('4. compares the canonical of the value', () => {
    expect(classify(P1, accepted(' 05 / 6 '))).toEqual({ kind: 'correct' });
  });
  it('5. an entry of the map of that question: firm misconception', () => {
    expect(classify(P1, accepted('2/5'))).toEqual({ kind: 'misconception', id: 'm1', suggested: false });
    expect(classify(P1, accepted('10/12'))).toEqual({ kind: 'misconception', id: 'm2', suggested: false });
    expect(classify(INT, accepted('4'))).toEqual({ kind: 'misconception', id: 'm1', suggested: false });
  });
  it('5. with the equivalence of the question: 4/10 matches 2/5 only if it is on', () => {
    expect(classify(P1eq, accepted('4/10'))).toEqual({ kind: 'misconception', id: 'm1', suggested: false });
    expect(classify(P1, accepted('4/10'))).toEqual({ kind: 'unclassified', answer: '4/10' });
  });
  it('5. the map of another question does not count, and the first entry wins', () => {
    expect(classify({ ...P1, n: 3 }, accepted('2/5'))).toEqual({ kind: 'unclassified', answer: '2/5' });
    const twice: ErrorMapEntry[] = [
      { question: 1, answer: '3/5', misconceptionId: 'm2' },
      { question: 1, answer: '3/5', misconceptionId: 'm1' },
    ];
    expect(classifyAnswer(P1, accepted('3/5'), twice, [], [])).toEqual({ kind: 'misconception', id: 'm2', suggested: false });
  });
  it('5. the map beats the classifications', () => {
    const c: Classification[] = [{ question: 1, answer: '2/5', misconceptionId: 'm2' }];
    expect(classify(P1, accepted('2/5'), c, c)).toEqual({ kind: 'misconception', id: 'm1', suggested: false });
  });
  it('6. a confirmed one: firm; a suggested one: suggested; the confirmed one wins', () => {
    const toM2: Classification[] = [{ question: 1, answer: '3/5', misconceptionId: 'm2' }];
    const toM1: Classification[] = [{ question: 1, answer: '3/5', misconceptionId: 'm1' }];
    expect(classify(P1, accepted('3/5'), toM2, [])).toEqual({ kind: 'misconception', id: 'm2', suggested: false });
    expect(classify(P1, accepted('3/5'), [], toM1)).toEqual({ kind: 'misconception', id: 'm1', suggested: true });
    expect(classify(P1, accepted('3/5'), toM2, toM1)).toEqual({ kind: 'misconception', id: 'm2', suggested: false });
  });
  it('6. the classifications of another question do not count; the first wins; they use the equivalence', () => {
    const other: Classification[] = [{ question: 2, answer: '3/5', misconceptionId: 'm2' }];
    expect(classify(P1, accepted('3/5'), other, other)).toEqual({ kind: 'unclassified', answer: '3/5' });
    const two: Classification[] = [
      { question: 1, answer: '3/5', misconceptionId: 'm2' },
      { question: 1, answer: '3/5', misconceptionId: 'm1' },
    ];
    expect(classify(P1, accepted('3/5'), [], two)).toEqual({ kind: 'misconception', id: 'm2', suggested: true });
    expect(classify(P1eq, accepted('6/10'), two, [])).toEqual({ kind: 'misconception', id: 'm2', suggested: false });
  });
  it('7. otherwise: unclassified with the canonical', () => {
    expect(classify(P1, accepted('3/4'))).toEqual({ kind: 'unclassified', answer: '3/4' });
    expect(classify(P1, accepted(' 03 / 4'))).toEqual({ kind: 'unclassified', answer: '3/4' });
    expect(classify({ ...P1, type: 'decimal', key: '0.5' }, accepted('0,50'))).toEqual({ kind: 'correct' });
    expect(classify({ ...P1, type: 'decimal', key: '0.5' }, accepted('0,70'))).toEqual({ kind: 'unclassified', answer: '0.7' });
  });
});

describe('diagnose outside the vectors', () => {
  const ticket = vectors[0].ticket as TicketContent; // P1 and P2, the spec's map
  const right = [accepted('5/6'), accepted('1/2')];

  it('a slip of a seat number that is not in seats counts as handed in', () => {
    const d = diagnose(ticket, [1], [{ seat: 1, boxes: right }, { seat: 7, boxes: right }], [], [], {});
    expect(d.submitted).toEqual([1, 7]);
    expect(d.missing).toEqual([]);
    expect(d.groups).toEqual([{ key: 'ready', seats: [1, 7] }]);
  });
  it('if two slips of the same student arrive, the first one counts', () => {
    const d = diagnose(ticket, [1], [{ seat: 1, boxes: right }, { seat: 1, boxes: [accepted('2/5'), accepted('1/2')] }], [], [], {});
    expect(d.submitted).toEqual([1]);
    expect(d.questions[0].correct).toEqual([1]);
    expect(d.groupOf).toEqual({ 1: 'ready' });
  });
  it('repeated seat numbers in seats appear only once', () => {
    const d = diagnose(ticket, [3, 1, 3, 2], [{ seat: 2, boxes: right }], [], [], {});
    expect(d.missing).toEqual([1, 3]);
    expect(d.groups).toEqual([
      { key: 'ready', seats: [2] },
      { key: 'not_submitted', seats: [1, 3] },
    ]);
  });
  it('a map entry with an id that is not in the ticket is ignored', () => {
    const odd: TicketContent = { ...ticket, errorMap: [{ question: 1, answer: '3/5', misconceptionId: 'zzz' }, ...ticket.errorMap] };
    const d = diagnose(odd, [1], [{ seat: 1, boxes: [accepted('3/5'), accepted('1/2')] }], [], [], {});
    expect(d.questions[0].unclassified).toEqual([{ answer: '3/5', seats: [1] }]);
    expect(d.groupOf).toEqual({ 1: 'close_look' });
  });
  it('a move with an odd key is ignored, and a move does not change the per-question diagnosis', () => {
    const overrides = { 1: 'm:', 2: 'M:m1', 3: 'm:m1' } as unknown as Record<number, GroupKey>;
    const d = diagnose(ticket, [1, 2, 3], [1, 2, 3].map((seat) => ({ seat, boxes: right })), [], [], overrides);
    expect(d.groups).toEqual([
      { key: 'ready', seats: [1, 2] },
      { key: 'm:m1', seats: [3] },
    ]);
    expect(d.questions[0].correct).toEqual([1, 2, 3]);
  });
  it('never throws with a null or absent box: it counts as unresolved', () => {
    const holed: BoxState[] = [];
    holed[1] = accepted('1/2'); // box 0 is not there
    const slips = [
      { seat: 1, boxes: [null, accepted('1/2')] },
      { seat: 2, boxes: [accepted('5/6'), undefined] },
      { seat: 3, boxes: holed },
    ] as unknown as SlipResult[];
    const d = diagnose(ticket, [1, 2, 3], slips, [], [], {});
    expect(d.questions.map((q) => q.unresolved)).toEqual([[1, 3], [2]]);
    expect(d.questions.map((q) => q.correct)).toEqual([[2], [1, 3]]);
    expect(d.groupOf).toEqual({ 1: 'to_review', 2: 'to_review', 3: 'to_review' });
  });
  it.each([null, undefined])('never throws with overrides %s: counts as {}', (overrides) => {
    const d = diagnose(ticket, [1, 2], [{ seat: 1, boxes: right }], [], [], overrides as never);
    expect(d.groupOf).toEqual({ 1: 'ready', 2: 'not_submitted' });
  });
  it('never throws with a slip without boxes: all unresolved', () => {
    const d = diagnose(ticket, [1], [{ seat: 1, boxes: [] }], [], [], {});
    expect(d.questions.map((q) => q.unresolved)).toEqual([[1], [1]]);
    expect(d.groupOf).toEqual({ 1: 'to_review' });
  });
  it('without students: all empty, with all the mistakes of the ticket in each question', () => {
    const d = diagnose(ticket, [], [], [], [], {});
    expect(d).toEqual({
      submitted: [],
      missing: [],
      questions: [1, 2].map((n) => ({
        n,
        correct: [],
        blank: [],
        illegible: [],
        unresolved: [],
        misconceptions: [
          { id: 'm1', seats: [], suggestedSeats: [] },
          { id: 'm2', seats: [], suggestedSeats: [] },
        ],
        unclassified: [],
      })),
      groups: [],
      groupOf: {},
    });
  });
});
