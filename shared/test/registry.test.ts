import { describe, expect, it } from 'vitest';
import { ANSWER_TYPES, RouteNotAllowedError, TASKS, assertRouteAllowed } from '../src/index';
import type { ClassMessageInput, ClassifyErrorsInput, GenerateTicketInput, NoteTemplateInput, PlanReteachInput, StudentNoteInput } from '../src/index';
import { teacherVoiceRule, ticketNameRule } from '../src/tasks/registry';

/** La regla de ortografía de cada texto generado, por idioma. */
const SPELLING = {
  es: '- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación).',
  en: '- Spell every word as English is normally written.',
} as const;

/** Las reglas de un texto para familias que nombra errores (tarea 18, F1): un error nunca es un logro. */
const NEVER_A_SKILL = '- A mistake is never a skill, a strategy or an achievement: never present one as such.';
const nameMistakes = (ways: string) =>
  `- Name a mistake only as something ${ways}, in plain words that cannot be read as doing it. If you cannot name it that way, do not name the mistakes.`;

/** La regla de las notas contra el formato de carta (tarea 18, F6): Gemini Nano firmaba "Sincerely, [Teacher's Name]". */
const NOT_A_LETTER =
  "- Write it as plain sentences, not as a letter or a greeting card: no sign-off, no signature and no teacher's name. End the note with its last sentence.";

