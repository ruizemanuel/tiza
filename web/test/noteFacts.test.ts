import { describe, expect, it } from 'vitest';
import type { Diagnosis, Misconception, TicketContent } from '@tiza/shared';
import { noteFacts } from '../src/app/act/noteFacts';

/** A ticket of 4 questions with these misconceptions. */
function ticket(misconceptions: [string, string][]): TicketContent {
  return {
    topic: 'Fracciones',
    grade: '5',
    language: 'es',
    questions: [1, 2, 3, 4].map((n) => ({ n, prompt: `P${n}`, type: 'integer' as const, key: String(n), acceptEquivalentFractions: false })),
    misconceptions: misconceptions.map(([id, name]): Misconception => ({ id, name, explanation: 'e', hint: 'h' })),
    errorMap: [],
  };
}

interface QuestionSeats {
  correct?: number[];
  shown?: Record<string, number[]>; // from the map or confirmed
  suggested?: Record<string, number[]>;
}

/** A diagnosis with only what noteFacts reads: per question, who got it right and who showed each misconception. */
function diagnosis(t: TicketContent, questions: QuestionSeats[]): Diagnosis {
  return {
    submitted: [],
    missing: [],
    groups: [],
    groupOf: {},
    questions: t.questions.map((q, i) => ({
      n: q.n,
      correct: questions[i]?.correct ?? [],
      blank: [],
      illegible: [],
      unresolved: [],
      misconceptions: t.misconceptions.map(({ id }) => ({ id, seats: questions[i]?.shown?.[id] ?? [], suggestedSeats: questions[i]?.suggested?.[id] ?? [] })),
      unclassified: [],
    })),
  };
}

describe('noteFacts', () => {
  const now = ticket([
    ['m1', 'Suma partes'],
    ['m2', 'Resta al revés'],
    ['m3', 'No simplifica'],
  ]);
  const current = {
    ticket: now,
    diagnosis: diagnosis(now, [
      { correct: [7], shown: { m3: [9] } },
      { shown: { m1: [7, 3] }, correct: [9] },
      { suggested: { m2: [7, 3] }, correct: [9] },
      { correct: [9], shown: { m1: [7] } },
    ]),
  };
  const first = ticket([
    ['a', 'suma PARTES'],
    ['b', 'No simplifica'],
  ]);
  const second = ticket([
    ['x', 'Resta al revés'],
    ['y', 'Ordena mal'],
  ]);
  const previous = [
    { ticket: first, diagnosis: diagnosis(first, [{ shown: { a: [7] } }, { shown: { b: [7] } }]) },
    { ticket: second, diagnosis: diagnosis(second, [{ shown: { y: [7], x: [3] } }]) },
  ];

  it('correct and total come from the current ticket; shown lists each misconception shown now once, in the ticket order', () => {
    const facts = noteFacts(current, previous, 7);
    expect(facts.correct).toBe(1);
    expect(facts.total).toBe(4);
    // m1 in two questions counts once; m2 is a suggestion, and the student showed it too.
    expect(facts.shown).toEqual(['Suma partes', 'Resta al revés']);
  });

  it('repeated: those in shown that the same seat showed in a previous ticket, ignoring case', () => {
    // "suma PARTES" from the first ticket is "Suma partes". Seat 3 showed "Resta al revés" before, not seat 7.
    expect(noteFacts(current, previous, 7).repeated).toEqual(['Suma partes']);
    expect(noteFacts(current, previous, 3).repeated).toEqual(['Resta al revés']);
  });

  it('overcome: those shown before, which the current ticket also has and which were not shown now', () => {
    // "No simplifica" is in the current ticket and seat 7 did not show it; "Ordena mal" is not in the current ticket.
    expect(noteFacts(current, previous, 7).overcome).toEqual(['No simplifica']);
    expect(noteFacts(current, previous, 3).overcome).toEqual([]);
  });

  it('a student with no history: only what is in this ticket', () => {
    expect(noteFacts(current, previous, 9)).toEqual({ correct: 3, total: 4, shown: ['No simplifica'], repeated: [], overcome: [] });
    expect(noteFacts(current, [], 7)).toEqual({ correct: 1, total: 4, shown: ['Suma partes', 'Resta al revés'], repeated: [], overcome: [] });
  });

  it('a student who does not appear in the current ticket has no correct answers or misconceptions', () => {
    expect(noteFacts(current, previous, 20)).toEqual({ correct: 0, total: 4, shown: [], repeated: [], overcome: [] });
  });
});
