// shared/test/swiftVectors.test.ts
//
// Builds shared/vectors/registry.json and shared/vectors/contracts.json from the TypeScript code and checks that the
// files on disk match. The Swift port (ios/TizaCore) is tested against these files. With UPDATE_VECTORS=1 the test
// writes the files instead: run `npm run vectors:update`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ANSWER_TYPES, TASKS, assertRouteAllowed, matchesKey, parseReading } from '../src/index';
import type { AnswerType, ClassMessageInput, PlanReteachInput, Reading, Route, StudentNoteInput, TaskDef, TaskIO, TaskId } from '../src/index';

// ---------------------------------------------------------------------------------------------------------------
// Vector files. The same helpers as in web/test/swiftVectors.test.ts, but for the path of the vectors.

/** Orders Map keys: numbers by value, strings by UTF-16 code units. */
function compareKeys(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  throw new Error(`a Map key must be a number or a string, all of one kind: ${String(a)}, ${String(b)}`);
}

/**
 * A JSON copy of `value`: an object key whose value is undefined is left out, and a Map becomes its [key, value] pairs
 * in key order. Anything else JSON cannot carry exactly (NaN, Infinity, undefined in an array, bytes, a class) throws.
 */
function plain(value: unknown, path = '$'): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`${path}: ${value} is not a JSON number`);
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown, i) => {
      if (item === undefined) throw new Error(`${path}[${i}]: undefined in an array`);
      return plain(item, `${path}[${i}]`);
    });
  }
  if (value instanceof Map) {
    return [...value].sort(([a], [b]) => compareKeys(a, b)).map(([k, v]) => [plain(k, `${path} key`), plain(v, `${path}[${String(k)}]`)]);
  }
  const proto = typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (proto === Object.prototype || proto === null) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as object)) if (v !== undefined) out[k] = plain(v, `${path}.${k}`);
    return out;
  }
  throw new Error(`${path}: ${String(value)} cannot go in a vector file`);
}

/** The cases of one section, checked: each has a name, unique within the section. */
function section<T extends { name: string }>(title: string, cases: T[]): T[] {
  const seen = new Set<string>();
  for (const c of cases) {
    if (c.name === '' || seen.has(c.name)) throw new Error(`${title}: empty or repeated case name ${JSON.stringify(c.name)}`);
    seen.add(c.name);
  }
  return cases;
}

/** Compares `content` with shared/vectors/<fileName>, or writes it there with UPDATE_VECTORS=1. */
function matchesVectorFile(fileName: string, content: unknown): void {
  const file = new URL(`../vectors/${fileName}`, import.meta.url);
  const text = `${JSON.stringify(plain(content), null, 2)}\n`;
  if (process.env.UPDATE_VECTORS === '1') {
    writeFileSync(file, text);
    return;
  }
  if (!existsSync(file)) expect.fail(`shared/vectors/${fileName} does not exist: run npm run vectors:update`);
  // A checkout with CRLF line endings holds the same vectors.
  const saved = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const hint = `shared/vectors/${fileName} is out of date: run npm run vectors:update`;
  expect(JSON.parse(saved), hint).toEqual(JSON.parse(text));
  expect(saved, hint).toBe(text);
}

// ---------------------------------------------------------------------------------------------------------------
// registry.json: the task registry (shared/src/tasks/registry.ts). The outputs are the parseOutput cases of
// shared/test/registry.test.ts; the prompt inputs are its inputs, plus a variant for each branch of the prompt texts.

const ROUTES: readonly Route[] = ['on_device', 'cloud', 'prefer_on_device'];

/** A task's instructions for one input, as the registry builds them. */
function prompt<K extends TaskId>(name: string, task: K, input: TaskIO[K][0]) {
  const def: TaskDef<TaskIO[K][0], TaskIO[K][1]> = TASKS[task];
  const json = plain(input) as TaskIO[K][0];
  return { name, task, input: json, system: def.system, userText: def.userText(json), schema: def.schema(json), inputLanguages: def.inputLanguages(json) };
}

