import { describe, expect, it, vi } from 'vitest';
import { diagnose } from '@tiza/shared';
import type { BoxState, ClassifyErrorsInput, ClassifyErrorsOutput, Diagnosis, TicketContent } from '@tiza/shared';
import type { ModelClient } from '../src/ai/modelClient';
import { runTask } from '../src/ai/runTask';
import { buildClassifyInput, suggestionDocs, withoutNames } from '../src/app/results/classifyInput';
import type { SuggestionDoc } from '../src/data/schema';

/*
 * What goes out to the cloud to classify the unexpected answers, and what is stored of what comes back. Never
 * seat numbers or names; never an id that is not from the ticket.
 */

const TICKET_ID = 'TCKT0001';

const ticket: TicketContent = {
  topic: 'Repaso',
  grade: '5',
  language: 'es',
  questions: [
    { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: true },
    { n: 2, prompt: 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', key: 'A', acceptEquivalentFractions: false },
    { n: 3, prompt: '3 × 4', type: 'integer', key: '12', acceptEquivalentFractions: false },
    { n: 4, prompt: '10 − 4', type: 'integer', key: '6', acceptEquivalentFractions: false },
    { n: 5, prompt: 'Tres lados iguales: triángulo…', type: 'word', key: 'equilatero', acceptEquivalentFractions: false },
  ],
  misconceptions: [
    { id: 'm1', name: 'Suma partes', explanation: 'Suma numeradores y denominadores.', hint: 'Usá tiras.' },
    { id: 'm2', name: 'Resta al revés', explanation: 'Resta el mayor del menor.', hint: 'Contá hacia atrás.' },
  ],
  errorMap: [{ question: 1, answer: '2/5', misconceptionId: 'm1' }],
};

const box = (value: string | null, status: BoxState['status'] = 'accepted'): BoxState => ({
  status,
  value,
  blank: value === null,
  illegible: false,
  candidates: [],
  resolvedBy: status === 'reviewed' ? 'teacher' : 'consensus',
  reason: null,
});
const BLANK = box(null, 'blank');

/**
 * Seat 1: the map error in Q1 and an unexpected one in Q4. Seat 2: unexpected ones in all, with the teacher's "3 cm" in
 * Q3. Seat 3: all good (10/12 counts by equivalence). Seat 4: 14/24, equivalent to 7/12, and repeats C and 12. Seat 5:
 * 1/3.
 */
function testDiagnosis(): Diagnosis {
  const slips = [
    { seat: 1, boxes: [box('2/5'), box('C'), box('12'), box('12'), box('equilatero')] },
    { seat: 2, boxes: [box('7/12'), box('C'), box('3 cm', 'reviewed'), box('14'), box('isosceles')] },
    { seat: 3, boxes: [box('10/12'), box('A'), box('12'), box('6'), BLANK] },
    { seat: 4, boxes: [box('14/24'), box('B'), box('13'), box('12'), box('bruno')] },
    { seat: 5, boxes: [box('1/3'), BLANK, box('12'), box('6'), box('equilatero')] },
  ];
  return diagnose(ticket, [1, 2, 3, 4, 5, 6], slips, [], [], {});
}

function suggestion(question: number, answer: string, status: SuggestionDoc['status'], misconceptionId: string | null = 'm1'): SuggestionDoc {
  return {
    ticketId: TICKET_ID,
    question,
    answer,
    misconceptionId,
    newMisconception: misconceptionId ? null : { name: 'Otro', explanation: 'e', hint: 'h' },
    status,
    source: 'IN_CLOUD',
    model: 'gemini-3.5-flash-lite',
  };
}

const MISCONCEPTIONS = [
  { id: 'm1', name: 'Suma partes', explanation: 'Suma numeradores y denominadores.' },
  { id: 'm2', name: 'Resta al revés', explanation: 'Resta el mayor del menor.' },
];

const answersOf = (input: ClassifyErrorsInput | null) => input?.questions.map((q) => [q.n, q.answers]);

/** All the keys of a JSON value, at any depth. */
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf);
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([k, v]) => [k, ...keysOf(v)]);
  return [];
}

