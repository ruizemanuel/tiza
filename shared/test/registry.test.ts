import { describe, expect, it } from 'vitest';
import { ANSWER_TYPES, RouteNotAllowedError, TASKS, assertRouteAllowed } from '../src/index';
import type { ClassMessageInput, ClassifyErrorsInput, GenerateTicketInput, NoteTemplateInput, PlanReteachInput, StudentNoteInput } from '../src/index';
import { teacherVoiceRule, ticketNameRule } from '../src/tasks/registry';

/** The spelling rule of each generated text, by language. */
const SPELLING = {
  es: '- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación).',
  en: '- Spell every word as English is normally written.',
} as const;

/** The rules of a text for families that names mistakes (task 18, F1): a mistake is never an achievement. */
const NEVER_A_SKILL = '- A mistake is never a skill, a strategy or an achievement: never present one as such.';
const nameMistakes = (ways: string) =>
  `- Name a mistake only as something ${ways}, in plain words that cannot be read as doing it. If you cannot name it that way, do not name the mistakes.`;

/** The rule of the notes against the letter format (task 18, F6): Gemini Nano signed "Sincerely, [Teacher's Name]". */
const NOT_A_LETTER =
  "- Write it as plain sentences, not as a letter or a greeting card: no sign-off, no signature and no teacher's name. End the note with its last sentence.";

/** The gender rule in the notes (task 18, F2), with how the student is named: `name` or `{name}`. */
const GENDER = {
  en: (who: string) =>
    `- The student's gender is not known, so never guess it: refer to the student by ${who} or as "they", and never use he, she, him, her, his or hers for the student.`,
  es: (who: string) =>
    `- The student's gender is not known, so never guess it: refer to the student by ${who} or with neutral wording, and never use a word whose form depends on the student's gender, such as él or ella, contento or contenta, or el alumno or la alumna.`,
} as const;