/** What `parseOutput` returns for a model's JSON, or null. */
function output(name: string, task: TaskId, json: object) {
  const value = plain(json) as object;
  return { name, task, json: value, expect: TASKS[task].parseOutput(value) };
}

const misconception = { name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' };
const ticketInput = { topic: 'fracciones equivalentes', grade: '5.º', language: 'es', questionCount: 5 } as const;
const classifyInput: TaskIO['classify_errors'][0] = {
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
const plan = (language: 'es' | 'en', groups: PlanReteachInput['groups'], includeNextTicket: boolean): PlanReteachInput => ({
  language,
  topic: 'fracciones',
  grade: '5.º',
  questions: [
    { n: 1, prompt: '1/2 + 1/3' },
    { n: 2, prompt: '3 × 4' },
    { n: 3, prompt: '10 − 4' },
    { n: 4, prompt: '2/4 = ?' },
  ],
  groups,
  includeNextTicket,
});
const ready = (size: number) => ({ key: 'ready', size, misconception: null });
const m1 = (size: number) => ({ key: 'm:m1', size, misconception });
const closeLook = (size: number) => ({ key: 'close_look', size, misconception: null });
const facts = { correct: 3, total: 5, shown: ['Suma partes', 'Resta al revés'], repeated: ['Suma partes'], overcome: ['No simplifica'] };
const allCorrect = { correct: 5, total: 5, shown: [], repeated: [], overcome: [] };
const note = (language: 'es' | 'en', f: StudentNoteInput['facts']): StudentNoteInput => ({ language, studentName: 'Ava M.', facts: f });
const message = (language: 'es' | 'en', submitted: number, total: number, groups: ClassMessageInput['groups']): ClassMessageInput => ({
  language,
  topic: 'fracciones',
  submitted,
  total,
  groups,
});
const listos = (size: number) => ({ label: 'Listos para avanzar', size, mistake: false });
const sumaPartes = (size: number) => ({ label: 'Suma partes', size, mistake: true });

const prompts = [
  ...ANSWER_TYPES.map((type) => prompt(`read_box, es, ${type}`, 'read_box', { type, language: 'es' })),
  prompt('read_box, en, word', 'read_box', { type: 'word', language: 'en' }),
  prompt('read_box, en, choice', 'read_box', { type: 'choice', language: 'en' }),
  prompt('read_boxes_view, es, 4 boxes with a choice and a word', 'read_boxes_view', {
    language: 'es',
    boxes: (['integer', 'fraction', 'choice', 'word'] as AnswerType[]).map((type, i) => ({ n: i + 1, type })),
  }),
  prompt('read_boxes_view, es, 5 boxes with a choice and a word', 'read_boxes_view', {
    language: 'es',
    boxes: (['integer', 'decimal', 'percent', 'choice', 'word'] as AnswerType[]).map((type, i) => ({ n: i + 1, type })),
  }),
  prompt('read_boxes_view, es, 2 boxes', 'read_boxes_view', { language: 'es', boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'choice' }] }),
  prompt('read_boxes_view, en, 3 boxes with a word', 'read_boxes_view', {
    language: 'en',
    boxes: [{ n: 1, type: 'integer' }, { n: 2, type: 'integer' }, { n: 3, type: 'word' }],
  }),
  prompt('arbitrate_box, es, fraction', 'arbitrate_box', { type: 'fraction', language: 'es' }),
  prompt('arbitrate_box, es, word', 'arbitrate_box', { type: 'word', language: 'es' }),
  prompt('arbitrate_box, en, choice', 'arbitrate_box', { type: 'choice', language: 'en' }),
  prompt('generate_ticket, es, 5 questions', 'generate_ticket', ticketInput),
  prompt('generate_ticket, en, 4 questions', 'generate_ticket', { ...ticketInput, language: 'en', questionCount: 4 }),
  prompt('classify_errors, es', 'classify_errors', classifyInput),
  prompt('classify_errors, en', 'classify_errors', { ...classifyInput, language: 'en' }),
  prompt('classify_errors, es, no misconceptions on the ticket', 'classify_errors', { ...classifyInput, misconceptions: [] }),
  prompt('plan_reteach, es, three groups, with the next ticket', 'plan_reteach', plan('es', [ready(21), m1(8), closeLook(2)], true)),
  prompt('plan_reteach, es, three groups, without the next ticket', 'plan_reteach', plan('es', [ready(21), m1(8), closeLook(2)], false)),
  prompt('plan_reteach, es, only a misconception group, with the next ticket', 'plan_reteach', plan('es', [m1(3)], true)),
  prompt('plan_reteach, en, ready and one close_look student, without the next ticket', 'plan_reteach', plan('en', [ready(2), closeLook(1)], false)),
  prompt('plan_reteach, en, no groups, without the next ticket', 'plan_reteach', plan('en', [], false)),
  prompt('student_note, es, shown, repeated and overcome', 'student_note', note('es', facts)),
  prompt('student_note, en, shown, repeated and overcome', 'student_note', note('en', facts)),
  prompt('student_note, es, only correct answers', 'student_note', note('es', allCorrect)),
  prompt('student_note, en, only correct answers', 'student_note', note('en', allCorrect)),
  prompt('student_note, es, shown and repeated, none overcome', 'student_note', note('es', { ...facts, overcome: [] })),
  prompt('student_note, es, only overcome', 'student_note', note('es', { ...facts, shown: [], repeated: [] })),
  ...(['es', 'en'] as const).flatMap((language) => [
    prompt(`note_template, ${language}, ready`, 'note_template', { language, groupKind: 'ready', misconception: null, total: 5 }),
    prompt(`note_template, ${language}, misconception`, 'note_template', { language, groupKind: 'misconception', misconception, total: 5 }),
    prompt(`note_template, ${language}, close_look`, 'note_template', { language, groupKind: 'close_look', misconception: null, total: 4 }),
  ]),
  prompt('note_template, es, misconception without its text', 'note_template', { language: 'es', groupKind: 'misconception', misconception: null, total: 5 }),
  prompt('class_message, es, students without a result and a mistake group', 'class_message', message('es', 34, 36, [listos(21), sumaPartes(8)])),
  prompt('class_message, en, students without a result and a mistake group', 'class_message', message('en', 34, 36, [listos(21), sumaPartes(8)])),
  prompt('class_message, es, neither students without a result nor a mistake group', 'class_message', message('es', 21, 36, [listos(21)])),
  prompt('class_message, es, a mistake group, every submitted student with a result', 'class_message', message('es', 29, 36, [listos(21), sumaPartes(8)])),
  prompt('class_message, es, students without a result, no mistake group', 'class_message', message('es', 3, 4, [listos(2)])),
];