describe('buildClassifyInput', () => {
  it('the unclassified answers of each question, in diagnose order, with its prompt, its type and its key', () => {
    expect(buildClassifyInput(ticket, testDiagnosis(), [])).toEqual({
      language: 'es',
      questions: [
        { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', answers: ['1/3', '14/24'] },
        { n: 2, prompt: 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', key: 'A', answers: ['B', 'C'] },
        { n: 3, prompt: '3 × 4', type: 'integer', key: '12', answers: ['13'] },
        { n: 4, prompt: '10 − 4', type: 'integer', key: '6', answers: ['12', '14'] },
        { n: 5, prompt: 'Tres lados iguales: triángulo…', type: 'word', key: 'equilatero', answers: ['bruno', 'isosceles'] },
      ],
      misconceptions: MISCONCEPTIONS,
    });
  });

  it('without repeats: an answer from several students goes once, and a fraction equivalent to an earlier one does not go', () => {
    const input = buildClassifyInput(ticket, testDiagnosis(), []);
    for (const q of input?.questions ?? []) expect(new Set(q.answers).size).toBe(q.answers.length);
    // 7/12 is 14/24 under the equivalence of Q1: what is suggested for 14/24 also holds for 7/12.
    expect(input?.questions[0].answers).not.toContain('7/12');
  });

  it('without the correct answers or the map answers', () => {
    const input = buildClassifyInput(ticket, testDiagnosis(), []);
    const all = input?.questions.flatMap((q) => q.answers.map((a) => `${q.n}:${a}`));
    for (const known of ['1:2/5', '1:10/12', '1:5/6', '2:A', '3:12', '4:6', '5:equilatero']) expect(all).not.toContain(known);
  });

  it('without the text of a teacher that does not normalize to the type, such as "3 cm"', () => {
    const input = buildClassifyInput(ticket, testDiagnosis(), []);
    expect(testDiagnosis().questions[2].unclassified.map((u) => u.answer)).toContain('3 cm');
    expect(input?.questions[2].answers).toEqual(['13']);
    expect(JSON.stringify(input)).not.toContain('3 cm');
  });

  it('without the pairs that already have a suggestion, suggested, confirmed or rejected', () => {
    const existing = [
      suggestion(1, '1/3', 'suggested', null),
      suggestion(2, 'C', 'confirmed', 'm2'),
      suggestion(4, '14', 'rejected'),
      suggestion(5, 'isosceles', 'rejected', null),
      // The same answer in another question does not count.
      suggestion(3, 'B', 'rejected'),
    ];
    expect(answersOf(buildClassifyInput(ticket, testDiagnosis(), existing))).toEqual([
      [1, ['14/24']],
      [2, ['B']],
      [3, ['13']],
      [4, ['12']],
      [5, ['bruno']],
    ]);
    // With the equivalence of Q1, a suggestion for 7/12 already covers 14/24.
    expect(answersOf(buildClassifyInput(ticket, testDiagnosis(), [suggestion(1, '7/12', 'rejected')]))?.[0]).toEqual([1, ['1/3']]);
  });

  it('the JSON has no seat number or any field other than those of the input', () => {
    const input = buildClassifyInput(ticket, testDiagnosis(), []);
    const allowed = ['language', 'questions', 'n', 'prompt', 'type', 'key', 'answers', 'misconceptions', 'id', 'name', 'explanation'];
    expect(keysOf(input).filter((k) => !allowed.includes(k))).toEqual([]);
    expect(JSON.stringify(input)).not.toMatch(/seat/i);
  });

  it('without unexpected answers, null', () => {
    const allCorrect = diagnose(ticket, [1], [{ seat: 1, boxes: [box('5/6'), box('A'), box('12'), box('6'), box('equilatero')] }], [], [], {});
    expect(buildClassifyInput(ticket, allCorrect, [])).toBeNull();
    const onlyTeacherText = diagnose(ticket, [1], [{ seat: 1, boxes: [box('5/6'), box('A'), box('3 cm', 'reviewed'), box('6'), BLANK] }], [], [], {});
    expect(buildClassifyInput(ticket, onlyTeacherText, [])).toBeNull();
    const asked = [suggestion(1, '2/7', 'rejected')];
    const one = diagnose(ticket, [1], [{ seat: 1, boxes: [box('2/7'), box('A'), box('12'), box('6'), BLANK] }], [], [], {});
    expect(buildClassifyInput(ticket, one, asked)).toBeNull();
  });
});

describe('withoutNames', () => {
  const input = (): ClassifyErrorsInput => buildClassifyInput(ticket, testDiagnosis(), []) as ClassifyErrorsInput;

  it('leaves out the answer that contains a name from the list as a whole word; the rest stays the same', () => {
    const out = withoutNames(input(), ['Bruno', 'Ava M.']);
    expect(answersOf(out)).toEqual([
      [1, ['1/3', '14/24']],
      [2, ['B', 'C']],
      [3, ['13']],
      [4, ['12', '14']],
      [5, ['isosceles']],
    ]);
    expect(out?.misconceptions).toEqual(MISCONCEPTIONS);
    // A name inside another word does not count, nor does one shorter than 3 characters.
    expect(answersOf(withoutNames(input(), ['Isos', 'Al', 'B']))).toEqual(answersOf(input()));
  });

  it('a question without answers does not go, and with no answer at all it is null', () => {
    const named: ClassifyErrorsInput = { ...input(), questions: [{ n: 5, prompt: 'p', type: 'word', key: 'equilatero', answers: ['bruno', 'sofia'] }, input().questions[3]] };
    expect(answersOf(withoutNames(named, ['Bruno', 'Sofia']))).toEqual([[4, ['12', '14']]]);
    expect(withoutNames({ ...named, questions: [named.questions[0]] }, ['bruno', 'SOFIA'])).toBeNull();
    expect(withoutNames(null, ['Bruno'])).toBeNull();
  });

  it('uses the runTask rule: what runTask would reject stays out, and what is left goes out', async () => {
    const client: ModelClient = { initDeviceModel: async () => {}, generate: vi.fn(async () => ({ text: '{"items":[]}', source: 'IN_CLOUD' as const })) };
    const opts = { route: 'cloud', cloudModel: 'gemini-3.5-flash-lite', forbiddenTexts: ['Bruno'] } as const;
    expect(await runTask(client, 'classify_errors', input(), opts)).toMatchObject({ ok: false, failure: 'privacy_violation', detail: 'forbidden text in input.questions[4].answers[0]' });
    expect(await runTask(client, 'classify_errors', withoutNames(input(), ['Bruno']) as ClassifyErrorsInput, opts)).toMatchObject({ ok: true });
  });
});

describe('suggestionDocs', () => {
  const input: ClassifyErrorsInput = {
    language: 'es',
    questions: [
      { n: 2, prompt: 'p2', type: 'choice', key: 'A', answers: ['B', 'C'] },
      { n: 4, prompt: 'p4', type: 'integer', key: '6', answers: ['12', '14'] },
    ],
    misconceptions: MISCONCEPTIONS,
  };
  const fresh = { name: ' Cuenta mal ', explanation: 'Se saltea un número.', hint: 'Contá con los dedos.' };
  const docs = (items: ClassifyErrorsOutput['items']) => suggestionDocs(TICKET_ID, ticket, input, { items }, 'gemini-3.1-flash-lite');

  it('each classified answer, as a cloud suggestion with its model', () => {
    expect(
      docs([
        { question: 4, answer: '12', misconceptionId: 'm2', newMisconception: null },
        { question: 2, answer: 'C', misconceptionId: null, newMisconception: fresh },
      ]),
    ).toEqual([
      { ticketId: TICKET_ID, question: 4, answer: '12', misconceptionId: 'm2', newMisconception: null, status: 'suggested', source: 'IN_CLOUD', model: 'gemini-3.1-flash-lite' },
      {
        ticketId: TICKET_ID,
        question: 2,
        answer: 'C',
        misconceptionId: null,
        newMisconception: { name: 'Cuenta mal', explanation: 'Se saltea un número.', hint: 'Contá con los dedos.' },
        status: 'suggested',
        source: 'IN_CLOUD',
        model: 'gemini-3.1-flash-lite',
      },
    ]);
  });

  it('discards a pair that was not in the input', () => {
    expect(
      docs([
        { question: 3, answer: '13', misconceptionId: 'm1', newMisconception: null },
        { question: 4, answer: 'C', misconceptionId: 'm1', newMisconception: null },
        { question: 4, answer: ' 12', misconceptionId: 'm1', newMisconception: null },
      ]),
    ).toEqual([]);
  });

  it('an id that is not from the ticket counts as null: the new misconception is kept, or it is discarded if there is none', () => {
    const out = docs([
      { question: 4, answer: '12', misconceptionId: 'm9', newMisconception: fresh },
      { question: 4, answer: '14', misconceptionId: 'm9', newMisconception: null },
      { question: 2, answer: 'B', misconceptionId: '', newMisconception: null },
    ]);
    expect(out.map((d) => [d.answer, d.misconceptionId, d.newMisconception?.name])).toEqual([['12', null, 'Cuenta mal']]);
  });

  it('with an id from the ticket, the new misconception is not saved; a new misconception with an empty text is not valid', () => {
    const out = docs([
      { question: 4, answer: '12', misconceptionId: 'm1', newMisconception: fresh },
      { question: 4, answer: '14', misconceptionId: null, newMisconception: { ...fresh, hint: '  ' } },
      { question: 2, answer: 'B', misconceptionId: null, newMisconception: { ...fresh, name: '' } },
    ]);
    expect(out.map((d) => [d.answer, d.misconceptionId, d.newMisconception])).toEqual([['12', 'm1', null]]);
  });

  it('an answer counts once: the first one that can be saved', () => {
    const out = docs([
      { question: 4, answer: '12', misconceptionId: 'm9', newMisconception: null },
      { question: 4, answer: '12', misconceptionId: 'm2', newMisconception: null },
      { question: 4, answer: '12', misconceptionId: 'm1', newMisconception: null },
    ]);
    expect(out.map((d) => [d.answer, d.misconceptionId])).toEqual([['12', 'm2']]);
  });
});
