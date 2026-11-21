import { describe, expect, it } from 'vitest';
import { ANSWER_TYPES, RouteNotAllowedError, TASKS, assertRouteAllowed } from '../src/index';
import type { ClassifyErrorsInput, GenerateTicketInput } from '../src/index';

it('la pista de tipo aparece y no quedan marcadores sin reemplazar', () => {
  const t = TASKS.read_box.userText({ type: 'fraction', language: 'es' });
  expect(t).toContain('numerator/denominator');
  expect(t).not.toMatch(/[{}]/);
  expect(TASKS.read_box.userText({ type: 'word', language: 'es' })).toContain('Spanish');
});
it('la vista de casilleros numera de izquierda a derecha', () => {
  const t = TASKS.read_boxes_view.userText({ language: 'es', boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'choice' }] });
  expect(t).toContain('2 answer boxes');
  expect(t).toContain('Box 1 is the leftmost. Number the boxes from 1 to 2.');
  expect(t).toContain('Box 1: The box contains a whole number');
  expect(t).toContain('Box 2: The box contains one capital letter');
});
it('el esquema de la vista solo admite los casilleros 1..n', () => {
  const boxes = [{ n: 1, type: 'integer' as const }, { n: 2, type: 'integer' as const }, { n: 3, type: 'word' as const }];
  expect(JSON.stringify(TASKS.read_boxes_view.schema({ language: 'es', boxes }))).toContain('"enum":[1,2,3]');
});
it('choice restringe el esquema', () => {
  expect(JSON.stringify(TASKS.read_box.schema({ type: 'choice', language: 'es' }))).toContain('"enum":["A","B","C","D",""]');
});
it('ninguna tarea de lectura es individual y el árbitro solo va a la nube', () => {
  expect([TASKS.read_box, TASKS.read_boxes_view, TASKS.arbitrate_box].every((t) => t.privacy === 'imagen_anonima')).toBe(true);
  expect(() => assertRouteAllowed(TASKS.arbitrate_box, 'on_device')).toThrow(RouteNotAllowedError);
});
it('ninguna tarea del registro es individual', () => {
  expect(Object.values(TASKS).some((t) => t.privacy === 'individual')).toBe(false);
});
it('una tarea individual nunca va a la nube', () => {
  expect(() => assertRouteAllowed({ privacy: 'individual', allowedRoutes: ['on_device', 'cloud'] }, 'cloud')).toThrow(RouteNotAllowedError);
});
it.each([{}, { text: null }, { text: 48 }, { answer: '48' }])('read_box y arbitrate_box rechazan la forma %j', (json) => {
  expect(TASKS.read_box.parseOutput(json)).toBeNull();
  expect(TASKS.arbitrate_box.parseOutput(json)).toBeNull();
});
it('read_box y arbitrate_box aceptan text cadena, con claves de más', () => {
  const json = { text: '48', note: 'x' };
  expect(TASKS.read_box.parseOutput(json)).toBe(json);
  expect(TASKS.arbitrate_box.parseOutput(json)).toBe(json);
});
it.each([{ answers: 'x' }, { answers: [{ box: 1, text: 8 }] }, { answers: [{ box: 1.5, text: '7' }] }, { answers: [null] }, {}])(
  'read_boxes_view rechaza la forma %j',
  (json) => {
    expect(TASKS.read_boxes_view.parseOutput(json)).toBeNull();
  },
);
it.each([{ answers: [] }, { answers: [{ box: 1, text: '7' }] }])('read_boxes_view acepta la forma %j', (json) => {
  expect(TASKS.read_boxes_view.parseOutput(json)).toBe(json);
});