const ticket = {
  questions: [{ prompt: '¿1/2 = 2/4?', type: 'fraction', answer: '2/4', acceptEquivalentFractions: true }],
  misconceptions: [{ id: 'm1', name: 'Suma partes', explanation: 'Suma numerador y denominador.', hint: 'Usá tiras.' }],
  errorMap: [{ question: 1, answer: '3/6', misconceptionId: 'm1' }],
};
const item = { question: 4, answer: '12', misconceptionId: 'm2', newMisconception: null };
const fresh = { question: 2, answer: 'C', misconceptionId: null, newMisconception: { name: 'n', explanation: 'e', hint: 'h' } };
const planTicket = {
  questions: [{ prompt: '¿1/2 = 2/4?', type: 'fraction', answer: '2/4', acceptEquivalentFractions: true }],
  misconceptions: [{ id: 'm1', name: 'Suma partes', explanation: 'e', hint: 'h' }],
  errorMap: [{ question: 1, answer: '3/6', misconceptionId: 'm1' }],
};
const group = { key: 'm:m1', activity: 'Tiras de papel.', exercises: ['1/2 + 1/4', '1/3 + 1/6'] };
const body = 'Ava answered 3 of 5 questions correctly. Keep it up!';
const cuerpo = 'Ava respondió bien 3 de 5 preguntas. ¡Sigue así!';
/** The letter endings of registry.test.ts, each with a label for its case name. */
const signOffs: [string, string][] = [
  [`${body}\n\nSincerely, [Teacher's Name]`, 'sign-off and placeholder after a blank line'],
  [`${body}\n\nSincerely,\n[Teacher's Name]`, 'sign-off line, then a placeholder line'],
  [`${body}\n[Teacher's Name]`, 'a placeholder line'],
  [`${body}\n\n[Teacher's Name]\n`, 'a placeholder line and a final newline'],
  [`${body} Sincerely, [Teacher's Name]`, 'sign-off after the last sentence'],
  [`${body}\n\nBest regards,\n[Your Name]\n[School Name]`, 'sign-off, then two placeholder lines'],
  [`${body}\n\nBest,\nMs. Lopez`, 'bare closing, then a name line'],
  [`${body}\nWarmly,`, 'bare closing'],
  [`${body}\nRegards [Teacher]`, 'closing and placeholder without a comma'],
  [`${cuerpo}\n\nAtentamente,\n[Nombre del docente]`, 'es: closing, then a placeholder line'],
  [`${cuerpo}\n\nSaludos,\nSra. López`, 'es: bare closing, then a name line'],
  [`${cuerpo}\nCariños, [Nombre]`, 'es: closing and placeholder'],
  [`${cuerpo}\n\nSaludos cordiales.`, 'es: bare closing with a period'],
];

