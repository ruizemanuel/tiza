// shared/test/parseTicket.test.ts
import { describe, expect, it } from 'vitest';
import {
  ANSWER_TYPES,
  PROMPT_MAX_CHARS,
  QUESTIONS_PER_TICKET,
  parseTicketContent,
  type TicketContent,
  type TicketProblem,
} from '../src/index';

/** Un ticket válido, con textos sin recortar y claves y respuestas sin canonizar. */
function raw() {
  return {
    topic: '  Fracciones ',
    grade: ' 5.º B',
    language: 'es',
    questions: [
      { n: 1, prompt: ' 1/2 + 1/3 ', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
      { n: 2, prompt: 'La mitad de 1, en decimal', type: 'decimal', key: '0,5', acceptEquivalentFractions: false },
      { n: 3, prompt: '1/4 + 1/4', type: 'fraction', key: '2 / 4', acceptEquivalentFractions: true },
      { n: 4, prompt: '¿Qué porcentaje es 1/4?', type: 'percent', key: '25 %', acceptEquivalentFractions: false },
    ] as Record<string, unknown>[],
    misconceptions: [
      { id: ' m1 ', name: 'Suma numeradores y denominadores ', explanation: 'Suma arriba con arriba.', hint: ' Buscar un denominador común.' },
      { id: 'm2', name: 'No simplifica', explanation: 'No reduce la fracción.', hint: 'Dividir por el mayor divisor común.' },
    ] as Record<string, unknown>[],
    errorMap: [
      { question: 1, answer: '2 / 5', misconceptionId: 'm1' },
      { question: 1, answer: '10/12', misconceptionId: ' m2' },
      { question: 3, answer: '2/8', misconceptionId: 'm1' },
    ] as Record<string, unknown>[],
    extra: 'se descarta',
  };
}

const parsed: TicketContent = {
  topic: 'Fracciones',
  grade: '5.º B',
  language: 'es',
  questions: [
    { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
    { n: 2, prompt: 'La mitad de 1, en decimal', type: 'decimal', key: '0.5', acceptEquivalentFractions: false },
    { n: 3, prompt: '1/4 + 1/4', type: 'fraction', key: '2/4', acceptEquivalentFractions: true },
    { n: 4, prompt: '¿Qué porcentaje es 1/4?', type: 'percent', key: '25', acceptEquivalentFractions: false },
  ],
  misconceptions: [
    { id: 'm1', name: 'Suma numeradores y denominadores', explanation: 'Suma arriba con arriba.', hint: 'Buscar un denominador común.' },
    { id: 'm2', name: 'No simplifica', explanation: 'No reduce la fracción.', hint: 'Dividir por el mayor divisor común.' },
  ],
  errorMap: [
    { question: 1, answer: '2/5', misconceptionId: 'm1' },
    { question: 1, answer: '10/12', misconceptionId: 'm2' },
    { question: 3, answer: '2/8', misconceptionId: 'm1' },
  ],
};

/** El resultado de parsear el ticket válido después de aplicarle un cambio. */
function problemsAfter(change: (t: ReturnType<typeof raw>) => void): TicketProblem[] | 'ok' {
  const t = raw();
  change(t);
  const r = parseTicketContent(t);
  return r.ok ? 'ok' : r.problems;
}

const problem = (path: string, code: TicketProblem['code']): TicketProblem => ({ path, code });

it('las constantes del contrato', () => {
  expect(ANSWER_TYPES).toEqual(['integer', 'decimal', 'fraction', 'percent', 'choice', 'word']);
  expect(QUESTIONS_PER_TICKET).toEqual({ min: 4, max: 5 });
  expect(PROMPT_MAX_CHARS).toBe(80);
});

describe('un ticket válido', () => {
  it('devuelve claves y respuestas del mapa canónicas, textos recortados y sin campos extra', () => {
    expect(parseTicketContent(raw())).toStrictEqual({ ok: true, ticket: parsed });
  });
  it('acepta 5 preguntas, 1 y 8 errores, un mapa vacío y un enunciado de 80 caracteres', () => {
    const r = parseTicketContent({
      ...raw(),
      questions: [
        ...raw().questions,
        { n: 5, prompt: 'x'.repeat(PROMPT_MAX_CHARS), type: 'choice', key: 'b)', acceptEquivalentFractions: false },
      ],
      errorMap: [],
    });
    expect(r.ok && r.ticket.questions[4]).toEqual({ n: 5, prompt: 'x'.repeat(80), type: 'choice', key: 'B', acceptEquivalentFractions: false });
    expect(r.ok && r.ticket.errorMap).toEqual([]);
    const one = raw().misconceptions.slice(0, 1);
    expect(problemsAfter((t) => ((t.misconceptions = one), (t.errorMap = t.errorMap.slice(0, 1))))).toBe('ok');
    const eight = Array.from({ length: 8 }, (_, i) => ({ id: `m${i + 1}`, name: 'n', explanation: 'e', hint: 'h' }));
    expect(problemsAfter((t) => (t.misconceptions = eight))).toBe('ok');
  });
  it('acceptEquivalentFractions queda en false si no es true', () => {
    const r = parseTicketContent({ ...raw(), questions: raw().questions.map((q) => ({ ...q, acceptEquivalentFractions: 'yes' })) });
    expect(r.ok && r.ticket.questions.map((q) => q.acceptEquivalentFractions)).toEqual([false, false, false, false]);
  });
  it('cuenta los caracteres del enunciado por punto de código', () => {
    const astral = String.fromCodePoint(0x1d465).repeat(PROMPT_MAX_CHARS); // 80 puntos de código, 160 unidades
    expect(problemsAfter((t) => (t.questions[0].prompt = astral))).toBe('ok');
  });
});

describe('un problema por código', () => {
  it.each([null, undefined, [], 'ticket', 7])('not_object: %s', (json) => {
    expect(parseTicketContent(json)).toEqual({ ok: false, problems: [problem('', 'not_object')] });
  });
  it.each(['', '   ', undefined, 5])('topic_missing: %s', (topic) => {
    expect(problemsAfter((t) => ((t as Record<string, unknown>).topic = topic))).toEqual([problem('topic', 'topic_missing')]);
  });
  it.each(['', ' ', null])('grade_missing: %s', (grade) => {
    expect(problemsAfter((t) => ((t as Record<string, unknown>).grade = grade))).toEqual([problem('grade', 'grade_missing')]);
  });
  it.each(['fr', 'ES', ' es', undefined])('language_invalid: %s', (language) => {
    expect(problemsAfter((t) => (t.language = language as never))).toEqual([problem('language', 'language_invalid')]);
  });
  it('question_count: 3 preguntas, 6 preguntas, o un no arreglo', () => {
    expect(problemsAfter((t) => t.questions.pop())).toEqual([problem('questions', 'question_count')]);
    const six = (t: ReturnType<typeof raw>) => {
      for (const n of [5, 6]) t.questions.push({ n, prompt: `p${n}`, type: 'integer', key: '1', acceptEquivalentFractions: false });
    };
    expect(problemsAfter(six)).toEqual([problem('questions', 'question_count')]);
    expect(problemsAfter((t) => ((t as Record<string, unknown>).questions = 'x'))).toEqual([
      problem('questions', 'question_count'),
      problem('errorMap[0].question', 'map_question'),
      problem('errorMap[1].question', 'map_question'),
      problem('errorMap[2].question', 'map_question'),
    ]);
  });
  it('question_number: fuera de orden, desde 0, faltante o como texto', () => {
    expect(problemsAfter((t) => ((t.questions[0].n = 2), (t.questions[1].n = 1)))).toEqual([
      problem('questions[0].n', 'question_number'),
      problem('questions[1].n', 'question_number'),
    ]);
    expect(problemsAfter((t) => t.questions.forEach((q, i) => (q.n = i)))).toEqual([0, 1, 2, 3].map((i) => problem(`questions[${i}].n`, 'question_number')));
    expect(problemsAfter((t) => delete t.questions[2].n)).toEqual([problem('questions[2].n', 'question_number')]);
    expect(problemsAfter((t) => (t.questions[3].n = '4'))).toEqual([problem('questions[3].n', 'question_number')]);
  });
  it.each(['', '  ', undefined, 3])('prompt_missing: %s', (prompt) => {
    expect(problemsAfter((t) => (t.questions[1].prompt = prompt))).toEqual([problem('questions[1].prompt', 'prompt_missing')]);
  });
  it('prompt_too_long: más de 80 caracteres después de recortar', () => {
    expect(problemsAfter((t) => (t.questions[1].prompt = 'x'.repeat(81)))).toEqual([problem('questions[1].prompt', 'prompt_too_long')]);
    expect(problemsAfter((t) => (t.questions[1].prompt = `  ${'x'.repeat(80)}  `))).toBe('ok');
  });
  it.each(['number', 'Integer', 'constructor', 'toString', '__proto__', 'hasOwnProperty', undefined])('type_invalid: %s', (type) => {
    expect(problemsAfter((t) => (t.questions[1].type = type))).toEqual([problem('questions[1].type', 'type_invalid')]);
  });
  it.each([
    ['integer', '1/2'],
    ['decimal', 'abc'],
    ['fraction', ''],
    ['choice', 'E'],
    ['word', 'dos palabras'],
    ['integer', 5],
    ['integer', undefined],
  ])('key_invalid_for_type: %s con clave %s', (type, key) => {
    expect(problemsAfter((t) => Object.assign(t.questions[1], { type, key }))).toEqual([problem('questions[1].key', 'key_invalid_for_type')]);
  });
  it('misconception_count: ninguno, 9, o un no arreglo', () => {
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `m${i + 1}`, name: 'n', explanation: 'e', hint: 'h' }));
    expect(problemsAfter((t) => (t.misconceptions = nine))).toEqual([problem('misconceptions', 'misconception_count')]);
    const none = (t: ReturnType<typeof raw>) => ((t.misconceptions = []), (t.errorMap = []));
    expect(problemsAfter(none)).toEqual([problem('misconceptions', 'misconception_count')]);
    const notArray = (t: ReturnType<typeof raw>) => (((t as Record<string, unknown>).misconceptions = {}), (t.errorMap = []));
    expect(problemsAfter(notArray)).toEqual([problem('misconceptions', 'misconception_count')]);
  });
  it('misconception_id: vacío, de más de 40 caracteres o repetido (se marca el repetido)', () => {
    const empty = (t: ReturnType<typeof raw>) => ((t.misconceptions[1].id = '  '), t.errorMap.splice(1, 1));
    expect(problemsAfter(empty)).toEqual([problem('misconceptions[1].id', 'misconception_id')]);
    const long = 'x'.repeat(41);
    expect(problemsAfter((t) => ((t.misconceptions[1].id = long), (t.errorMap[1].misconceptionId = long)))).toEqual([
      problem('misconceptions[1].id', 'misconception_id'),
    ]);
    const max = 'x'.repeat(40);
    expect(problemsAfter((t) => ((t.misconceptions[1].id = max), (t.errorMap[1].misconceptionId = max)))).toBe('ok');
    const repeated = (t: ReturnType<typeof raw>) => ((t.misconceptions[1].id = 'm1 '), (t.errorMap[1].misconceptionId = 'm1'));
    expect(problemsAfter(repeated)).toEqual([problem('misconceptions[1].id', 'misconception_id')]);
  });
  it.each(['name', 'explanation', 'hint'])('misconception_text: %s vacío', (field) => {
    expect(problemsAfter((t) => (t.misconceptions[0][field] = ' '))).toEqual([problem(`misconceptions[0].${field}`, 'misconception_text')]);
    expect(problemsAfter((t) => delete t.misconceptions[0][field])).toEqual([problem(`misconceptions[0].${field}`, 'misconception_text')]);
  });
  it('map_invalid: un mapa ausente o que no es arreglo; un arreglo vacío vale', () => {
    expect(problemsAfter((t) => ((t as Record<string, unknown>).errorMap = {}))).toEqual([problem('errorMap', 'map_invalid')]);
    expect(problemsAfter((t) => ((t as Record<string, unknown>).errorMap = null))).toEqual([problem('errorMap', 'map_invalid')]);
    expect(problemsAfter((t) => delete (t as Record<string, unknown>).errorMap)).toEqual([problem('errorMap', 'map_invalid')]);
    expect(problemsAfter((t) => (t.errorMap = []))).toBe('ok');
  });
  it.each([0, 5, 1.5, '1', undefined])('map_question: %s', (question) => {
    expect(problemsAfter((t) => (t.errorMap[0].question = question))).toEqual([problem('errorMap[0].question', 'map_question')]);
  });
  it.each(['abc', '', '  ', 5, undefined, '1/0'])('map_answer_invalid: %s', (answer) => {
    expect(problemsAfter((t) => (t.errorMap[0].answer = answer))).toEqual([problem('errorMap[0].answer', 'map_answer_invalid')]);
  });
  it('map_answer_invalid sin pregunta conocida: solo si no es un texto con algo', () => {
    expect(problemsAfter((t) => Object.assign(t.errorMap[0], { question: 9, answer: ' ' }))).toEqual([
      problem('errorMap[0].question', 'map_question'),
      problem('errorMap[0].answer', 'map_answer_invalid'),
    ]);
    expect(problemsAfter((t) => Object.assign(t.errorMap[0], { question: 9, answer: 'abc' }))).toEqual([problem('errorMap[0].question', 'map_question')]);
  });
  it('map_answer_is_key: igual a la clave, o equivalente con la equivalencia de la pregunta encendida', () => {
    expect(problemsAfter((t) => (t.errorMap[0].answer = ' 5 / 6'))).toEqual([problem('errorMap[0].answer', 'map_answer_is_key')]);
    expect(problemsAfter((t) => (t.errorMap[2].answer = '1/2'))).toEqual([problem('errorMap[2].answer', 'map_answer_is_key')]);
    // En la pregunta 1, con la equivalencia apagada, 10/12 no es la clave 5/6: el ticket válido ya lo trae.
  });
  it.each([' m3', '', undefined, 1])('map_misconception: %s', (misconceptionId) => {
    expect(problemsAfter((t) => (t.errorMap[0].misconceptionId = misconceptionId))).toEqual([problem('errorMap[0].misconceptionId', 'map_misconception')]);
  });
  it('map_duplicate: la misma respuesta canónica en la misma pregunta, o equivalente con la equivalencia encendida', () => {
    const same = (t: ReturnType<typeof raw>) => t.errorMap.push({ question: 1, answer: '2/5 ', misconceptionId: 'm2' });
    expect(problemsAfter(same)).toEqual([problem('errorMap[3]', 'map_duplicate')]);
    const equivalent = (t: ReturnType<typeof raw>) => t.errorMap.push({ question: 3, answer: '4/16', misconceptionId: 'm2' });
    expect(problemsAfter(equivalent)).toEqual([problem('errorMap[3]', 'map_duplicate')]);
    const otherQuestion = (t: ReturnType<typeof raw>) => t.errorMap.push({ question: 3, answer: '2/5', misconceptionId: 'm1' });
    expect(problemsAfter(otherQuestion)).toBe('ok');
    const notEquivalentHere = (t: ReturnType<typeof raw>) => t.errorMap.push({ question: 1, answer: '4/10', misconceptionId: 'm1' });
    expect(problemsAfter(notEquivalentHere)).toBe('ok'); // equivalencia apagada en la pregunta 1
  });
});