describe('generate_ticket', () => {
  const input: GenerateTicketInput = { topic: 'fracciones equivalentes', grade: '5.º', language: 'es', questionCount: 5 };
  const valid = {
    questions: [{ prompt: '¿1/2 = 2/4?', type: 'fraction', answer: '2/4', acceptEquivalentFractions: true }],
    misconceptions: [{ id: 'm1', name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' }],
    errorMap: [{ question: 1, answer: '3/6', misconceptionId: 'm1' }],
  };

  it('es texto anónimo y solo va a la nube', () => {
    expect(TASKS.generate_ticket.id).toBe('generate_ticket');
    expect(TASKS.generate_ticket.privacy).toBe('texto_anonimo');
    expect(TASKS.generate_ticket.allowedRoutes).toEqual(['cloud']);
    expect(() => assertRouteAllowed(TASKS.generate_ticket, 'on_device')).toThrow(RouteNotAllowedError);
    expect(() => assertRouteAllowed(TASKS.generate_ticket, 'cloud')).not.toThrow();
  });
  it('el texto de sistema, en inglés, pide tickets de salida para docentes de matemática de 4.º a 8.º', () => {
    expect(TASKS.generate_ticket.system).toContain('exit tickets');
    expect(TASKS.generate_ticket.system).toContain('math teachers');
    expect(TASKS.generate_ticket.system).toContain('grades 4 to 8');
  });
  it('el texto del usuario lleva tema, grado, idioma, cantidad, los seis tipos y las reglas', () => {
    const t = TASKS.generate_ticket.userText(input);
    expect(t).toContain('Topic: fracciones equivalentes');
    expect(t).toContain('Grade: 5.º');
    expect(t).toContain('Language: Spanish');
    expect(t).toContain('Number of questions: 5');
    for (const type of ANSWER_TYPES) expect(t).toMatch(new RegExp(`^- ${type}: `, 'm'));
    expect(t).toContain('at most 80 characters');
    expect(t).toContain('from 2 to 6 misconceptions');
    expect(t).toContain('most frequent first');
    expect(t).toContain('from 1 to 3 predictable wrong answers');
    expect(t).toContain('A choice question lists its four options inside its prompt as "A) … B) … C) … D) …", and the whole prompt stays within 80 characters.');
    expect(t).toContain("Each predictable wrong answer is a valid value of the question's type and different from the correct answer");
    expect(t).toContain('not equivalent to it either');
    expect(t).toContain('Write all the content in Spanish');
    expect(t).not.toMatch(/[{}]/);
    expect(TASKS.generate_ticket.userText({ ...input, language: 'en', questionCount: 4 })).toContain('Write all the content in English');
  });
  it.each([4, 5] as const)('el esquema fija los seis tipos y exactamente %i preguntas', (questionCount) => {
    const schema = TASKS.generate_ticket.schema({ ...input, questionCount }) as {
      properties: { questions: { minItems: number; maxItems: number; items: { properties: { type: { enum: string[] } } } } };
    };
    expect(schema.properties.questions.minItems).toBe(questionCount);
    expect(schema.properties.questions.maxItems).toBe(questionCount);
    expect(schema.properties.questions.items.properties.type.enum).toEqual([...ANSWER_TYPES]);
    expect(JSON.stringify(schema)).toContain('"enum":["integer","decimal","fraction","percent","choice","word"]');
  });
  it('acepta la forma del esquema sin mirar los valores, con claves de más', () => {
    expect(TASKS.generate_ticket.parseOutput(valid)).toBe(valid);
    const odd = { ...valid, questions: [{ prompt: '', type: 'nada', answer: '', acceptEquivalentFractions: false, extra: 1 }], errorMap: [] };
    expect(TASKS.generate_ticket.parseOutput(odd)).toBe(odd);
  });
  it.each([
    {},
    { ...valid, questions: 'x' },
    { ...valid, questions: [null] },
    { ...valid, questions: [{ prompt: 'a', type: 'integer', answer: 7, acceptEquivalentFractions: false }] },
    { ...valid, questions: [{ prompt: 'a', type: 'integer', answer: '7' }] },
    { ...valid, misconceptions: [{ id: 'm1', name: 'n', explanation: 'e' }] },
    { ...valid, misconceptions: undefined },
    { ...valid, errorMap: [{ question: '1', answer: 'x', misconceptionId: 'm1' }] },
    { ...valid, errorMap: [{ question: 1.5, answer: 'x', misconceptionId: 'm1' }] },
    { ...valid, errorMap: [{ question: 1, answer: 'x' }] },
  ])('rechaza la forma %j', (json) => {
    expect(TASKS.generate_ticket.parseOutput(json)).toBeNull();
  });
});

describe('classify_errors', () => {
  const input: ClassifyErrorsInput = {
    language: 'es',
    questions: [
      { n: 2, prompt: 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', key: 'A', answers: ['C'] },
      { n: 4, prompt: '10 − 4', type: 'integer', key: '6', answers: ['12', '14'] },
    ],
    misconceptions: [
      { id: 'm1', name: 'Suma partes', explanation: 'Suma numerador y denominador.' },
      { id: 'm2', name: 'Resta al revés', explanation: 'Resta el mayor del menor.' },
    ],
  };
  const item = { question: 4, answer: '12', misconceptionId: 'm2', newMisconception: null };
  const fresh = { question: 2, answer: 'C', misconceptionId: null, newMisconception: { name: 'n', explanation: 'e', hint: 'h' } };

  it('es texto anónimo y solo va a la nube', () => {
    expect(TASKS.classify_errors.id).toBe('classify_errors');
    expect(TASKS.classify_errors.privacy).toBe('texto_anonimo');
    expect(TASKS.classify_errors.allowedRoutes).toEqual(['cloud']);
    expect(() => assertRouteAllowed(TASKS.classify_errors, 'on_device')).toThrow(RouteNotAllowedError);
    expect(() => assertRouteAllowed(TASKS.classify_errors, 'cloud')).not.toThrow();
  });
  it('el texto de sistema, en inglés, es para docentes de matemática de 4.º a 8.º', () => {
    expect(TASKS.classify_errors.system).toContain('math teachers');
    expect(TASKS.classify_errors.system).toContain('grades 4 to 8');
    expect(TASKS.classify_errors.system).toContain('misconception');
  });
  it('el texto del usuario lleva cada pregunta con su clave y sus respuestas, los errores con su id y el idioma', () => {
    const t = TASKS.classify_errors.userText(input);
    expect(t).toContain('Language: Spanish');
    expect(t).toContain('- m1: Suma partes. Suma numerador y denominador.');
    expect(t).toContain('- m2: Resta al revés. Resta el mayor del menor.');
    expect(t).toContain('Question 2 (choice): Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5');
    expect(t).toContain('Correct answer: "A"');
    expect(t).toContain('Wrong answers: "C"');
    expect(t).toContain('Question 4 (integer): 10 − 4');
    expect(t).toContain('Wrong answers: "12", "14"');
    expect(t).toContain('one item for each wrong answer');
    expect(t).toContain('set misconceptionId to its id and newMisconception to null');
    expect(t).toContain('set misconceptionId to null');
    expect(t).toContain('a short name, a one-line explanation and a hint to reteach it');
    expect(t).toContain('Write all the content in Spanish');
    expect(t).not.toMatch(/[{}]/);
    expect(TASKS.classify_errors.userText({ ...input, language: 'en' })).toContain('Write all the content in English');
  });
  it('el esquema admite solo las preguntas de la entrada y los ids del ticket, o null', () => {
    const schema = TASKS.classify_errors.schema(input) as {
      properties: { items: { items: { properties: Record<string, unknown>; required: string[] } } };
    };
    const props = schema.properties.items.items.properties;
    expect(props.question).toEqual({ type: 'integer', enum: [2, 4] });
    expect(props.misconceptionId).toEqual({ anyOf: [{ type: 'string', enum: ['m1', 'm2'] }, { type: 'null' }] });
    expect(props.newMisconception).toEqual({
      anyOf: [
        {
          type: 'object',
          properties: { name: { type: 'string' }, explanation: { type: 'string' }, hint: { type: 'string' } },
          required: ['name', 'explanation', 'hint'],
        },
        { type: 'null' },
      ],
    });
    expect(schema.properties.items.items.required).toEqual(['question', 'answer', 'misconceptionId', 'newMisconception']);
    // Sin errores en el ticket, el id solo puede ser null: un enum vacío no es un esquema válido.
    const bare = TASKS.classify_errors.schema({ ...input, misconceptions: [] }) as typeof schema;
    expect(bare.properties.items.items.properties.misconceptionId).toEqual({ type: 'null' });
  });
  it.each([{ items: [] }, { items: [item, fresh] }, { items: [{ ...item, extra: 1 }] }])('acepta la forma %j', (json) => {
    expect(TASKS.classify_errors.parseOutput(json)).toBe(json);
  });
  it.each([
    {},
    { items: 'x' },
    { items: [null] },
    { items: [{ ...item, question: '4' }] },
    { items: [{ ...item, question: 4.5 }] },
    { items: [{ ...item, answer: 12 }] },
    { items: [{ ...item, misconceptionId: 2 }] },
    { items: [{ question: 4, answer: '12', newMisconception: null }] },
    { items: [{ ...item, newMisconception: undefined }] },
    { items: [{ ...fresh, newMisconception: { name: 'n', explanation: 'e' } }] },
    { items: [{ ...fresh, newMisconception: 'n' }] },
  ])('rechaza la forma %j', (json) => {
    expect(TASKS.classify_errors.parseOutput(json)).toBeNull();
  });
});