const outputs = [
  ...(['read_box', 'arbitrate_box'] as const).flatMap((task) => [
    ...[{}, { text: null }, { text: 48 }, { answer: '48' }].map((json) => output(`${task}: ${JSON.stringify(json)}`, task, json)),
    output(`${task}: text with an extra key`, task, { text: '48', note: 'x' }),
  ]),
  ...[{ answers: 'x' }, { answers: [{ box: 1, text: 8 }] }, { answers: [{ box: 1.5, text: '7' }] }, { answers: [null] }, {}, { answers: [] }, { answers: [{ box: 1, text: '7' }] }].map(
    (json) => output(`read_boxes_view: ${JSON.stringify(json)}`, 'read_boxes_view', json),
  ),
  output('read_boxes_view: well formed, 4 answers', 'read_boxes_view', {
    answers: [
      { box: 1, text: '12' },
      { box: 2, text: '3/4' },
      { box: 3, text: 'B' },
      { box: 4, text: '' },
    ],
  }),
  output('read_boxes_view: a box that is not an integer', 'read_boxes_view', { answers: [{ box: 1, text: '7' }, { box: 2.5, text: '8' }] }),
  output('read_boxes_view: an answer without text', 'read_boxes_view', { answers: [{ box: 1, text: '7' }, { box: 2 }] }),
  output('generate_ticket: valid', 'generate_ticket', ticket),
  output('generate_ticket: odd values and an extra key, any shape-valid ticket', 'generate_ticket', {
    ...ticket,
    questions: [{ prompt: '', type: 'nada', answer: '', acceptEquivalentFractions: false, extra: 1 }],
    errorMap: [],
  }),
  ...(
    [
      ['empty object', {}],
      ['questions is a string', { ...ticket, questions: 'x' }],
      ['a null question', { ...ticket, questions: [null] }],
      ['an answer that is a number', { ...ticket, questions: [{ prompt: 'a', type: 'integer', answer: 7, acceptEquivalentFractions: false }] }],
      ['a question without acceptEquivalentFractions', { ...ticket, questions: [{ prompt: 'a', type: 'integer', answer: '7' }] }],
      ['a misconception without hint', { ...ticket, misconceptions: [{ id: 'm1', name: 'n', explanation: 'e' }] }],
      ['no misconceptions', { ...ticket, misconceptions: undefined }],
      ['an errorMap question that is a string', { ...ticket, errorMap: [{ question: '1', answer: 'x', misconceptionId: 'm1' }] }],
      ['an errorMap question that is not an integer', { ...ticket, errorMap: [{ question: 1.5, answer: 'x', misconceptionId: 'm1' }] }],
      ['an errorMap entry without misconceptionId', { ...ticket, errorMap: [{ question: 1, answer: 'x' }] }],
    ] as const
  ).map(([label, json]) => output(`generate_ticket: ${label}`, 'generate_ticket', json)),
  ...(
    [
      ['no items', { items: [] }],
      ['a ticket misconception and a new one', { items: [item, fresh] }],
      ['an item with an extra key', { items: [{ ...item, extra: 1 }] }],
      ['empty object', {}],
      ['items is a string', { items: 'x' }],
      ['a null item', { items: [null] }],
      ['a question that is a string', { items: [{ ...item, question: '4' }] }],
      ['a question that is not an integer', { items: [{ ...item, question: 4.5 }] }],
      ['an answer that is a number', { items: [{ ...item, answer: 12 }] }],
      ['a misconceptionId that is a number', { items: [{ ...item, misconceptionId: 2 }] }],
      ['an item without misconceptionId', { items: [{ question: 4, answer: '12', newMisconception: null }] }],
      ['an item without newMisconception', { items: [{ ...item, newMisconception: undefined }] }],
      ['a newMisconception without hint', { items: [{ ...fresh, newMisconception: { name: 'n', explanation: 'e' } }] }],
      ['a newMisconception that is a string', { items: [{ ...fresh, newMisconception: 'n' }] }],
    ] as const
  ).map(([label, json]) => output(`classify_errors: ${label}`, 'classify_errors', json)),
  ...(
    [
      ['a group, no next ticket', { groups: [group], nextTicket: null }],
      ['a group and the next ticket', { groups: [group], nextTicket: planTicket }],
      ['no groups and an extra key', { groups: [], nextTicket: null, extra: 1 }],
      ['empty object', {}],
      ['no nextTicket', { groups: [group] }],
      ['groups is a string', { groups: 'x', nextTicket: null }],
      ['one exercise', { groups: [{ ...group, exercises: ['solo uno'] }], nextTicket: null }],
      ['three exercises', { groups: [{ ...group, exercises: ['a', 'b', 'c'] }], nextTicket: null }],
      ['an exercise that is a number', { groups: [{ ...group, exercises: ['a', 2] }], nextTicket: null }],
      ['an activity that is a number', { groups: [{ ...group, activity: 7 }], nextTicket: null }],
      ['a group without key', { groups: [{ ...group, key: undefined }], nextTicket: null }],
      ['a next ticket with the wrong shape', { groups: [group], nextTicket: { questions: [] } }],
      ['a next ticket that is a string', { groups: [group], nextTicket: 'ticket' }],
    ] as const
  ).map(([label, json]) => output(`plan_reteach: ${label}`, 'plan_reteach', json)),
  ...[
    'Noté que sigues practicando con [repeated misconception, if any, otherwise remove this sentence].',
    'Hemos notado que sigue trabajando muy bien en [mention a repeated misconception here].',
    '{name} avanzó con las fracciones.',
    'Ava avanzó con {tema}.',
    'Hola',
    ...["Ava [student] answered 3 of 5 questions.\n\nSincerely, [Teacher's Name]", "Ava did well. [Insert next steps here]\nSincerely,"],
    ...["[Teacher's Name] says Ava did well.", "Dear [Parent's Name], Ava did well.", "Sincerely, [Teacher's Name]", "[Teacher's Name]"],
    ...['Les mandamos saludos.', `${cuerpo}\nSaludos a la familia.`, `${body}\nThank you for your support!`, `${body}\nBest wishes for the next ticket!`],
  ].map((text) => output(`student_note: ${JSON.stringify(text)}`, 'student_note', { text })),
  output('student_note: text that is a number', 'student_note', { text: 3 }),
  ...signOffs.flatMap(([text, label]) => [
    output(`student_note: ${label}`, 'student_note', { text }),
    output(`class_message: ${label}`, 'class_message', { text }),
  ]),
  ...[
    '{name} avanzó.',
    "{name} did great!\n\nSincerely,\n[Teacher's Name]",
    '{name} avanzó, y su grupo es {grupo}.',
    'Hola {name}: [completar con el error].',
    '{name} avanzó. Felicitaciones, {name}.',
  ].map((text) => output(`note_template: ${JSON.stringify(text)}`, 'note_template', { text })),
  output('note_template: empty object', 'note_template', {}),
  ...['Queridas familias: [fecha de la próxima clase].', 'Queridas familias de {curso}:', 'Familias:'].map((text) =>
    output(`class_message: ${JSON.stringify(text)}`, 'class_message', { text }),
  ),
  output('class_message: text that is null', 'class_message', { text: null }),
];