it('con varios errores, aparecen todos, en el orden del documento', () => {
  const r = parseTicketContent({
    topic: '',
    grade: '5.º B',
    language: 'fr',
    questions: [
      { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6' },
      { n: 3, prompt: '', type: 'constructor', key: '1' },
      'no soy una pregunta',
    ],
    misconceptions: [
      { id: 'm1', name: 'Suma numeradores y denominadores', explanation: '', hint: 'h' },
      { id: 'm1', name: 'Otra', explanation: 'e', hint: 'h' },
    ],
    errorMap: [
      { question: 1, answer: '5/6', misconceptionId: 'm9' },
      { question: 2, answer: 'x', misconceptionId: 'm1' },
      { question: 1, answer: '2/5', misconceptionId: 'm1' },
      { question: 1, answer: '2/5', misconceptionId: 'm1' },
    ],
  });
  expect(r).toEqual({
    ok: false,
    problems: [
      problem('topic', 'topic_missing'),
      problem('language', 'language_invalid'),
      problem('questions', 'question_count'),
      problem('questions[1].n', 'question_number'),
      problem('questions[1].prompt', 'prompt_missing'),
      problem('questions[1].type', 'type_invalid'),
      problem('questions[2].n', 'question_number'),
      problem('questions[2].prompt', 'prompt_missing'),
      problem('questions[2].type', 'type_invalid'),
      problem('misconceptions[0].explanation', 'misconception_text'),
      problem('misconceptions[1].id', 'misconception_id'),
      problem('errorMap[0].answer', 'map_answer_is_key'),
      problem('errorMap[0].misconceptionId', 'map_misconception'),
      problem('errorMap[3]', 'map_duplicate'),
    ],
  });
});