/** La regla del género en las notas (tarea 18, F2), con cómo se nombra al alumno: `name` o `{name}`. */
const GENDER = {
  en: (who: string) =>
    `- The student's gender is not known, so never guess it: refer to the student by ${who} or as "they", and never use he, she, him, her, his or hers for the student.`,
  es: (who: string) =>
    `- The student's gender is not known, so never guess it: refer to the student by ${who} or with neutral wording, and never use a word whose form depends on the student's gender, such as él or ella, contento or contenta, or el alumno or la alumna.`,
} as const;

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
it('la única tarea individual del registro es student_note', () => {
  expect(Object.values(TASKS).filter((t) => t.privacy === 'individual').map((t) => t.id)).toEqual(['student_note']);
});
it('una tarea individual nunca va a la nube', () => {
  expect(() => assertRouteAllowed({ privacy: 'individual', allowedRoutes: ['on_device', 'cloud'] }, 'cloud')).toThrow(RouteNotAllowedError);
});
it('una tarea individual tampoco va por preferir el dispositivo, aunque su lista la admita', () => {
  const task = { privacy: 'individual', allowedRoutes: ['on_device', 'cloud', 'prefer_on_device'] } as const;
  expect(() => assertRouteAllowed(task, 'prefer_on_device')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(task, 'cloud')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(task, 'on_device')).not.toThrow();
});
it('student_note es individual y solo va por el dispositivo', () => {
  expect(TASKS.student_note.id).toBe('student_note');
  expect(TASKS.student_note.privacy).toBe('individual');
  expect(TASKS.student_note.allowedRoutes).toEqual(['on_device']);
  expect(() => assertRouteAllowed(TASKS.student_note, 'on_device')).not.toThrow();
  expect(() => assertRouteAllowed(TASKS.student_note, 'cloud')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(TASKS.student_note, 'prefer_on_device')).toThrow(RouteNotAllowedError);
});
it('class_message es texto anónimo y admite solo prefer_on_device', () => {
  expect(TASKS.class_message.privacy).toBe('texto_anonimo');
  expect(TASKS.class_message.allowedRoutes).toEqual(['prefer_on_device']);
  expect(() => assertRouteAllowed(TASKS.class_message, 'prefer_on_device')).not.toThrow();
  expect(() => assertRouteAllowed(TASKS.class_message, 'cloud')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(TASKS.class_message, 'on_device')).toThrow(RouteNotAllowedError);
});
it('ninguna tarea de lectura admite prefer_on_device', () => {
  for (const task of [TASKS.read_box, TASKS.read_boxes_view, TASKS.arbitrate_box]) {
    expect(task.allowedRoutes, task.id).not.toContain('prefer_on_device');
    expect(() => assertRouteAllowed(task, 'prefer_on_device'), task.id).toThrow(RouteNotAllowedError);
  }
});
it.each(['plan_reteach', 'note_template'] as const)('%s es texto anónimo y solo va a la nube', (id) => {
  expect(TASKS[id].id).toBe(id);
  expect(TASKS[id].privacy).toBe('texto_anonimo');
  expect(TASKS[id].allowedRoutes).toEqual(['cloud']);
  expect(() => assertRouteAllowed(TASKS[id], 'on_device')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(TASKS[id], 'prefer_on_device')).toThrow(RouteNotAllowedError);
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
  it('pide la ortografía normal del idioma del curso, en español con tildes y ñ (tarea 18, F5)', () => {
    expect(TASKS.generate_ticket.userText(input)).toContain(SPELLING.es);
    const en = TASKS.generate_ticket.userText({ ...input, language: 'en' });
    expect(en).toContain(SPELLING.en);
    expect(en).not.toContain('accents');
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
  it('pide la ortografía normal del idioma del curso: sus nombres de errores llegan a las familias (tarea 18, enmienda)', () => {
    expect(TASKS.classify_errors.userText(input)).toContain(SPELLING.es);
    const en = TASKS.classify_errors.userText({ ...input, language: 'en' });
    expect(en).toContain(SPELLING.en);
    expect(en).not.toContain('accents');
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

describe('plan_reteach', () => {
  const input: PlanReteachInput = {
    language: 'es',
    topic: 'fracciones',
    grade: '5.º',
    questions: [
      { n: 1, prompt: '1/2 + 1/3' },
      { n: 2, prompt: '3 × 4' },
      { n: 3, prompt: '10 − 4' },
      { n: 4, prompt: '2/4 = ?' },
    ],
    groups: [
      { key: 'ready', size: 21, misconception: null },
      { key: 'm:m1', size: 8, misconception: { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' } },
      { key: 'close_look', size: 2, misconception: null },
    ],
    includeNextTicket: true,
  };
  const ticket = {
    questions: [{ prompt: '¿1/2 = 2/4?', type: 'fraction', answer: '2/4', acceptEquivalentFractions: true }],
    misconceptions: [{ id: 'm1', name: 'Suma partes', explanation: 'e', hint: 'h' }],
    errorMap: [{ question: 1, answer: '3/6', misconceptionId: 'm1' }],
  };
  const group = { key: 'm:m1', activity: 'Tiras de papel.', exercises: ['1/2 + 1/4', '1/3 + 1/6'] };

  it('el texto de sistema, en inglés, es para docentes de matemática de 4.º a 8.º y pide un plan de refuerzo', () => {
    expect(TASKS.plan_reteach.system).toContain('math teachers');
    expect(TASKS.plan_reteach.system).toContain('grades 4 to 8');
    expect(TASKS.plan_reteach.system).toContain('reteach');
  });
  it('el texto del usuario lleva tema, grado, idioma, las preguntas y cada grupo con su tamaño y su error', () => {
    const t = TASKS.plan_reteach.userText(input);
    expect(t).toContain('Topic: fracciones');
    expect(t).toContain('Grade: 5.º');
    expect(t).toContain('Language: Spanish');
    expect(t).toContain('- Question 1: 1/2 + 1/3');
    expect(t).toContain('- Question 4: 2/4 = ?');
    expect(t).toContain('- ready (21 students): every answer was correct.');
    expect(t).toContain('- m:m1 (8 students): the misconception "Suma partes". Suma numerador y denominador. Hint to reteach it: Usá tiras.');
    expect(t).toContain('- close_look (2 students): ');
    expect(t).toContain('an activity of about 10 minutes and exactly two exercises');
    expect(t).toContain('Write all the content in Spanish');
    expect(TASKS.plan_reteach.userText({ ...input, language: 'en' })).toContain('Write all the content in English');
  });
  it('con el ticket siguiente, pide uno del mismo tema y con las reglas de un ticket; sin él, nextTicket en null', () => {
    const t = TASKS.plan_reteach.userText(input);
    expect(t).toContain('the next exit ticket on the same topic, with 4 questions');
    expect(t).toContain('from 2 to 6 misconceptions');
    expect(t).toContain('from 1 to 3 predictable wrong answers');
    expect(t).not.toContain('Set nextTicket to null');
    const without = TASKS.plan_reteach.userText({ ...input, includeNextTicket: false });
    expect(without).toContain('Set nextTicket to null');
    expect(without).not.toContain('the next exit ticket');
  });
  it('el esquema pide un plan por grupo, con las claves de la entrada y dos ejercicios, y el ticket siguiente o null', () => {
    const schema = TASKS.plan_reteach.schema(input) as {
      properties: {
        groups: { minItems: number; maxItems: number; items: { properties: { key: unknown; exercises: { minItems: number; maxItems: number } } } };
        nextTicket: { properties: { questions: { minItems: number; maxItems: number } } };
      };
      required: string[];
    };
    expect(schema.properties.groups.minItems).toBe(3);
    expect(schema.properties.groups.maxItems).toBe(3);
    expect(schema.properties.groups.items.properties.key).toEqual({ type: 'string', enum: ['ready', 'm:m1', 'close_look'] });
    expect(schema.properties.groups.items.properties.exercises.minItems).toBe(2);
    expect(schema.properties.groups.items.properties.exercises.maxItems).toBe(2);
    expect(schema.properties.nextTicket.properties.questions.minItems).toBe(4);
    expect(schema.properties.nextTicket.properties.questions.maxItems).toBe(4);
    expect(schema.required).toEqual(['groups', 'nextTicket']);
    const without = TASKS.plan_reteach.schema({ ...input, includeNextTicket: false }) as { properties: { nextTicket: unknown } };
    expect(without.properties.nextTicket).toEqual({ type: 'null' });
  });
  it.each([
    { groups: [group], nextTicket: null },
    { groups: [group], nextTicket: ticket },
    { groups: [], nextTicket: null, extra: 1 },
  ])('acepta la forma %j', (json) => {
    expect(TASKS.plan_reteach.parseOutput(json)).toBe(json);
  });
  it.each([
    {},
    { groups: [group] },
    { groups: 'x', nextTicket: null },
    { groups: [{ ...group, exercises: ['solo uno'] }], nextTicket: null },
    { groups: [{ ...group, exercises: ['a', 'b', 'c'] }], nextTicket: null },
    { groups: [{ ...group, exercises: ['a', 2] }], nextTicket: null },
    { groups: [{ ...group, activity: 7 }], nextTicket: null },
    { groups: [{ ...group, key: undefined }], nextTicket: null },
    { groups: [group], nextTicket: { questions: [] } },
    { groups: [group], nextTicket: 'ticket' },
  ])('rechaza la forma %j', (json) => {
    expect(TASKS.plan_reteach.parseOutput(json)).toBeNull();
  });
});

describe('student_note', () => {
  const input: StudentNoteInput = {
    language: 'es',
    studentName: 'Ava M.',
    facts: { correct: 3, total: 5, shown: ['Suma partes', 'Resta al revés'], repeated: ['Suma partes'], overcome: ['No simplifica'] },
  };

  it('el texto del usuario lleva el nombre, el resultado y los errores mostrados, repetidos y superados', () => {
    const t = TASKS.student_note.userText(input);
    expect(t).toContain('Student: Ava M.');
    expect(t).toContain('Language: Spanish');
    expect(t).toContain('Result: 3 of 5 questions correct.');
    expect(t).toContain('Misconceptions shown on this ticket: "Suma partes", "Resta al revés"');
    expect(t).toContain('Misconceptions repeated from an earlier ticket: "Suma partes"');
    expect(t).toContain('Misconceptions from an earlier ticket not shown this time: "No simplifica"');
    expect(t).toContain('two or three sentences');
    expect(t).toContain('Write the note in Spanish');
    // Una sola regla para nombrar un error: solo como algo que el alumno va a trabajar para corregir (m6).
    expect(t).toContain('- Name each misconception shown on this ticket, only as something the student will work on correcting.');
    expect(t).not.toContain('- Name each misconception shown on this ticket, in plain words.');
  });
  it('con repetidos y superados, pide decir cada cosa, sin condiciones', () => {
    const t = TASKS.student_note.userText(input);
    expect(t).toContain('- Say that the student is still working to correct each repeated misconception.');
    expect(t).toContain('- Say, as progress, that the student no longer showed each misconception from an earlier ticket.');
  });
  it('sin errores ni historial, no nombra listas vacías ni pide hablar de ellas', () => {
    const t = TASKS.student_note.userText({ ...input, language: 'en', facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } });
    expect(t).toContain('Result: 5 of 5 questions correct.');
    expect(t).toContain('Write the note in English');
    expect(t).not.toMatch(/misconception/i);
    expect(t).not.toMatch(/earlier ticket/i);
    expect(t).not.toMatch(/\bnone\b/);
  });
  it('solo con repetidos, habla de los repetidos y no de los superados', () => {
    const t = TASKS.student_note.userText({ ...input, facts: { ...input.facts, overcome: [] } });
    expect(t).toContain('Misconceptions repeated from an earlier ticket: "Suma partes"');
    expect(t).toContain('still working to correct each repeated misconception');
    expect(t).not.toContain('not shown this time');
    expect(t).not.toContain('no longer showed');
  });
  it('solo con superados, habla de los superados y no de los repetidos', () => {
    const t = TASKS.student_note.userText({ ...input, facts: { ...input.facts, shown: [], repeated: [] } });
    expect(t).toContain('Misconceptions from an earlier ticket not shown this time: "No simplifica"');
    expect(t).toContain('no longer showed each misconception from an earlier ticket');
    expect(t).not.toContain('Misconceptions shown on this ticket');
    expect(t).not.toContain('repeated');
  });
  it.each(['es', 'en'] as const)('en %s, nombra al alumno sin adivinar su género (tarea 18, F2)', (language) => {
    const other = language === 'es' ? 'en' : 'es';
    const t = TASKS.student_note.userText({ ...input, language });
    expect(t).toContain(GENDER[language]('name'));
    expect(t).not.toContain(GENDER[other]('name'));
    expect(t).not.toMatch(/[{}]/);
    const none = TASKS.student_note.userText({ ...input, language, facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } });
    expect(none).toContain(GENDER[language]('name'));
  });
  it.each(['es', 'en'] as const)('en %s, con errores, pide no presentarlos como un logro y nombrarlos solo como algo a corregir (tarea 18, F1)', (language) => {
    const t = TASKS.student_note.userText({ ...input, language });
    expect(t).toContain(NEVER_A_SKILL);
    expect(t).toContain(nameMistakes('the student will work on correcting, or no longer makes'));
    expect(t).toContain(SPELLING[language]);
    const noOvercome = TASKS.student_note.userText({ ...input, language, facts: { ...input.facts, overcome: [] } });
    expect(noOvercome).toContain(nameMistakes('the student will work on correcting'));
    expect(noOvercome).not.toContain('no longer makes');
    // "Practice" junto a un error se leía como practicar el error (m5).
    expect(t).not.toMatch(/practice or correct/);
  });
  it.each(['es', 'en'] as const)('en %s, pide no escribirla como carta: sin despedida, firma ni nombre del docente (tarea 18, F6)', (language) => {
    expect(TASKS.student_note.userText({ ...input, language })).toContain(NOT_A_LETTER);
    expect(TASKS.student_note.userText({ ...input, language, facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } })).toContain(NOT_A_LETTER);
  });
  it('sin errores ni historial, no habla de errores', () => {
    const t = TASKS.student_note.userText({ ...input, facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } });
    expect(t).not.toMatch(/mistake/i);
  });
  it.each([
    'Noté que sigues practicando con [repeated misconception, if any, otherwise remove this sentence].',
    'Hemos notado que sigue trabajando muy bien en [mention a repeated misconception here].',
    '{name} avanzó con las fracciones.',
    'Ava avanzó con {tema}.',
  ])('una nota que trae un marcador copiado de las instrucciones es una salida mala: %s', (text) => {
    expect(TASKS.student_note.parseOutput({ text })).toBeNull();
  });
  it('el esquema y la forma son un texto', () => {
    expect(TASKS.student_note.schema(input)).toEqual({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });
    expect(TASKS.student_note.parseOutput({ text: 'Hola' })).toEqual({ text: 'Hola' });
    expect(TASKS.student_note.parseOutput({ text: 3 })).toBeNull();
  });
});

describe('note_template', () => {
  const misconception = { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' };
  const input: NoteTemplateInput = { language: 'es', groupKind: 'misconception', misconception, total: 5 };

  it('el texto del usuario pide {name} en lugar del nombre y lleva el error del grupo y la cantidad de preguntas', () => {
    const t = TASKS.note_template.userText(input);
    expect(t).toContain('Write {name} wherever the student');
    expect(t).toContain('Questions on the ticket: 5');
    expect(t).toContain('the misconception "Suma partes". Suma numerador y denominador. Hint to reteach it: Usá tiras.');
    expect(t).toContain('two or three sentences');
    expect(t).toContain('Write the note in Spanish');
    // El único marcador del texto es {name}.
    expect(new Set(t.match(/\{[^}]*\}/g))).toEqual(new Set(['{name}']));
    expect(t).toContain('with {name} as its only blank');
  });
  it('cada clase de grupo se describe a su modo', () => {
    expect(TASKS.note_template.userText({ ...input, groupKind: 'ready', misconception: null })).toContain('answered all 5 questions correctly');
    const close = TASKS.note_template.userText({ ...input, groupKind: 'close_look', misconception: null, language: 'en' });
    expect(close).toContain('blank or illegible');
    expect(close).toContain('Write the note in English');
  });
  it.each(['es', 'en'] as const)('en %s, nombra al alumno con {name} sin adivinar su género (tarea 18, F2)', (language) => {
    for (const groupKind of ['ready', 'misconception', 'close_look'] as const) {
      const t = TASKS.note_template.userText({ ...input, language, groupKind, misconception: groupKind === 'misconception' ? misconception : null });
      expect(t, groupKind).toContain(GENDER[language]('{name}'));
      expect(new Set(t.match(/\{[^}]*\}/g)), groupKind).toEqual(new Set(['{name}']));
    }
  });
  it.each(['es', 'en'] as const)('en %s, el grupo de un error pide no presentarlo como un logro (tarea 18, F1); los demás no hablan de errores', (language) => {
    const t = TASKS.note_template.userText({ ...input, language });
    expect(t).toContain(NEVER_A_SKILL);
    expect(t).toContain(nameMistakes('the student will work on correcting'));
    expect(t).toContain(SPELLING[language]);
    expect(t).not.toMatch(/practice or correct/);
    for (const groupKind of ['ready', 'close_look'] as const) {
      expect(TASKS.note_template.userText({ ...input, language, groupKind, misconception: null }), groupKind).not.toMatch(/mistake/i);
    }
  });
  it.each(['es', 'en'] as const)('en %s, pide no escribirla como carta (tarea 18, F6)', (language) => {
    for (const groupKind of ['ready', 'misconception', 'close_look'] as const) {
      const t = TASKS.note_template.userText({ ...input, language, groupKind, misconception: groupKind === 'misconception' ? misconception : null });
      expect(t, groupKind).toContain(NOT_A_LETTER);
    }
  });
  it('el esquema y la forma son un texto', () => {
    expect(TASKS.note_template.schema(input)).toEqual({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });
    expect(TASKS.note_template.parseOutput({ text: '{name} avanzó.' })).toEqual({ text: '{name} avanzó.' });
    expect(TASKS.note_template.parseOutput({})).toBeNull();
  });
});

describe('class_message', () => {
  const input: ClassMessageInput = {
    language: 'es',
    topic: 'fracciones',
    submitted: 34,
    total: 36,
    groups: [
      { label: 'Listos para avanzar', size: 21, mistake: false },
      { label: 'Suma partes', size: 8, mistake: true },
    ],
  };

  it('el texto del usuario lleva el tema, cuántos entregaron y los grupos con su tamaño, y pide no nombrar a nadie', () => {
    const t = TASKS.class_message.userText(input);
    expect(t).toContain('Topic: fracciones');
    expect(t).toContain('Language: Spanish');
    expect(t).toContain('Students who submitted the ticket: 34 of 36');
    expect(t).toContain('- "Listos para avanzar": 21');
    expect(t).toContain('- "Suma partes": 8');
    expect(t).toContain('never name or single out a student');
    expect(t).toContain('Write the message in Spanish');
    expect(t).not.toMatch(/[{}]/);
  });
  it('pide atenerse a los conteos y los grupos, sin afirmar cuánto entendió la clase más allá de ellos', () => {
    const t = TASKS.class_message.userText(input);
    expect(t).toContain('- Keep to these counts and groups: do not say how well the class, or most of it, understood beyond what they show.');
  });
  it('los que entregaron y todavía no tienen resultado se cuentan aparte, y no son un resultado', () => {
    const t = TASKS.class_message.userText(input);
    expect(t).toContain('Students with a result so far: 29');
    expect(t).toContain('Students still being read or reviewed, with no result yet: 5');
    expect(t).toContain('- The students still being read or reviewed have no result yet: say nothing about how they did.');
    const settled = TASKS.class_message.userText({ ...input, submitted: 29 });
    expect(settled).toContain('Students with a result so far: 29');
    expect(settled).not.toContain('still being read or reviewed');
  });
  it.each(['es', 'en'] as const)('en %s, marca el grupo de un error como un error de esos alumnos y pide nunca presentarlo como un logro (tarea 18, F1)', (language) => {
    const t = TASKS.class_message.userText({ ...input, language });
    expect(t).toContain('- "Suma partes": 8 (a mistake these students made, not a skill)\n');
    expect(t).toContain('- "Listos para avanzar": 21\n');
    expect(t).toContain(NEVER_A_SKILL);
    expect(t).toContain(nameMistakes('the class will work on correcting'));
    expect(t).not.toMatch(/practice or correct/);
    // Las reglas de la tarea 15 siguen ahí.
    expect(t).toContain('- Keep to these counts and groups: do not say how well the class, or most of it, understood beyond what they show.');
    expect(t).toContain(SPELLING[language]);
  });
  it('sin grupos de errores, no habla de errores', () => {
    const t = TASKS.class_message.userText({ ...input, groups: [{ label: 'Listos para avanzar', size: 21, mistake: false }] });
    expect(t).toContain('- "Listos para avanzar": 21\n');
    expect(t).not.toMatch(/mistake/i);
  });
  it.each(['Queridas familias: [fecha de la próxima clase].', 'Queridas familias de {curso}:'])('un mensaje con un marcador es una salida mala: %s', (text) => {
    expect(TASKS.class_message.parseOutput({ text })).toBeNull();
  });
  it('el esquema y la forma son un texto', () => {
    expect(TASKS.class_message.schema(input)).toEqual({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });
    expect(TASKS.class_message.parseOutput({ text: 'Familias:' })).toEqual({ text: 'Familias:' });
    expect(TASKS.class_message.parseOutput({ text: null })).toBeNull();
  });
});

/**
 * Cómo se nombra el ticket en las notas y el mensaje al curso, y la voz del docente en español (plan 4, tarea 3): en
 * castellano decían "examen final" o "examen de salida", y "Estoy muy orgulloso" (sesión 11).
 */
const TICKET_NAME = `- Call it "today's exit ticket" (in Spanish, "el ticket de hoy"): it is a short exit ticket, never an exam, a test or a final, so never write "examen", "prueba" or "evaluación".`;
const TEACHER_VOICE_ES = `- When you write as the teacher, never use a word whose form depends on the teacher's gender, such as orgulloso or orgullosa, or contento or contenta: write "me alegra", "es una alegría" or "felicitaciones" instead.`;

describe('las notas y el mensaje al curso: "el ticket de hoy" y, en español, la voz del docente sin género', () => {
  const misconception = { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' };
  /** La nota de un alumno, la plantilla de cada clase de grupo y el mensaje al curso, en `language`. */
  const texts = (language: 'es' | 'en'): [string, string][] => [
    ['student_note', TASKS.student_note.userText({ language, studentName: 'Ava M.', facts: { correct: 3, total: 5, shown: ['Suma partes'], repeated: [], overcome: [] } })],
    ...(['ready', 'misconception', 'close_look'] as const).map((groupKind): [string, string] => [
      `note_template ${groupKind}`,
      TASKS.note_template.userText({ language, groupKind, misconception: groupKind === 'misconception' ? misconception : null, total: 5 }),
    ]),
    [
      'class_message',
      TASKS.class_message.userText({
        language,
        topic: 'fracciones',
        submitted: 34,
        total: 36,
        groups: [
          { label: 'Listos para avanzar', size: 21, mistake: false },
          { label: 'Suma partes', size: 8, mistake: true },
        ],
      }),
    ],
  ];

  it('los textos exactos de las reglas; en inglés no hay regla de la voz del docente (la primera persona no cambia con el género)', () => {
    expect(ticketNameRule()).toBe(TICKET_NAME);
    expect(teacherVoiceRule('es')).toBe(TEACHER_VOICE_ES);
    expect(teacherVoiceRule('en')).toBeNull();
  });

  it.each(['es', 'en'] as const)('en %s, la nota, la plantilla por grupo y el mensaje al curso lo llaman "el ticket de hoy"', (language) => {
    for (const [name, t] of texts(language)) expect(t, name).toContain(ticketNameRule());
  });

  it('en español piden escribir como docente sin palabras que cambian con su género; en inglés, no', () => {
    for (const [name, t] of texts('es')) expect(t, name).toContain(teacherVoiceRule('es'));
    for (const [name, t] of texts('en')) expect(t, name).not.toContain('orgulloso');
  });
});

describe('una despedida de carta al final de una nota no la invalida (tarea 18, F6)', () => {
  const body = 'Ava answered 3 of 5 questions correctly. Keep it up!';
  const cuerpo = 'Ava respondió bien 3 de 5 preguntas. ¡Sigue así!';

  // Los finales que escribió Gemini Nano en la prueba en vivo, y otros de la misma forma.
  it.each([
    [`${body}\n\nSincerely, [Teacher's Name]`, body],
    [`${body}\n\nSincerely,\n[Teacher's Name]`, body],
    [`${body}\n[Teacher's Name]`, body],
    [`${body}\n\n[Teacher's Name]\n`, body],
    [`${body} Sincerely, [Teacher's Name]`, body],
    [`${body}\n\nBest regards,\n[Your Name]\n[School Name]`, body],
    [`${body}\n\nBest,\nMs. Lopez`, body],
    [`${body}\nWarmly,`, body],
    [`${body}\nRegards [Teacher]`, body],
    [`${cuerpo}\n\nAtentamente,\n[Nombre del docente]`, cuerpo],
    [`${cuerpo}\n\nSaludos,\nSra. López`, cuerpo],
    [`${cuerpo}\nCariños, [Nombre]`, cuerpo],
    [`${cuerpo}\n\nSaludos cordiales.`, cuerpo],
  ])('%j queda como %j', (text, kept) => {
    expect(TASKS.student_note.parseOutput({ text })).toEqual({ text: kept });
    expect(TASKS.class_message.parseOutput({ text })).toEqual({ text: kept });
  });

  it('en una plantilla, la despedida también se va y {name} queda', () => {
    expect(TASKS.note_template.parseOutput({ text: "{name} did great!\n\nSincerely,\n[Teacher's Name]" })).toEqual({ text: '{name} did great!' });
  });

  it.each([
    "Ava [student] answered 3 of 5 questions.\n\nSincerely, [Teacher's Name]",
    "Ava did well. [Insert next steps here]\nSincerely,",
    "[Teacher's Name] says Ava did well.",
    "Dear [Parent's Name], Ava did well.",
    "Sincerely, [Teacher's Name]",
    "[Teacher's Name]",
  ])('un corchete en cualquier otro lugar, o una nota que es solo la firma, sigue siendo una salida mala: %j', (text) => {
    expect(TASKS.student_note.parseOutput({ text })).toBeNull();
  });

  it.each(['Les mandamos saludos.', `${cuerpo}\nSaludos a la familia.`, `${body}\nThank you for your support!`, `${body}\nBest wishes for the next ticket!`])(
    'una última frase que no es una despedida queda tal cual: %j',
    (text) => {
      expect(TASKS.student_note.parseOutput({ text })).toEqual({ text });
    },
  );
});

describe('lo que el modelo puede copiar de las instrucciones', () => {
  const misconception = { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' };
  const facts = { correct: 3, total: 5, shown: ['Suma partes'], repeated: ['Suma partes'], overcome: ['No simplifica'] };
  const none = { correct: 5, total: 5, shown: [], repeated: [], overcome: [] };
  const plan = (groups: PlanReteachInput['groups'], includeNextTicket = true): PlanReteachInput => ({
    language: 'es',
    topic: 'fracciones',
    grade: '5.º',
    questions: [1, 2, 3, 4].map((n) => ({ n, prompt: `P${n}` })),
    groups,
    includeNextTicket,
  });
  const ready = { key: 'ready', size: 2, misconception: null };
  const m1 = { key: 'm:m1', size: 3, misconception };
  const close = { key: 'close_look', size: 1, misconception: null };
  const message: ClassMessageInput = {
    language: 'es',
    topic: 'fracciones',
    submitted: 6,
    total: 30,
    groups: [
      { label: 'Listos para avanzar', size: 1, mistake: false },
      { label: 'Suma partes', size: 2, mistake: true },
    ],
  };

  /** Cada texto que puede ir a un modelo de estas tareas, en español. */
  const texts: [string, string][] = [
    ['plan_reteach con todo', TASKS.plan_reteach.userText(plan([ready, m1, close]))],
    ['plan_reteach sin ticket siguiente', TASKS.plan_reteach.userText(plan([m1], false))],
    ['student_note con historial', TASKS.student_note.userText({ language: 'es', studentName: 'Ava M.', facts })],
    ['student_note sin nada', TASKS.student_note.userText({ language: 'es', studentName: 'Ava M.', facts: none })],
    ['note_template ready', TASKS.note_template.userText({ language: 'es', groupKind: 'ready', misconception: null, total: 5 })],
    ['note_template misconception', TASKS.note_template.userText({ language: 'es', groupKind: 'misconception', misconception, total: 5 })],
    ['note_template close_look', TASKS.note_template.userText({ language: 'es', groupKind: 'close_look', misconception: null, total: 5 })],
    ['class_message', TASKS.class_message.userText(message)],
  ];

  it.each(texts)('%s: no trae corchetes ni instrucciones condicionales', (_name, t) => {
    expect(t).not.toMatch(/[[\]]/);
    expect(t).not.toMatch(/\b(if any|if applicable|if there are|otherwise)\b/i);
  });

  it.each(texts)('%s: en español, pide la ortografía normal, con tildes y ñ, en una regla', (_name, t) => {
    expect(t).toContain('- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación).');
  });

  it('en inglés, pide la ortografía normal del inglés', () => {
    const t = TASKS.class_message.userText({ ...message, language: 'en' });
    expect(t).toContain('- Spell every word as English is normally written.');
    expect(t).not.toContain('accents');
  });

  it('el plan pide la actividad de cada clase de grupo solo para los grupos que hay', () => {
    const all = TASKS.plan_reteach.userText(plan([ready, m1, close]));
    expect(all).toContain("- The ready group's activity moves forward from the topic.");
    expect(all).toContain("- Each misconception group's activity reteaches its misconception, building on its hint.");
    expect(all).toContain("- The close_look group's activity finds out what each of its students understands.");
    const one = TASKS.plan_reteach.userText(plan([m1]));
    expect(one).toContain("- Each misconception group's activity reteaches its misconception");
    expect(one).not.toContain('ready group');
    expect(one).not.toContain('close_look');
  });

  it.each(['{name} avanzó, y su grupo es {grupo}.', 'Hola {name}: [completar con el error].'])('una plantilla con otro marcador que {name} es una salida mala: %s', (text) => {
    expect(TASKS.note_template.parseOutput({ text })).toBeNull();
  });
  it('una plantilla con {name}, una o más veces, es buena', () => {
    expect(TASKS.note_template.parseOutput({ text: '{name} avanzó. Felicitaciones, {name}.' })).toEqual({ text: '{name} avanzó. Felicitaciones, {name}.' });
  });
});