/** Whether `assertRouteAllowed` lets the task go by the route. */
function allowed(task: (typeof TASKS)[TaskId], route: Route): boolean {
  try {
    assertRouteAllowed(task, route);
    return true;
  } catch {
    return false;
  }
}

const registry = {
  tasks: Object.fromEntries(Object.values(TASKS).map((t) => [t.id, { privacy: t.privacy, allowedRoutes: [...t.allowedRoutes] }])),
  prompts: section('prompts', prompts),
  outputs: section('outputs', outputs),
  routes: section(
    'routes',
    Object.values(TASKS).flatMap((t) => ROUTES.map((route) => ({ name: `${t.id} by ${route}`, task: t.id, route, allowed: allowed(t, route) }))),
  ),
};

// ---------------------------------------------------------------------------------------------------------------
// contracts.json: parseReading (the cases of shared/test/parseReading.test.ts that JSON can carry) and matchesKey.

const cloud: Reading = {
  readerId: 'cloud:boxes_view',
  kind: 'boxes_view',
  source: 'IN_CLOUD',
  model: 'gemini-3.5-flash-lite',
  raw: '48',
  ms: 812,
  at: 1763650000000,
};
const nano: Reading = { readerId: 'nano:per_box', kind: 'per_box', source: 'ON_DEVICE', model: 'gemini-nano', raw: '7', at: 3 };
const teacher: Reading = { readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: 'teacher', raw: '', mark: 'illegible', at: 5 };

