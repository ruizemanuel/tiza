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

/** Solo los grupos: lo único que leen estas entradas, además de cuántos entregaron. */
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
  it('deja los grupos con un resultado, en su orden: sin los que falta leer ni los que no entregaron', () => {
    expect(settledGroups(diagnosis).map((g) => g.key)).toEqual(['ready', 'm:m2', 'close_look']);
  });
});

describe('planReteachInput', () => {
  it('lleva tema, grado, idioma, los enunciados y cada grupo con su tamaño y su error: ningún número de lista', () => {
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
  it('cada grupo da su clase, su error si tiene uno y la cantidad de preguntas', () => {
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
  it('lleva cuántos entregaron de cuántos y los grupos con su nombre en el idioma del curso, su tamaño y si son un error', () => {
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
  it('en inglés, el grupo de un error también va marcado como un error de esos alumnos (tarea 18, F1)', () => {
    expect(classMessageInput({ ...ticket, language: 'en' }, diagnosis, 30).groups).toEqual([
      { label: 'Ready to move on', size: 2, mistake: false },
      { label: 'Resta al revés', size: 3, mistake: true },
      { label: 'Take a closer look', size: 1, mistake: false },
    ]);
  });
});