it('the type hint appears and no unreplaced markers are left', () => {
  const t = TASKS.read_box.userText({ type: 'fraction', language: 'es' });
  expect(t).toContain('numerator/denominator');
  expect(t).not.toMatch(/[{}]/);
  expect(TASKS.read_box.userText({ type: 'word', language: 'es' })).toContain('Spanish');
});
it('the boxes view numbers from left to right', () => {
  const t = TASKS.read_boxes_view.userText({ language: 'es', boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'choice' }] });
  expect(t).toContain('2 answer boxes');
  expect(t).toContain('Box 1 is the leftmost. Number the boxes from 1 to 2.');
  expect(t).toContain('Box 1: The box contains a whole number');
  expect(t).toContain('Box 2: The box contains one capital letter');
});
it('the schema of the view only admits boxes 1..n', () => {
  const boxes = [{ n: 1, type: 'integer' as const }, { n: 2, type: 'integer' as const }, { n: 3, type: 'word' as const }];
  expect(JSON.stringify(TASKS.read_boxes_view.schema({ language: 'es', boxes }))).toContain('"enum":[1,2,3]');
});
it('choice restricts the schema', () => {
  expect(JSON.stringify(TASKS.read_box.schema({ type: 'choice', language: 'es' }))).toContain('"enum":["A","B","C","D",""]');
});
it('no reading task is individual and the arbiter only goes to the cloud', () => {
  expect([TASKS.read_box, TASKS.read_boxes_view, TASKS.arbitrate_box].every((t) => t.privacy === 'imagen_anonima')).toBe(true);
  expect(() => assertRouteAllowed(TASKS.arbitrate_box, 'on_device')).toThrow(RouteNotAllowedError);
});
it('the only individual task of the registry is student_note', () => {
  expect(Object.values(TASKS).filter((t) => t.privacy === 'individual').map((t) => t.id)).toEqual(['student_note']);
});
it('an individual task never goes to the cloud', () => {
  expect(() => assertRouteAllowed({ privacy: 'individual', allowedRoutes: ['on_device', 'cloud'] }, 'cloud')).toThrow(RouteNotAllowedError);
});
it('an individual task does not go by preferring the device either, even if its list admits it', () => {
  const task = { privacy: 'individual', allowedRoutes: ['on_device', 'cloud', 'prefer_on_device'] } as const;
  expect(() => assertRouteAllowed(task, 'prefer_on_device')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(task, 'cloud')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(task, 'on_device')).not.toThrow();
});
it('student_note is individual and only goes through the device', () => {
  expect(TASKS.student_note.id).toBe('student_note');
  expect(TASKS.student_note.privacy).toBe('individual');
  expect(TASKS.student_note.allowedRoutes).toEqual(['on_device']);
  expect(() => assertRouteAllowed(TASKS.student_note, 'on_device')).not.toThrow();
  expect(() => assertRouteAllowed(TASKS.student_note, 'cloud')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(TASKS.student_note, 'prefer_on_device')).toThrow(RouteNotAllowedError);
});
it('class_message is anonymous text and admits only prefer_on_device', () => {
  expect(TASKS.class_message.privacy).toBe('texto_anonimo');
  expect(TASKS.class_message.allowedRoutes).toEqual(['prefer_on_device']);
  expect(() => assertRouteAllowed(TASKS.class_message, 'prefer_on_device')).not.toThrow();
  expect(() => assertRouteAllowed(TASKS.class_message, 'cloud')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(TASKS.class_message, 'on_device')).toThrow(RouteNotAllowedError);
});
it('no reading task admits prefer_on_device', () => {
  for (const task of [TASKS.read_box, TASKS.read_boxes_view, TASKS.arbitrate_box]) {
    expect(task.allowedRoutes, task.id).not.toContain('prefer_on_device');
    expect(() => assertRouteAllowed(task, 'prefer_on_device'), task.id).toThrow(RouteNotAllowedError);
  }
});
it.each(['plan_reteach', 'note_template'] as const)('%s is anonymous text and only goes to the cloud', (id) => {
  expect(TASKS[id].id).toBe(id);
  expect(TASKS[id].privacy).toBe('texto_anonimo');
  expect(TASKS[id].allowedRoutes).toEqual(['cloud']);
  expect(() => assertRouteAllowed(TASKS[id], 'on_device')).toThrow(RouteNotAllowedError);
  expect(() => assertRouteAllowed(TASKS[id], 'prefer_on_device')).toThrow(RouteNotAllowedError);
});
it.each([{}, { text: null }, { text: 48 }, { answer: '48' }])('read_box and arbitrate_box reject the shape %j', (json) => {
  expect(TASKS.read_box.parseOutput(json)).toBeNull();
  expect(TASKS.arbitrate_box.parseOutput(json)).toBeNull();
});
it('read_box and arbitrate_box accept a string text, with extra keys', () => {
  const json = { text: '48', note: 'x' };
  expect(TASKS.read_box.parseOutput(json)).toBe(json);
  expect(TASKS.arbitrate_box.parseOutput(json)).toBe(json);
});
it.each([{ answers: 'x' }, { answers: [{ box: 1, text: 8 }] }, { answers: [{ box: 1.5, text: '7' }] }, { answers: [null] }, {}])(
  'read_boxes_view rejects the shape %j',
  (json) => {
    expect(TASKS.read_boxes_view.parseOutput(json)).toBeNull();
  },
);
it.each([{ answers: [] }, { answers: [{ box: 1, text: '7' }] }])('read_boxes_view accepts the shape %j', (json) => {
  expect(TASKS.read_boxes_view.parseOutput(json)).toBe(json);
});