const readingInputs: [string, unknown][] = [
  ['cloud reading with extra fields', { ...cloud, box: 2, extra: 'x' }],
  ['nano reading', nano],
  ['teacher reading, illegible', teacher],
  ['nano reading, recorded', { ...nano, source: 'RECORDED' }],
  ['nano:boxes_view', { ...nano, readerId: 'nano:boxes_view', kind: 'boxes_view' }],
  ['cloud:boxes_view_reversed, recorded', { ...cloud, readerId: 'cloud:boxes_view_reversed', model: 'gemini-3.1-flash-lite', source: 'RECORDED' }],
  ['cloud:arbiter', { ...cloud, readerId: 'cloud:arbiter', kind: 'arbiter' }],
  ['at is a string', { ...cloud, at: '1763650000000' }],
  ['at missing', { ...cloud, at: undefined }],
  ['unknown role with a model in it', { ...cloud, readerId: 'cloud:gemini-3.8-flash:boxes_view' }],
  ['unknown role nano', { ...cloud, readerId: 'nano' }],
  ['unknown role Teacher', { ...cloud, readerId: 'Teacher' }],
  ['readerId missing', { ...cloud, readerId: undefined }],
  ['nano:per_box with kind boxes_view', { ...nano, kind: 'boxes_view' }],
  ['cloud:arbiter with kind boxes_view', { ...cloud, readerId: 'cloud:arbiter' }],
  ['teacher with kind arbiter', { ...teacher, kind: 'arbiter' }],
  ['cloud role with source ON_DEVICE', { ...cloud, source: 'ON_DEVICE' }],
  ['nano role with source IN_CLOUD', { ...nano, source: 'IN_CLOUD' }],
  ['teacher with source RECORDED', { ...teacher, source: 'RECORDED' }],
  ['cloud role with source TEACHER', { ...cloud, source: 'TEACHER' }],
  ['empty model', { ...cloud, model: '' }],
  ['blank model', { ...cloud, model: '  ' }],
  ['model missing', { ...cloud, model: undefined }],
  ['negative ms', { ...cloud, ms: -1 }],
  ['mark blank', { ...teacher, mark: 'blank' }],
  ['mark null', { ...teacher, mark: null }],
  ['cloud model with a trailing space', { ...cloud, model: 'gemini-3.5-flash-lite ' }],
  ['cloud model with a leading space', { ...cloud, model: ' gemini-3.5-flash-lite' }],
  ['cloud model with a capital letter', { ...cloud, model: 'Gemini-3.5-flash-lite' }],
  ['cloud model starting with a hyphen', { ...cloud, model: '-gemini' }],
  ['cloud model with a slash', { ...cloud, model: 'models/gemini-3.5-flash-lite' }],
  ['cloud model gemini-3.5-flash-lite', { ...cloud, model: 'gemini-3.5-flash-lite' }],
  ['cloud model with an underscore and a dot', { ...cloud, model: 'gemini_x.1' }],
  ['cloud role with gemini-nano', { ...cloud, model: 'gemini-nano' }],
  ['cloud role with teacher', { ...cloud, model: 'teacher' }],
  ['nano role with a cloud model', { ...nano, model: 'gemini-3.5-flash-lite' }],
  ['teacher with gemini-nano', { ...teacher, model: 'gemini-nano' }],
  ['null', null],
  ['a string', 'x'],
  ['a number', 48],
  ['an empty array', []],
  ['an array with a reading', [cloud]],
  ['raw is a number', { ...cloud, raw: 48 }],
  ['raw missing', { ...cloud, raw: undefined }],
];

