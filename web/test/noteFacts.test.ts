import { describe, expect, it } from 'vitest';
import type { Diagnosis, Misconception, TicketContent } from '@tiza/shared';
import { noteFacts } from '../src/app/act/noteFacts';

/** Un ticket de 4 preguntas con estos errores conceptuales. */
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
  shown?: Record<string, number[]>; // del mapa o confirmados
  suggested?: Record<string, number[]>;
}

/** Un diagnóstico con solo lo que lee noteFacts: por pregunta, quién acertó y quién mostró cada error. */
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

  it('correct y total salen del ticket actual; shown lista cada error mostrado ahora una vez, en el orden del ticket', () => {
    const facts = noteFacts(current, previous, 7);
    expect(facts.correct).toBe(1);
    expect(facts.total).toBe(4);
    // m1 en dos preguntas cuenta una vez; m2 es una sugerencia, y también lo mostró.
    expect(facts.shown).toEqual(['Suma partes', 'Resta al revés']);
  });

  it('repeated: los de shown que el mismo número mostró en un ticket anterior, sin distinguir mayúsculas', () => {
    // "suma PARTES" del primer ticket es "Suma partes". "Resta al revés" lo mostró el 3 antes, no el 7.
    expect(noteFacts(current, previous, 7).repeated).toEqual(['Suma partes']);
    expect(noteFacts(current, previous, 3).repeated).toEqual(['Resta al revés']);
  });

  it('overcome: los que mostró antes, que el ticket actual también tiene y que ahora no mostró', () => {
    // "No simplifica" está en el ticket actual y el 7 no lo mostró; "Ordena mal" no está en el ticket actual.
    expect(noteFacts(current, previous, 7).overcome).toEqual(['No simplifica']);
    expect(noteFacts(current, previous, 3).overcome).toEqual([]);
  });

  it('un alumno sin historial: solo lo de este ticket', () => {
    expect(noteFacts(current, previous, 9)).toEqual({ correct: 3, total: 4, shown: ['No simplifica'], repeated: [], overcome: [] });
    expect(noteFacts(current, [], 7)).toEqual({ correct: 1, total: 4, shown: ['Suma partes', 'Resta al revés'], repeated: [], overcome: [] });
  });

  it('un alumno que no aparece en el ticket actual no tiene aciertos ni errores', () => {
    expect(noteFacts(current, previous, 20)).toEqual({ correct: 0, total: 4, shown: [], repeated: [], overcome: [] });
  });
});