describe('generate_ticket', () => {
  const input: GenerateTicketInput = { topic: 'fracciones equivalentes', grade: '5.º', language: 'es', questionCount: 5 };
  const valid = {
    questions: [{ prompt: '¿1/2 = 2/4?', type: 'fraction', answer: '2/4', acceptEquivalentFractions: true }],
    misconceptions: [{ id: 'm1', name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' }],
    errorMap: [{ question: 1, answer: '3/6', misconceptionId: 'm1' }],
  };

  it('is anonymous text and only goes to the cloud', () => {
    expect(TASKS.generate_ticket.id).toBe('generate_ticket');
    expect(TASKS.generate_ticket.privacy).toBe('texto_anonimo');
    expect(TASKS.generate_ticket.allowedRoutes).toEqual(['cloud']);
    expect(() => assertRouteAllowed(TASKS.generate_ticket, 'on_device')).toThrow(RouteNotAllowedError);
    expect(() => assertRouteAllowed(TASKS.generate_ticket, 'cloud')).not.toThrow();
  });
  it('the system text, in English, asks for exit tickets for math teachers of grades 4 to 8', () => {
    expect(TASKS.generate_ticket.system).toContain('exit tickets');
    expect(TASKS.generate_ticket.system).toContain('math teachers');
    expect(TASKS.generate_ticket.system).toContain('grades 4 to 8');
  });
  it('the user text carries topic, grade, language, count, the six types and the rules', () => {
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
  it('asks for the normal spelling of the class language, in Spanish with accents and ñ (task 18, F5)', () => {
    expect(TASKS.generate_ticket.userText(input)).toContain(SPELLING.es);
    const en = TASKS.generate_ticket.userText({ ...input, language: 'en' });
    expect(en).toContain(SPELLING.en);
    expect(en).not.toContain('accents');
  });
  it.each([4, 5] as const)('the schema fixes the six types and exactly %i questions', (questionCount) => {
    const schema = TASKS.generate_ticket.schema({ ...input, questionCount }) as {
      properties: { questions: { minItems: number; maxItems: number; items: { properties: { type: { enum: string[] } } } } };
    };
    expect(schema.properties.questions.minItems).toBe(questionCount);
    expect(schema.properties.questions.maxItems).toBe(questionCount);
    expect(schema.properties.questions.items.properties.type.enum).toEqual([...ANSWER_TYPES]);
    expect(JSON.stringify(schema)).toContain('"enum":["integer","decimal","fraction","percent","choice","word"]');
  });
  it('accepts the shape of the schema without looking at the values, with extra keys', () => {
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
  ])('rejects the shape %j', (json) => {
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

  it('is anonymous text and only goes to the cloud', () => {
    expect(TASKS.classify_errors.id).toBe('classify_errors');
    expect(TASKS.classify_errors.privacy).toBe('texto_anonimo');
    expect(TASKS.classify_errors.allowedRoutes).toEqual(['cloud']);
    expect(() => assertRouteAllowed(TASKS.classify_errors, 'on_device')).toThrow(RouteNotAllowedError);
    expect(() => assertRouteAllowed(TASKS.classify_errors, 'cloud')).not.toThrow();
  });
  it('the system text, in English, is for math teachers of grades 4 to 8', () => {
    expect(TASKS.classify_errors.system).toContain('math teachers');
    expect(TASKS.classify_errors.system).toContain('grades 4 to 8');
    expect(TASKS.classify_errors.system).toContain('misconception');
  });
  it('the user text carries each question with its key and its answers, the mistakes with their id and the language', () => {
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
  it('asks for the normal spelling of the class language: its mistake names reach the families (task 18, amendment)', () => {
    expect(TASKS.classify_errors.userText(input)).toContain(SPELLING.es);
    const en = TASKS.classify_errors.userText({ ...input, language: 'en' });
    expect(en).toContain(SPELLING.en);
    expect(en).not.toContain('accents');
  });
  it('the schema admits only the questions of the input and the ids of the ticket, or null', () => {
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
    // Without mistakes on the ticket, the id can only be null: an empty enum is not a valid schema.
    const bare = TASKS.classify_errors.schema({ ...input, misconceptions: [] }) as typeof schema;
    expect(bare.properties.items.items.properties.misconceptionId).toEqual({ type: 'null' });
  });
  it.each([{ items: [] }, { items: [item, fresh] }, { items: [{ ...item, extra: 1 }] }])('accepts the shape %j', (json) => {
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
  ])('rejects the shape %j', (json) => {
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

  it('the system text, in English, is for math teachers of grades 4 to 8 and asks for a reteach plan', () => {
    expect(TASKS.plan_reteach.system).toContain('math teachers');
    expect(TASKS.plan_reteach.system).toContain('grades 4 to 8');
    expect(TASKS.plan_reteach.system).toContain('reteach');
  });
  it('the user text carries topic, grade, language, the questions and each group with its size and its mistake', () => {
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
  it('with the next ticket, it asks for one on the same topic and with the rules of a ticket; without it, nextTicket null', () => {
    const t = TASKS.plan_reteach.userText(input);
    expect(t).toContain('the next exit ticket on the same topic, with 4 questions');
    expect(t).toContain('from 2 to 6 misconceptions');
    expect(t).toContain('from 1 to 3 predictable wrong answers');
    expect(t).not.toContain('Set nextTicket to null');
    const without = TASKS.plan_reteach.userText({ ...input, includeNextTicket: false });
    expect(without).toContain('Set nextTicket to null');
    expect(without).not.toContain('the next exit ticket');
  });
  it('the schema asks for one plan per group, with the keys of the input and two exercises, and the next ticket or null', () => {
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
  ])('accepts the shape %j', (json) => {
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
  ])('rejects the shape %j', (json) => {
    expect(TASKS.plan_reteach.parseOutput(json)).toBeNull();
  });
});

describe('student_note', () => {
  const input: StudentNoteInput = {
    language: 'es',
    studentName: 'Ava M.',
    facts: { correct: 3, total: 5, shown: ['Suma partes', 'Resta al revés'], repeated: ['Suma partes'], overcome: ['No simplifica'] },
  };

  it('the user text carries the name, the result and the mistakes shown, repeated and overcome', () => {
    const t = TASKS.student_note.userText(input);
    expect(t).toContain('Student: Ava M.');
    expect(t).toContain('Language: Spanish');
    expect(t).toContain('Result: 3 of 5 questions correct.');
    expect(t).toContain('Misconceptions shown on this ticket: "Suma partes", "Resta al revés"');
    expect(t).toContain('Misconceptions repeated from an earlier ticket: "Suma partes"');
    expect(t).toContain('Misconceptions from an earlier ticket not shown this time: "No simplifica"');
    expect(t).toContain('two or three sentences');
    expect(t).toContain('Write the note in Spanish');
    // A single rule to name a mistake: only as something the student will work on correcting (m6).
    expect(t).toContain('- Name each misconception shown on this ticket, only as something the student will work on correcting.');
    expect(t).not.toContain('- Name each misconception shown on this ticket, in plain words.');
  });
  it('with repeated and overcome, it asks to say each thing, without conditions', () => {
    const t = TASKS.student_note.userText(input);
    expect(t).toContain('- Say that the student is still working to correct each repeated misconception.');
    expect(t).toContain('- Say, as progress, that the student no longer showed each misconception from an earlier ticket.');
  });
  it('without mistakes or history, it names no empty lists and does not ask to talk about them', () => {
    const t = TASKS.student_note.userText({ ...input, language: 'en', facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } });
    expect(t).toContain('Result: 5 of 5 questions correct.');
    expect(t).toContain('Write the note in English');
    expect(t).not.toMatch(/misconception/i);
    expect(t).not.toMatch(/earlier ticket/i);
    expect(t).not.toMatch(/\bnone\b/);
  });
  it('with only repeated, it talks about the repeated and not the overcome', () => {
    const t = TASKS.student_note.userText({ ...input, facts: { ...input.facts, overcome: [] } });
    expect(t).toContain('Misconceptions repeated from an earlier ticket: "Suma partes"');
    expect(t).toContain('still working to correct each repeated misconception');
    expect(t).not.toContain('not shown this time');
    expect(t).not.toContain('no longer showed');
  });
  it('with only overcome, it talks about the overcome and not the repeated', () => {
    const t = TASKS.student_note.userText({ ...input, facts: { ...input.facts, shown: [], repeated: [] } });
    expect(t).toContain('Misconceptions from an earlier ticket not shown this time: "No simplifica"');
    expect(t).toContain('no longer showed each misconception from an earlier ticket');
    expect(t).not.toContain('Misconceptions shown on this ticket');
    expect(t).not.toContain('repeated');
  });
  it.each(['es', 'en'] as const)('in %s, it names the student without guessing their gender (task 18, F2)', (language) => {
    const other = language === 'es' ? 'en' : 'es';
    const t = TASKS.student_note.userText({ ...input, language });
    expect(t).toContain(GENDER[language]('name'));
    expect(t).not.toContain(GENDER[other]('name'));
    expect(t).not.toMatch(/[{}]/);
    const none = TASKS.student_note.userText({ ...input, language, facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } });
    expect(none).toContain(GENDER[language]('name'));
  });
  it.each(['es', 'en'] as const)('in %s, with mistakes, it asks not to present them as an achievement and to name them only as something to correct (task 18, F1)', (language) => {
    const t = TASKS.student_note.userText({ ...input, language });
    expect(t).toContain(NEVER_A_SKILL);
    expect(t).toContain(nameMistakes('the student will work on correcting, or no longer makes'));
    expect(t).toContain(SPELLING[language]);
    const noOvercome = TASKS.student_note.userText({ ...input, language, facts: { ...input.facts, overcome: [] } });
    expect(noOvercome).toContain(nameMistakes('the student will work on correcting'));
    expect(noOvercome).not.toContain('no longer makes');
    // "Practice" next to a mistake read as practising the mistake (m5).
    expect(t).not.toMatch(/practice or correct/);
  });
  it.each(['es', 'en'] as const)('in %s, it asks not to write it as a letter: no sign-off, signature or teacher name (task 18, F6)', (language) => {
    expect(TASKS.student_note.userText({ ...input, language })).toContain(NOT_A_LETTER);
    expect(TASKS.student_note.userText({ ...input, language, facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } })).toContain(NOT_A_LETTER);
  });
  it('without mistakes or history, it does not talk about mistakes', () => {
    const t = TASKS.student_note.userText({ ...input, facts: { correct: 5, total: 5, shown: [], repeated: [], overcome: [] } });
    expect(t).not.toMatch(/mistake/i);
  });
  it.each([
    'Noté que sigues practicando con [repeated misconception, if any, otherwise remove this sentence].',
    'Hemos notado que sigue trabajando muy bien en [mention a repeated misconception here].',
    '{name} avanzó con las fracciones.',
    'Ava avanzó con {tema}.',
  ])('a note that carries a marker copied from the instructions is a bad output: %s', (text) => {
    expect(TASKS.student_note.parseOutput({ text })).toBeNull();
  });
  it('the schema and the shape are a text', () => {
    expect(TASKS.student_note.schema(input)).toEqual({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });
    expect(TASKS.student_note.parseOutput({ text: 'Hola' })).toEqual({ text: 'Hola' });
    expect(TASKS.student_note.parseOutput({ text: 3 })).toBeNull();
  });
});

describe('note_template', () => {
  const misconception = { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' };
  const input: NoteTemplateInput = { language: 'es', groupKind: 'misconception', misconception, total: 5 };

  it('the user text asks for {name} instead of the name and carries the group mistake and the number of questions', () => {
    const t = TASKS.note_template.userText(input);
    expect(t).toContain('Write {name} wherever the student');
    expect(t).toContain('Questions on the ticket: 5');
    expect(t).toContain('the misconception "Suma partes". Suma numerador y denominador. Hint to reteach it: Usá tiras.');
    expect(t).toContain('two or three sentences');
    expect(t).toContain('Write the note in Spanish');
    // The only marker of the text is {name}.
    expect(new Set(t.match(/\{[^}]*\}/g))).toEqual(new Set(['{name}']));
    expect(t).toContain('with {name} as its only blank');
  });
  it('each group kind is described in its own way', () => {
    expect(TASKS.note_template.userText({ ...input, groupKind: 'ready', misconception: null })).toContain('answered all 5 questions correctly');
    const close = TASKS.note_template.userText({ ...input, groupKind: 'close_look', misconception: null, language: 'en' });
    expect(close).toContain('blank or illegible');
    expect(close).toContain('Write the note in English');
  });
  it.each(['es', 'en'] as const)('in %s, it names the student with {name} without guessing their gender (task 18, F2)', (language) => {
    for (const groupKind of ['ready', 'misconception', 'close_look'] as const) {
      const t = TASKS.note_template.userText({ ...input, language, groupKind, misconception: groupKind === 'misconception' ? misconception : null });
      expect(t, groupKind).toContain(GENDER[language]('{name}'));
      expect(new Set(t.match(/\{[^}]*\}/g)), groupKind).toEqual(new Set(['{name}']));
    }
  });
  it.each(['es', 'en'] as const)('in %s, a mistake group asks not to present it as an achievement (task 18, F1); the others do not talk about mistakes', (language) => {
    const t = TASKS.note_template.userText({ ...input, language });
    expect(t).toContain(NEVER_A_SKILL);
    expect(t).toContain(nameMistakes('the student will work on correcting'));
    expect(t).toContain(SPELLING[language]);
    expect(t).not.toMatch(/practice or correct/);
    for (const groupKind of ['ready', 'close_look'] as const) {
      expect(TASKS.note_template.userText({ ...input, language, groupKind, misconception: null }), groupKind).not.toMatch(/mistake/i);
    }
  });
  it.each(['es', 'en'] as const)('in %s, it asks not to write it as a letter (task 18, F6)', (language) => {
    for (const groupKind of ['ready', 'misconception', 'close_look'] as const) {
      const t = TASKS.note_template.userText({ ...input, language, groupKind, misconception: groupKind === 'misconception' ? misconception : null });
      expect(t, groupKind).toContain(NOT_A_LETTER);
    }
  });
  it('the schema and the shape are a text', () => {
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

  it('the user text carries the topic, how many submitted and the groups with their size, and asks not to name anyone', () => {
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
  it('asks to keep to the counts and the groups, without claiming how much the class understood beyond them', () => {
    const t = TASKS.class_message.userText(input);
    expect(t).toContain('- Keep to these counts and groups: do not say how well the class, or most of it, understood beyond what they show.');
  });
  it('those who submitted and have no result yet are counted apart, and are not a result', () => {
    const t = TASKS.class_message.userText(input);
    expect(t).toContain('Students with a result so far: 29');
    expect(t).toContain('Students still being read or reviewed, with no result yet: 5');
    expect(t).toContain('- The students still being read or reviewed have no result yet: say nothing about how they did.');
    const settled = TASKS.class_message.userText({ ...input, submitted: 29 });
    expect(settled).toContain('Students with a result so far: 29');
    expect(settled).not.toContain('still being read or reviewed');
  });
  it.each(['es', 'en'] as const)('in %s, it marks a mistake group as a mistake of those students and asks never to present it as an achievement (task 18, F1)', (language) => {
    const t = TASKS.class_message.userText({ ...input, language });
    expect(t).toContain('- "Suma partes": 8 (a mistake these students made, not a skill)\n');
    expect(t).toContain('- "Listos para avanzar": 21\n');
    expect(t).toContain(NEVER_A_SKILL);
    expect(t).toContain(nameMistakes('the class will work on correcting'));
    expect(t).not.toMatch(/practice or correct/);
    // The rules of task 15 are still there.
    expect(t).toContain('- Keep to these counts and groups: do not say how well the class, or most of it, understood beyond what they show.');
    expect(t).toContain(SPELLING[language]);
  });
  it('without mistake groups, it does not talk about mistakes', () => {
    const t = TASKS.class_message.userText({ ...input, groups: [{ label: 'Listos para avanzar', size: 21, mistake: false }] });
    expect(t).toContain('- "Listos para avanzar": 21\n');
    expect(t).not.toMatch(/mistake/i);
  });
  it.each(['Queridas familias: [fecha de la próxima clase].', 'Queridas familias de {curso}:'])('a message with a marker is a bad output: %s', (text) => {
    expect(TASKS.class_message.parseOutput({ text })).toBeNull();
  });
  it('the schema and the shape are a text', () => {
    expect(TASKS.class_message.schema(input)).toEqual({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] });
    expect(TASKS.class_message.parseOutput({ text: 'Familias:' })).toEqual({ text: 'Familias:' });
    expect(TASKS.class_message.parseOutput({ text: null })).toBeNull();
  });
});

/**
 * How the ticket is named in the notes and the class message, and the teacher's voice in Spanish (plan 4, task 3): in
 * Spanish they said "examen final" or "examen de salida", and "Estoy muy orgulloso" (session 11).
 */
const TICKET_NAME = {
  en: `- Call it "today's exit ticket": it is a short exit ticket, never an exam, a test or a final, so never write "exam", "test" or "final".`,
  es: `- Call it "el ticket de hoy": it is a short exit ticket, never an exam, a test or a final, so never write "examen", "prueba" or "evaluación".`,
};
const TEACHER_VOICE_ES = `- When you write as the teacher, never use a word whose form depends on the teacher's gender, such as orgulloso or orgullosa, or contento or contenta: write "me alegra", "es una alegría" or "felicitaciones" instead.`;

describe('the notes and the class message: the ticket named in the language of the note and, in Spanish, the teacher voice without gender', () => {
  const misconception = { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' };
  /** A student's note, the template of each group kind and the class message, in `language`. */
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

  it('the exact texts of the rules; in English there is no teacher-voice rule (the first person does not change with gender)', () => {
    expect(ticketNameRule('en')).toBe(TICKET_NAME.en);
    expect(ticketNameRule('es')).toBe(TICKET_NAME.es);
    expect(teacherVoiceRule('es')).toBe(TEACHER_VOICE_ES);
    expect(teacherVoiceRule('en')).toBeNull();
  });

  it.each(['es', 'en'] as const)('in %s, the note, the per-group template and the class message carry the ticket-name rule of that language', (language) => {
    for (const [name, t] of texts(language)) expect(t, name).toContain(ticketNameRule(language));
  });

  // The defect seen on the iPhone (25 Nov): an English note ended "… Goodbye! El ticket de hoy." because the rule
  // quoted the Spanish name for every language. The quoted names are only the ones of the language of the note.
  it("in English, the note, the template and the message name it 'today's exit ticket', never 'el ticket de hoy' or the Spanish forbidden words", () => {
    for (const [name, t] of texts('en')) {
      expect(t, name).toContain(`"today's exit ticket"`);
      expect(t, name).toContain('never write "exam", "test" or "final"');
      expect(t, name).not.toContain('el ticket de hoy');
      expect(t, name).not.toContain('in Spanish');
      expect(t, name).not.toMatch(/examen|prueba|evaluaci/);
    }
  });

  it('in Spanish, they name it "el ticket de hoy" and forbid "examen", "prueba" and "evaluación", never the English-only phrase', () => {
    for (const [name, t] of texts('es')) {
      expect(t, name).toContain('"el ticket de hoy"');
      expect(t, name).toContain('never write "examen", "prueba" or "evaluación"');
      expect(t, name).not.toContain("today's exit ticket");
      expect(t, name).not.toContain('"exam", "test" or "final"');
    }
  });

  it('in Spanish they ask to write as a teacher without words that change with their gender; in English, no', () => {
    for (const [name, t] of texts('es')) expect(t, name).toContain(teacherVoiceRule('es'));
    for (const [name, t] of texts('en')) expect(t, name).not.toContain('orgulloso');
  });
});

describe('a letter sign-off at the end of a note does not invalidate it (task 18, F6)', () => {
  const body = 'Ava answered 3 of 5 questions correctly. Keep it up!';
  const cuerpo = 'Ava respondió bien 3 de 5 preguntas. ¡Sigue así!';

  // The endings that Gemini Nano wrote in the live test, and others of the same shape.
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
  ])('%j stays as %j', (text, kept) => {
    expect(TASKS.student_note.parseOutput({ text })).toEqual({ text: kept });
    expect(TASKS.class_message.parseOutput({ text })).toEqual({ text: kept });
  });

  it('in a template, the sign-off also goes and {name} stays', () => {
    expect(TASKS.note_template.parseOutput({ text: "{name} did great!\n\nSincerely,\n[Teacher's Name]" })).toEqual({ text: '{name} did great!' });
  });

  it.each([
    "Ava [student] answered 3 of 5 questions.\n\nSincerely, [Teacher's Name]",
    "Ava did well. [Insert next steps here]\nSincerely,",
    "[Teacher's Name] says Ava did well.",
    "Dear [Parent's Name], Ava did well.",
    "Sincerely, [Teacher's Name]",
    "[Teacher's Name]",
  ])('a bracket anywhere else, or a note that is only the signature, is still a bad output: %j', (text) => {
    expect(TASKS.student_note.parseOutput({ text })).toBeNull();
  });

  it.each(['Les mandamos saludos.', `${cuerpo}\nSaludos a la familia.`, `${body}\nThank you for your support!`, `${body}\nBest wishes for the next ticket!`])(
    'a last sentence that is not a sign-off stays as it is: %j',
    (text) => {
      expect(TASKS.student_note.parseOutput({ text })).toEqual({ text });
    },
  );
});

describe('what the model can copy from the instructions', () => {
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

  /** Each text that can go to a model for these tasks, in Spanish. */
  const texts: [string, string][] = [
    ['plan_reteach with everything', TASKS.plan_reteach.userText(plan([ready, m1, close]))],
    ['plan_reteach without the next ticket', TASKS.plan_reteach.userText(plan([m1], false))],
    ['student_note with history', TASKS.student_note.userText({ language: 'es', studentName: 'Ava M.', facts })],
    ['student_note with nothing', TASKS.student_note.userText({ language: 'es', studentName: 'Ava M.', facts: none })],
    ['note_template ready', TASKS.note_template.userText({ language: 'es', groupKind: 'ready', misconception: null, total: 5 })],
    ['note_template misconception', TASKS.note_template.userText({ language: 'es', groupKind: 'misconception', misconception, total: 5 })],
    ['note_template close_look', TASKS.note_template.userText({ language: 'es', groupKind: 'close_look', misconception: null, total: 5 })],
    ['class_message', TASKS.class_message.userText(message)],
  ];

  it.each(texts)('%s: carries no brackets or conditional instructions', (_name, t) => {
    expect(t).not.toMatch(/[[\]]/);
    expect(t).not.toMatch(/\b(if any|if applicable|if there are|otherwise)\b/i);
  });

  it.each(texts)('%s: in Spanish, it asks for the normal spelling, with accents and ñ, in one rule', (_name, t) => {
    expect(t).toContain('- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación).');
  });

  it('in English, it asks for the normal English spelling', () => {
    const t = TASKS.class_message.userText({ ...message, language: 'en' });
    expect(t).toContain('- Spell every word as English is normally written.');
    expect(t).not.toContain('accents');
  });

  it('the plan asks for the activity of each group kind only for the groups that exist', () => {
    const all = TASKS.plan_reteach.userText(plan([ready, m1, close]));
    expect(all).toContain("- The ready group's activity moves forward from the topic.");
    expect(all).toContain("- Each misconception group's activity reteaches its misconception, building on its hint.");
    expect(all).toContain("- The close_look group's activity finds out what each of its students understands.");
    const one = TASKS.plan_reteach.userText(plan([m1]));
    expect(one).toContain("- Each misconception group's activity reteaches its misconception");
    expect(one).not.toContain('ready group');
    expect(one).not.toContain('close_look');
  });

  it.each(['{name} avanzó, y su grupo es {grupo}.', 'Hola {name}: [completar con el error].'])('a template with a marker other than {name} is a bad output: %s', (text) => {
    expect(TASKS.note_template.parseOutput({ text })).toBeNull();
  });
  it('a template with {name}, one or more times, is good', () => {
    expect(TASKS.note_template.parseOutput({ text: '{name} avanzó. Felicitaciones, {name}.' })).toEqual({ text: '{name} avanzó. Felicitaciones, {name}.' });
  });
});