const strict = { acceptEquivalentFractions: false };
const loose = { acceptEquivalentFractions: true };
const keyCases: [string, AnswerType, string, string, { acceptEquivalentFractions: boolean }][] = [
  ['equivalent fraction, not accepted', 'fraction', '2/4', '1/2', strict],
  ['equivalent fraction, accepted', 'fraction', '2/4', '1/2', loose],
  ['mixed number and improper fraction, accepted', 'fraction', '1 1/2', '3/2', loose],
  ['whole number and fraction, accepted', 'fraction', '2', '4/2', loose],
  ['same integer', 'integer', '7', '7', strict],
  ['different words', 'word', 'gato', 'pato', strict],
  ['same fraction, not accepting equivalents', 'fraction', '3/4', '3/4', strict],
  ['equivalent fractions 3/4 and 6/8, accepted', 'fraction', '6/8', '3/4', loose],
  ['different fractions, accepted equivalents', 'fraction', '3/5', '3/4', loose],
  ['two mixed numbers, accepted', 'fraction', '1 2/4', '1 1/2', loose],
  ['two zeros, accepted', 'fraction', '0/5', '0/3', loose],
  ['a value that is not a fraction, accepted equivalents', 'fraction', 'x', '1/2', loose],
  ['different integers with the flag set', 'integer', '7', '8', loose],
  ['same decimal', 'decimal', '0.5', '0.5', strict],
];

const contracts = {
  parseReading: section(
    'parseReading',
    readingInputs.map(([name, input]) => {
      const json = plain(input);
      return { name, input: json, expect: parseReading(json) };
    }),
  ),
  matchesKey: section(
    'matchesKey',
    keyCases.map(([name, type, value, key, opts]) => ({ name, type, value, key, acceptEquivalentFractions: opts.acceptEquivalentFractions, expect: matchesKey(type, value, key, opts) })),
  ),
};

it('shared/vectors/registry.json is the task registry', () => {
  matchesVectorFile('registry.json', registry);
});

it('shared/vectors/contracts.json is parseReading and matchesKey', () => {
  matchesVectorFile('contracts.json', contracts);
});
