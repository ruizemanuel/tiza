import { describe, expect, it } from 'vitest';
import type { Diagnosis, TicketContent } from '@tiza/shared';
import { classMessageInput, noteTemplateInput, planReteachInput, settledGroups } from '../src/app/act/actInputs';

const ticket: TicketContent = {
  topic: 'Fracciones',
  grade: '5.º',
  language: 'es',
  questions: [
    { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
    { n: 2, prompt: '3 × 4', type: 'integer', key: '12', acceptEquivalentFractions: false },
    { n: 3, prompt: '10 − 4', type: 'integer', key: '6', acceptEquivalentFractions: false },
    { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3', type: 'choice', key: 'A', acceptEquivalentFractions: false },
  ],
  misconceptions: [
    { id: 'm1', name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' },
    { id: 'm2', name: 'Resta al revés', explanation: 'Resta el mayor del menor.', hint: 'Recta numérica.' },
  ],
  errorMap: [],
};

/** Only the groups: the only thing these inputs read, besides how many submitted. */
const diagnosis: Diagnosis = {
  submitted: [1, 2, 3, 4, 5, 6],
  missing: [7],
  questions: [],
  groups: [
    { key: 'ready', seats: [2, 5] },
    { key: 'm:m2', seats: [1, 3, 6] },
    { key: 'close_look', seats: [4] },
    { key: 'to_review', seats: [8] },
    { key: 'not_submitted', seats: [7] },
  ],
  groupOf: {},
};

describe('settledGroups', () => {
  it('keeps the groups with a result, in their order: not those still to be read, nor those that did not submit', () => {
    expect(settledGroups(diagnosis).map((g) => g.key)).toEqual(['ready', 'm:m2', 'close_look']);
  });
});

describe('planReteachInput', () => {
  it('carries topic, grade, language, the prompts and each group with its size and its misconception: no seat number', () => {
    const input = planReteachInput(ticket, diagnosis, true);
    expect(input).toEqual({
      language: 'es',
      topic: 'Fracciones',
      grade: '5.º',
      questions: [
        { n: 1, prompt: '1/2 + 1/3' },
        { n: 2, prompt: '3 × 4' },
        { n: 3, prompt: '10 − 4' },
        { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3' },
      ],
      groups: [
        { key: 'ready', size: 2, misconception: null },
        { key: 'm:m2', size: 3, misconception: { name: 'Resta al revés', explanation: 'Resta el mayor del menor.', hint: 'Recta numérica.' } },
        { key: 'close_look', size: 1, misconception: null },
      ],
      includeNextTicket: true,
    });
    expect(planReteachInput(ticket, diagnosis, false).includeNextTicket).toBe(false);
  });
});

describe('noteTemplateInput', () => {
  it('each group gives its kind, its misconception if it has one and the number of questions', () => {
    expect(noteTemplateInput(ticket, 'ready')).toEqual({ language: 'es', groupKind: 'ready', misconception: null, total: 4 });
    expect(noteTemplateInput(ticket, 'close_look')).toEqual({ language: 'es', groupKind: 'close_look', misconception: null, total: 4 });
    expect(noteTemplateInput(ticket, 'm:m1')).toEqual({
      language: 'es',
      groupKind: 'misconception',
      misconception: { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' },
      total: 4,
    });
  });
});

describe('classMessageInput', () => {
  it('carries how many submitted out of how many and the groups with their name in the class language, their size and whether they are a misconception', () => {
    expect(classMessageInput(ticket, diagnosis, 30)).toEqual({
      language: 'es',
      topic: 'Fracciones',
      submitted: 6,
      total: 30,
      groups: [
        { label: 'Listos para avanzar', size: 2, mistake: false },
        { label: 'Resta al revés', size: 3, mistake: true },
        { label: 'Para mirar de cerca', size: 1, mistake: false },
      ],
    });
  });
  it('in English, a misconception group is also marked as a mistake of those students (task 18, F1)', () => {
    expect(classMessageInput({ ...ticket, language: 'en' }, diagnosis, 30).groups).toEqual([
      { label: 'Ready to move on', size: 2, mistake: false },
      { label: 'Resta al revés', size: 3, mistake: true },
      { label: 'Take a closer look', size: 1, mistake: false },
    ]);
  });
});
