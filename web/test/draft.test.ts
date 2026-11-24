import { describe, expect, it } from 'vitest';
import { parseTicketContent } from '@tiza/shared';
import type { GenerateTicketInput, GenerateTicketOutput } from '@tiza/shared';
import { blankDraft, draftFromOutput, draftReducer } from '../src/app/tickets/draft';
import type { DraftAction, TicketDraft } from '../src/app/tickets/draft';

const input: GenerateTicketInput = { topic: 'fracciones', grade: '5.º', language: 'es', questionCount: 5 };

const output: GenerateTicketOutput = {
  questions: [
    { prompt: '¿Cuánto es 1/2 + 1/4?', type: 'fraction', answer: '3/4', acceptEquivalentFractions: true },
    { prompt: '¿Cuánto es 3 × 4?', type: 'integer', answer: '12', acceptEquivalentFractions: true },
    { prompt: '¿0,5 en porcentaje?', type: 'percent', answer: '50%', acceptEquivalentFractions: false },
    { prompt: '¿Cuál es mayor? A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', answer: 'A', acceptEquivalentFractions: false },
    { prompt: '¿Cómo se llama el número de abajo?', type: 'word', answer: 'denominador', acceptEquivalentFractions: false },
  ],
  misconceptions: [
    { id: 'm1', name: 'Suma todo', explanation: 'Suma numeradores y denominadores.', hint: 'Usá tiras de fracciones.' },
    { id: 'm2', name: 'Suma en vez de multiplicar', explanation: 'Confunde las operaciones.', hint: 'Dibujá filas.' },
  ],
  errorMap: [
    { question: 1, answer: '2/6', misconceptionId: 'm1' },
    { question: 2, answer: '7', misconceptionId: 'm2' },
    { question: 3, answer: '5%', misconceptionId: 'm1' },
    { question: 1, answer: '1/6', misconceptionId: 'm2' },
  ],
};

const generated = (): TicketDraft => draftFromOutput(output, input);
const apply = (d: TicketDraft, ...actions: DraftAction[]) => actions.reduce(draftReducer, d);
const numbers = (d: TicketDraft) => d.questions.map((q) => q.n);

describe('draftFromOutput', () => {
  it('builds the ticket content with the input, the numbered questions and the answer as key', () => {
    const d = generated();
    expect(d).toMatchObject({ topic: 'fracciones', grade: '5.º', language: 'es' });
    expect(numbers(d)).toEqual([1, 2, 3, 4, 5]);
    expect(d.questions[0]).toEqual({ n: 1, prompt: '¿Cuánto es 1/2 + 1/4?', type: 'fraction', key: '3/4', acceptEquivalentFractions: true });
    expect(d.misconceptions).toEqual(output.misconceptions);
    expect(d.errorMap).toEqual(output.errorMap);
    expect(parseTicketContent(d).ok).toBe(true);
  });
  it('fraction equivalence stays only on questions of type fraction', () => {
    expect(generated().questions.map((q) => q.acceptEquivalentFractions)).toEqual([true, false, false, false, false]);
  });
  it('does not copy extra fields', () => {
    const extra = { ...output, questions: output.questions.map((q) => ({ ...q, note: 'x' })), extra: true } as GenerateTicketOutput;
    expect(Object.keys(draftFromOutput(extra, input).questions[0]).sort()).toEqual(['acceptEquivalentFractions', 'key', 'n', 'prompt', 'type']);
  });
});

describe('blankDraft', () => {
  it.each([4, 5] as const)('has %i empty questions, an empty misconception and the empty map', (questionCount) => {
    const d = blankDraft({ ...input, questionCount });
    expect(d).toMatchObject({ topic: 'fracciones', grade: '5.º', language: 'es', errorMap: [] });
    expect(numbers(d)).toEqual(Array.from({ length: questionCount }, (_, i) => i + 1));
    expect(d.questions.every((q) => q.prompt === '' && q.key === '' && !q.acceptEquivalentFractions)).toBe(true);
    expect(d.misconceptions).toEqual([{ id: 'm1', name: '', explanation: '', hint: '' }]);
    expect(parseTicketContent(d).ok).toBe(false);
  });
});

describe('draftReducer: questions', () => {
  it('moving a question renumbers it and moves its map entries', () => {
    const d = apply(generated(), { type: 'move_question', from: 1, to: 3 });
    expect(numbers(d)).toEqual([1, 2, 3, 4, 5]);
    expect(d.questions.map((q) => q.key)).toEqual(['12', '50%', '3/4', 'A', 'denominador']);
    expect(d.errorMap).toEqual([
      { question: 3, answer: '2/6', misconceptionId: 'm1' },
      { question: 1, answer: '7', misconceptionId: 'm2' },
      { question: 2, answer: '5%', misconceptionId: 'm1' },
      { question: 3, answer: '1/6', misconceptionId: 'm2' },
    ]);
    expect(parseTicketContent(d).ok).toBe(true);
  });
  it('moving up too', () => {
    const d = apply(generated(), { type: 'move_question', from: 3, to: 2 });
    expect(d.questions.map((q) => q.key)).toEqual(['3/4', '50%', '12', 'A', 'denominador']);
    expect(d.errorMap.map((e) => e.question)).toEqual([1, 3, 2, 1]);
  });
  it('moving out of range, or to the same place, changes nothing', () => {
    const d = generated();
    for (const [from, to] of [[0, 2], [1, 6], [2, 2], [1.5, 2]]) expect(draftReducer(d, { type: 'move_question', from, to })).toBe(d);
  });
  it('deleting a question deletes its entries, renumbers the others and their entries', () => {
    const d = apply(generated(), { type: 'remove_question', n: 1 });
    expect(numbers(d)).toEqual([1, 2, 3, 4]);
    expect(d.questions.map((q) => q.key)).toEqual(['12', '50%', 'A', 'denominador']);
    expect(d.errorMap).toEqual([
      { question: 1, answer: '7', misconceptionId: 'm2' },
      { question: 2, answer: '5%', misconceptionId: 'm1' },
    ]);
  });
  it('deleting does not go below 4 questions', () => {
    const four = apply(generated(), { type: 'remove_question', n: 5 });
    expect(four.questions).toHaveLength(4);
    expect(draftReducer(four, { type: 'remove_question', n: 1 })).toBe(four);
  });
  it('adding does not go past 5 questions, and the new one goes at the end, empty and numbered', () => {
    const d = generated();
    expect(draftReducer(d, { type: 'add_question' })).toBe(d);
    const four = apply(d, { type: 'remove_question', n: 2 });
    const back = apply(four, { type: 'add_question' });
    expect(numbers(back)).toEqual([1, 2, 3, 4, 5]);
    expect(back.questions[4]).toEqual({ n: 5, prompt: '', type: 'integer', key: '', acceptEquivalentFractions: false });
  });
  it('edits a question without touching its number', () => {
    const d = apply(generated(), { type: 'edit_question', n: 2, patch: { prompt: '¿Cuánto es 4 × 3?', key: '12' } });
    expect(d.questions[1]).toEqual({ n: 2, prompt: '¿Cuánto es 4 × 3?', type: 'integer', key: '12', acceptEquivalentFractions: false });
  });
  it('equivalence holds only on fraction: changing to another type turns it off, and it is not turned on outside fraction', () => {
    const d = apply(generated(), { type: 'edit_question', n: 1, patch: { type: 'decimal' } });
    expect(d.questions[0]).toMatchObject({ type: 'decimal', acceptEquivalentFractions: false });
    const e = apply(d, { type: 'edit_question', n: 1, patch: { acceptEquivalentFractions: true } });
    expect(e.questions[0].acceptEquivalentFractions).toBe(false);
    const f = apply(e, { type: 'edit_question', n: 1, patch: { type: 'fraction', acceptEquivalentFractions: true } });
    expect(f.questions[0].acceptEquivalentFractions).toBe(true);
  });
  it('also renumbers a draft that arrived badly numbered', () => {
    const d = generated();
    const messy = { ...d, questions: d.questions.map((q) => ({ ...q, n: 9 })) };
    expect(numbers(apply(messy, { type: 'edit_question', n: 1, patch: { prompt: 'x' } }))).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('draftReducer: misconceptions', () => {
  it('deleting a misconception deletes its map entries', () => {
    const d = apply(generated(), { type: 'remove_misconception', id: 'm1' });
    expect(d.misconceptions.map((m) => m.id)).toEqual(['m2']);
    expect(d.errorMap).toEqual([
      { question: 2, answer: '7', misconceptionId: 'm2' },
      { question: 1, answer: '1/6', misconceptionId: 'm2' },
    ]);
  });
  it('moving changes the order (the priority) without touching the map', () => {
    const before = generated();
    const d = apply(before, { type: 'move_misconception', from: 2, to: 1 });
    expect(d.misconceptions.map((m) => m.id)).toEqual(['m2', 'm1']);
    expect(d.errorMap).toEqual(before.errorMap);
    expect(draftReducer(d, { type: 'move_misconception', from: 3, to: 1 })).toBe(d);
  });
  it('adding appends an empty one with an id that is not in use', () => {
    const d = apply(generated(), { type: 'remove_misconception', id: 'm1' }, { type: 'add_misconception' }, { type: 'add_misconception' });
    expect(d.misconceptions.map((m) => m.id)).toEqual(['m2', 'm1', 'm3']);
    expect(d.misconceptions[1]).toEqual({ id: 'm1', name: '', explanation: '', hint: '' });
  });
  it('edits a misconception without touching its id', () => {
    const d = apply(generated(), { type: 'edit_misconception', id: 'm2', patch: { hint: 'Dibujá filas y columnas.' } });
    expect(d.misconceptions[1]).toEqual({ ...output.misconceptions[1], hint: 'Dibujá filas y columnas.' });
  });
});

describe('draftReducer: map', () => {
  it('set_map_entry adds a new entry at the end', () => {
    const d = apply(generated(), { type: 'set_map_entry', question: 4, answer: ' B ', misconceptionId: 'm1' });
    expect(d.errorMap.at(-1)).toEqual({ question: 4, answer: 'B', misconceptionId: 'm1' });
    expect(d.errorMap).toHaveLength(5);
  });
  it('set_map_entry with the same question and answer changes the misconception in place', () => {
    const d = apply(generated(), { type: 'set_map_entry', question: 1, answer: '2/6', misconceptionId: 'm2' });
    expect(d.errorMap[0]).toEqual({ question: 1, answer: '2/6', misconceptionId: 'm2' });
    expect(d.errorMap).toHaveLength(4);
  });
  it('set_map_entry ignores a question that does not exist or an empty answer', () => {
    const d = generated();
    expect(draftReducer(d, { type: 'set_map_entry', question: 6, answer: '3', misconceptionId: 'm1' })).toBe(d);
    expect(draftReducer(d, { type: 'set_map_entry', question: 1, answer: '  ', misconceptionId: 'm1' })).toBe(d);
  });
  it('remove_map_entry deletes only that entry', () => {
    const d = apply(generated(), { type: 'remove_map_entry', question: 1, answer: '2/6' });
    expect(d.errorMap).toEqual(output.errorMap.slice(1));
  });
});
