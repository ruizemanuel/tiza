import type { AnswerType } from '../answers/types';
import { ANSWER_TYPES, PROMPT_MAX_CHARS } from '../tickets/types';

export type PrivacyClass = 'imagen_anonima' | 'texto_anonimo' | 'individual';
/** `prefer_on_device`: el modelo local si está disponible en este navegador y, si no, el de la nube (spec §6.7). */
export type Route = 'on_device' | 'cloud' | 'prefer_on_device';
export type TaskId =
  | 'read_box'
  | 'read_boxes_view'
  | 'arbitrate_box'
  | 'generate_ticket'
  | 'classify_errors'
  | 'plan_reteach'
  | 'student_note'
  | 'note_template'
  | 'class_message';
export type JsonSchema = Record<string, unknown>;

/**
 * Las rutas de cada tarea, como tipo: runTask acepta en `opts.route` solo las de la tarea, así una tarea `individual`
 * no se puede pedir por la nube ni por tipo (spec §7, "Registro de tareas"). `allowedRoutes` de TASKS es la misma lista
 * como valor: su tipo no admite otras.
 */
export interface TaskRoutes {
  read_box: 'on_device' | 'cloud';
  read_boxes_view: 'on_device' | 'cloud';
  arbitrate_box: 'cloud';
  generate_ticket: 'cloud';
  classify_errors: 'cloud';
  plan_reteach: 'cloud';
  student_note: 'on_device';
  note_template: 'cloud';
  class_message: 'prefer_on_device';
}

/** Las tareas que admiten la ruta R. */
export type TasksWithRoute<R extends Route> = { [K in TaskId]: R extends TaskRoutes[K] ? K : never }[TaskId];

export interface ReadBoxInput {
  type: AnswerType;
  language: 'es' | 'en';
}
export interface ReadBoxOutput {
  text: string;
}
export interface ReadBoxesViewInput {
  boxes: { n: number; type: AnswerType }[];
  language: 'es' | 'en';
}
export interface ReadBoxesViewOutput {
  answers: { box: number; text: string }[];
}

/** Lo que la nube recibe para escribir un ticket: del curso, solo el grado y el idioma; nunca un alumno. */
export interface GenerateTicketInput {
  topic: string;
  grade: string;
  language: 'es' | 'en';
  questionCount: 4 | 5;
}
/** El ticket tal como lo escribe el modelo. `answer` es la clave; `question`, el número de la pregunta desde 1. */
export interface GenerateTicketOutput {
  questions: { prompt: string; type: string; answer: string; acceptEquivalentFractions: boolean }[];
  misconceptions: { id: string; name: string; explanation: string; hint: string }[];
  errorMap: { question: number; answer: string; misconceptionId: string }[];
}

/**
 * Lo que la nube recibe para clasificar las respuestas que el ticket no previó: de cada pregunta, el enunciado, el
 * tipo, la clave y esas respuestas como texto; del ticket, sus errores sin la pista. Nunca un número de lista ni un
 * nombre.
 */
export interface ClassifyErrorsInput {
  language: 'es' | 'en';
  questions: { n: number; prompt: string; type: AnswerType; key: string; answers: string[] }[];
  misconceptions: { id: string; name: string; explanation: string }[];
}
/** Por respuesta: un error del ticket (`misconceptionId`) o uno nuevo (`newMisconception`). `question` es el `n`. */
export interface ClassifyErrorsOutput {
  items: {
    question: number;
    answer: string;
    misconceptionId: string | null;
    newMisconception: { name: string; explanation: string; hint: string } | null;
  }[];
}

/** Un error conceptual tal como lo describe el ticket, sin su id. */
export interface MisconceptionText {
  name: string;
  explanation: string;
  hint: string;
}

/**
 * Lo que la nube recibe para planificar el refuerzo: del ticket, el tema, el grado y los enunciados; de cada grupo, su
 * clave (`ready`, `m:<id>`, `close_look`), cuántos alumnos tiene y su error. Nunca un alumno.
 */
export interface PlanReteachInput {
  language: 'es' | 'en';
  topic: string;
  grade: string;
  questions: { n: number; prompt: string }[];
  groups: { key: string; size: number; misconception: MisconceptionText | null }[];
  includeNextTicket: boolean;
}
/** Por grupo, una actividad de 10 minutos y dos ejercicios; y el borrador del ticket siguiente, o null. */
export interface PlanReteachOutput {
  groups: { key: string; activity: string; exercises: [string, string] }[];
  nextTicket: GenerateTicketOutput | null;
}

/** Lo que muestra la nota de un alumno: sus aciertos en este ticket y los nombres de sus errores. */
export interface NoteFacts {
  correct: number;
  total: number;
  shown: string[];
  repeated: string[];
  overcome: string[];
}
/** La nota de un alumno, con su nombre y su historial: la tarea `individual`, que solo corre en el dispositivo. */
export interface StudentNoteInput {
  language: 'es' | 'en';
  studentName: string;
  facts: NoteFacts;
}
/** Una plantilla de nota para un grupo, sin nombres ni historial: la salida pone `{name}` donde va el nombre. */
export interface NoteTemplateInput {
  language: 'es' | 'en';
  groupKind: 'ready' | 'misconception' | 'close_look';
  misconception: MisconceptionText | null;
  total: number; // cuántas preguntas tiene el ticket
}
/**
 * El mensaje para todas las familias: el tema, cuántos entregaron de cuántos y cada grupo con su tamaño. `mistake`:
 * el nombre del grupo es el de un error que cometieron sus alumnos (un grupo `m:<id>`), nunca algo que lograron.
 */
export interface ClassMessageInput {
  language: 'es' | 'en';
  topic: string;
  submitted: number;
  total: number;
  groups: { label: string; size: number; mistake: boolean }[];
}
export interface TextOutput {
  text: string;
}

/** La entrada y la salida de cada tarea. */
export interface TaskIO {
  read_box: [ReadBoxInput, ReadBoxOutput];
  read_boxes_view: [ReadBoxesViewInput, ReadBoxesViewOutput];
  arbitrate_box: [ReadBoxInput, ReadBoxOutput];
  generate_ticket: [GenerateTicketInput, GenerateTicketOutput];
  classify_errors: [ClassifyErrorsInput, ClassifyErrorsOutput];
  plan_reteach: [PlanReteachInput, PlanReteachOutput];
  student_note: [StudentNoteInput, TextOutput];
  note_template: [NoteTemplateInput, TextOutput];
  class_message: [ClassMessageInput, TextOutput];
}

export interface TaskDef<I, O, R extends Route = Route> {
  id: TaskId;
  privacy: PrivacyClass;
  allowedRoutes: readonly R[];
  system: string;
  userText(input: I): string;
  schema(input: I): JsonSchema;
  inputLanguages(input: I): string[];
  /**
   * Devuelve el objeto con su tipo, o null si su forma no es la del esquema. No mira los valores, salvo en las notas, las
   * plantillas y el mensaje del curso: un texto con un marcador copiado de las instrucciones también es null.
   */
  parseOutput(json: object): O | null;
}

const SYSTEM =
  'You read handwriting in photos of school answer boxes. Transcribe exactly what is handwritten inside each box. ' +
  'Keep the original notation. Do not solve, correct, complete or explain anything. ' +
  'Ignore printed borders and printed labels. If a box is empty, answer with an empty string.';

function typeHint(type: AnswerType, language: 'es' | 'en'): string {
  switch (type) {
    case 'integer':
      return 'The box contains a whole number written by hand. Transcribe the digits.';
    case 'decimal':
      return 'The box contains a decimal number written by hand, with a comma or a point. Transcribe it with the same separator.';
    case 'fraction':
      return 'The box contains a fraction written by hand, possibly stacked vertically or with a whole part. Transcribe it as numerator/denominator, for example 3/4 or 1 1/2.';
    case 'percent':
      return 'The box contains a percentage written by hand. Transcribe the number and the % sign if it is there.';
    case 'choice':
      return 'The box contains one capital letter: A, B, C or D.';
    case 'word':
      return `The box contains one handwritten word in ${language === 'es' ? 'Spanish' : 'English'}. Transcribe it letter by letter.`;
  }
}

function inputLanguages(input: { language: 'es' | 'en' }): string[] {
  return input.language === 'es' ? ['en', 'es'] : ['en'];
}

function readBoxSchema(input: ReadBoxInput): JsonSchema {
  const text = input.type === 'choice' ? { type: 'string', enum: ['A', 'B', 'C', 'D', ''] } : { type: 'string' };
  return { type: 'object', properties: { text }, required: ['text'] };
}

/** `box` solo admite las posiciones 1..n de la imagen, de izquierda a derecha (también en la vista invertida). */
function readBoxesViewSchema(input: ReadBoxesViewInput): JsonSchema {
  const positions = Array.from({ length: input.boxes.length }, (_, i) => i + 1);
  return {
    type: 'object',
    properties: {
      answers: {
        type: 'array',
        items: {
          type: 'object',
          properties: { box: { type: 'integer', enum: positions }, text: { type: 'string' } },
          required: ['box', 'text'],
        },
      },
    },
    required: ['answers'],
  };
}

/** Un objeto con `text` cadena: la salida de las lecturas de un casillero. Las tareas de texto suman parseCleanText. */
function parseText(json: object): ReadBoxOutput | null {
  return typeof (json as { text?: unknown }).text === 'string' ? (json as ReadBoxOutput) : null;
}

function parseReadBoxesView(json: object): ReadBoxesViewOutput | null {
  const answers = (json as { answers?: unknown }).answers;
  if (!Array.isArray(answers)) return null;
  const wellFormed = answers.every(
    (entry: unknown) =>
      typeof entry === 'object' &&
      entry !== null &&
      Number.isInteger((entry as { box?: unknown }).box) &&
      typeof (entry as { text?: unknown }).text === 'string',
  );
  return wellFormed ? (json as ReadBoxesViewOutput) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Escribir un ticket

const TICKET_SYSTEM =
  'You write short exit tickets for math teachers of grades 4 to 8. An exit ticket has a few quick questions that ' +
  'students answer on paper at the end of a lesson, so the teacher sees what the class understood and which ' +
  'misconceptions to reteach. Answer only with JSON that follows the schema.';

/** Una línea por tipo de respuesta; van en el orden de ANSWER_TYPES. */
const TYPE_LINES: Record<AnswerType, string> = {
  integer: 'a whole number, such as 12 or -3.',
  decimal: 'a decimal number, such as 0.75 or 2.5.',
  fraction:
    'a fraction or a mixed number, such as 3/4 or 1 1/2. Set acceptEquivalentFractions to true when an equivalent fraction, such as 6/8 for 3/4, also counts as correct; for every other type it is false.',
  percent: 'a percentage, such as 25%.',
  choice: 'one letter from A to D; the prompt itself lists the four options.',
  word: 'one word, with no spaces or digits.',
};

const LANGUAGE_NAMES: Record<GenerateTicketInput['language'], string> = { es: 'Spanish', en: 'English' };

/** Los tipos de respuesta de un ticket, con su línea. Los usan escribir un ticket y el ticket siguiente del plan. */
const TICKET_TYPES: readonly string[] = [
  'Each question has one of these answer types:',
  ...ANSWER_TYPES.map((type) => `- ${type}: ${TYPE_LINES[type]}`),
];

/** Las reglas de un ticket, sin la del idioma, que cada tarea pone al final de las suyas. */
const TICKET_RULES: readonly string[] = [
  `- Each question is answered with a single short value of its type, and its prompt is at most ${PROMPT_MAX_CHARS} characters long. The answer field holds the correct answer.`,
  '- List from 2 to 6 misconceptions, most frequent first. Each has a short id (such as m1), a short name, a one-line explanation and a hint to reteach it.',
  `- A choice question lists its four options inside its prompt as "A) … B) … C) … D) …", and the whole prompt stays within ${PROMPT_MAX_CHARS} characters.`,
  '- For each question, give from 1 to 3 predictable wrong answers in errorMap, each linked to one misconception by its id. Questions are numbered from 1, in order.',
  "- Each predictable wrong answer is a valid value of the question's type and different from the correct answer; for a fraction question that accepts equivalent fractions, it is not equivalent to it either.",
];

function generateTicketText(input: GenerateTicketInput): string {
  const language = LANGUAGE_NAMES[input.language];
  return [
    'Write an exit ticket.',
    `Topic: ${input.topic}`,
    `Grade: ${input.grade}`,
    `Language: ${language}`,
    `Number of questions: ${input.questionCount}`,
    '',
    ...TICKET_TYPES,
    '',
    'Rules:',
    ...TICKET_RULES,
    `- Write all the content in ${language}, the language of the class.`,
    spellingRule(input.language),
  ].join('\n');
}

const STRING = { type: 'string' } as const;

/**
 * `questions` lleva exactamente `questionCount` elementos, y `type`, uno de los seis tipos: la nube respeta `enum`,
 * `minItems` y `maxItems` (docs/validaciones-arranque.md). Los valores los revisa después parseTicketContent.
 */
function generateTicketSchema(input: GenerateTicketInput): JsonSchema {
  return ticketSchema(input.questionCount);
}

/** El esquema de un ticket de `count` preguntas: el de generate_ticket y el del ticket siguiente del plan. */
function ticketSchema(count: number): JsonSchema {
  const positions = Array.from({ length: count }, (_, i) => i + 1);
  return {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        minItems: count,
        maxItems: count,
        items: {
          type: 'object',
          properties: {
            prompt: STRING,
            type: { type: 'string', enum: [...ANSWER_TYPES] },
            answer: STRING,
            acceptEquivalentFractions: { type: 'boolean' },
          },
          required: ['prompt', 'type', 'answer', 'acceptEquivalentFractions'],
        },
      },
      misconceptions: {
        type: 'array',
        minItems: 2,
        maxItems: 6,
        items: {
          type: 'object',
          properties: { id: STRING, name: STRING, explanation: STRING, hint: STRING },
          required: ['id', 'name', 'explanation', 'hint'],
        },
      },
      errorMap: {
        type: 'array',
        items: {
          type: 'object',
          properties: { question: { type: 'integer', enum: positions }, answer: STRING, misconceptionId: STRING },
          required: ['question', 'answer', 'misconceptionId'],
        },
      },
    },
    required: ['questions', 'misconceptions', 'errorMap'],
  };
}

type Shape = Record<string, 'string' | 'boolean' | 'integer'>;

/** Un objeto con cada campo de `shape` de su tipo. Admite claves de más. */
function hasShape(value: unknown, shape: Shape): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.entries(shape).every(([field, kind]) => {
      const v = (value as Record<string, unknown>)[field];
      return kind === 'integer' ? Number.isInteger(v) : typeof v === kind;
    })
  );
}

/** Un arreglo de objetos con cada campo de `shape` de su tipo. Admite claves de más. */
function arrayOf(value: unknown, shape: Shape): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every((item: unknown) => hasShape(item, shape));
}

function parseGenerateTicket(json: object): GenerateTicketOutput | null {
  const out = json as Record<string, unknown>;
  const ok =
    arrayOf(out.questions, { prompt: 'string', type: 'string', answer: 'string', acceptEquivalentFractions: 'boolean' }) &&
    arrayOf(out.misconceptions, { id: 'string', name: 'string', explanation: 'string', hint: 'string' }) &&
    arrayOf(out.errorMap, { question: 'integer', answer: 'string', misconceptionId: 'string' });
  return ok ? (json as GenerateTicketOutput) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Clasificar las respuestas imprevistas

const CLASSIFY_SYSTEM =
  'You help math teachers of grades 4 to 8 understand the wrong answers on their exit tickets. For each wrong ' +
  'answer, you find the misconception that most likely explains it. Answer only with JSON that follows the schema.';

/** Cada respuesta entre comillas, como en JSON: así se ve dónde empieza y dónde termina. */
function quoted(text: string): string {
  return JSON.stringify(text);
}

function classifyErrorsText(input: ClassifyErrorsInput): string {
  const language = LANGUAGE_NAMES[input.language];
  return [
    'Classify the wrong answers that an exit ticket did not foresee.',
    `Language: ${language}`,
    '',
    'The misconceptions of the ticket, by id:',
    ...input.misconceptions.map((m) => `- ${m.id}: ${m.name}. ${m.explanation}`),
    '',
    'The questions, each with its correct answer and the wrong answers to classify:',
    ...input.questions.flatMap((q) => [
      `Question ${q.n} (${q.type}): ${q.prompt}`,
      `Correct answer: ${quoted(q.key)}`,
      `Wrong answers: ${q.answers.map(quoted).join(', ')}`,
    ]),
    '',
    'Rules:',
    '- Return one item for each wrong answer, with the number of its question and the answer exactly as listed, without the quotes.',
    '- If one of the misconceptions of the ticket explains the answer, set misconceptionId to its id and newMisconception to null.',
    '- If none of them explains it, set misconceptionId to null and describe in newMisconception the misconception that most likely explains it: a short name, a one-line explanation and a hint to reteach it.',
    `- Write all the content in ${language}, the language of the class.`,
    spellingRule(input.language),
  ].join('\n');
}

const NULL = { type: 'null' } as const;

/** El esquema o null. La API de Gemini admite `anyOf` y el tipo `null` en `responseJsonSchema`. */
function orNull(schema: JsonSchema): JsonSchema {
  return { anyOf: [schema, NULL] };
}

/** `question` solo admite las preguntas de la entrada, y `misconceptionId`, los ids del ticket o null. */
function classifyErrorsSchema(input: ClassifyErrorsInput): JsonSchema {
  const ids = input.misconceptions.map((m) => m.id);
  return {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'integer', enum: input.questions.map((q) => q.n) },
            answer: STRING,
            // Un enum vacío no es un esquema válido: sin errores en el ticket, solo null.
            misconceptionId: ids.length > 0 ? orNull({ type: 'string', enum: ids }) : NULL,
            newMisconception: orNull({
              type: 'object',
              properties: { name: STRING, explanation: STRING, hint: STRING },
              required: ['name', 'explanation', 'hint'],
            }),
          },
          required: ['question', 'answer', 'misconceptionId', 'newMisconception'],
        },
      },
    },
    required: ['items'],
  };
}

/** Solo la forma: que los pares estén en la entrada y los ids en el ticket lo revisa quien guarda las sugerencias. */
function parseClassifyErrors(json: object): ClassifyErrorsOutput | null {
  const items = (json as { items?: unknown }).items;
  const ok =
    arrayOf(items, { question: 'integer', answer: 'string' }) &&
    items.every(
      (item) =>
        (item.misconceptionId === null || typeof item.misconceptionId === 'string') &&
        (item.newMisconception === null || hasShape(item.newMisconception, { name: 'string', explanation: 'string', hint: 'string' })),
    );
  return ok ? (json as ClassifyErrorsOutput) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Actuar: el plan de refuerzo, las notas y el mensaje del curso (spec §6.7)

/** Un error conceptual en una línea: el nombre entre comillas, la explicación y la pista. */
function misconceptionLine(m: MisconceptionText): string {
  return `${quoted(m.name)}. ${m.explanation} Hint to reteach it: ${m.hint}`;
}

/** Qué significa un grupo sin error conceptual, por su clave. */
const GROUP_MEANING: Record<string, string> = {
  ready: 'every answer was correct.',
  close_look: 'half or more of their answers were blank or illegible, or their errors matched no misconception of the ticket.',
};

function students(count: number): string {
  return `${count} ${count === 1 ? 'student' : 'students'}`;
}

const PLAN_SYSTEM =
  'You help math teachers of grades 4 to 8 reteach after an exit ticket: for each group of students who share a ' +
  'result, you plan a short activity and exercises for the next class. Answer only with JSON that follows the schema.';

function planReteachText(input: PlanReteachInput): string {
  const language = LANGUAGE_NAMES[input.language];
  const count = input.questions.length;
  const keys = input.groups.map((g) => g.key);
  return [
    'Write a reteach plan for the next class, after an exit ticket.',
    `Topic: ${input.topic}`,
    `Grade: ${input.grade}`,
    `Language: ${language}`,
    '',
    'The questions of the exit ticket:',
    ...input.questions.map((q) => `- Question ${q.n}: ${q.prompt}`),
    '',
    'The groups of students, by key, with how many students are in each:',
    ...input.groups.map((g) => {
      const meaning = g.misconception ? `the misconception ${misconceptionLine(g.misconception)}` : (GROUP_MEANING[g.key] ?? 'a group of the class.');
      return `- ${g.key} (${students(g.size)}): ${meaning}`;
    }),
    '',
    'Rules:',
    '- Return one entry per group, with its key: an activity of about 10 minutes and exactly two exercises.',
    // Solo las clases de grupo que hay: una regla sobre un grupo ausente invita a escribir de más.
    ...(keys.includes('ready') ? ["- The ready group's activity moves forward from the topic."] : []),
    ...(keys.some((key) => key.startsWith('m:')) ? ["- Each misconception group's activity reteaches its misconception, building on its hint."] : []),
    ...(keys.includes('close_look') ? ["- The close_look group's activity finds out what each of its students understands."] : []),
    '- Each exercise is one short task that the students can do on paper.',
    input.includeNextTicket
      ? `- In nextTicket, write the next exit ticket on the same topic, with ${count} questions, to check whether the misconceptions of the groups were overcome. It follows the rules of an exit ticket, below.`
      : '- Set nextTicket to null.',
    `- Write all the content in ${language}, the language of the class${input.includeNextTicket ? ', the next exit ticket included' : ''}.`,
    spellingRule(input.language),
    ...(input.includeNextTicket ? ['', 'The next exit ticket:', ...TICKET_TYPES, '', 'Its rules:', ...TICKET_RULES, spellingRule(input.language)] : []),
  ].join('\n');
}

/** Un plan por grupo, con las claves de la entrada y dos ejercicios; el ticket siguiente con las preguntas de este. */
function planReteachSchema(input: PlanReteachInput): JsonSchema {
  const keys = input.groups.map((g) => g.key);
  return {
    type: 'object',
    properties: {
      groups: {
        type: 'array',
        minItems: keys.length,
        maxItems: keys.length,
        items: {
          type: 'object',
          properties: {
            // Un enum vacío no es un esquema válido: sin grupos, cualquier clave (la página no lo pide sin grupos).
            key: keys.length > 0 ? { type: 'string', enum: keys } : STRING,
            activity: STRING,
            exercises: { type: 'array', minItems: 2, maxItems: 2, items: STRING },
          },
          required: ['key', 'activity', 'exercises'],
        },
      },
      nextTicket: input.includeNextTicket ? ticketSchema(input.questions.length) : NULL,
    },
    required: ['groups', 'nextTicket'],
  };
}

/** Solo la forma: cada grupo con su clave, su actividad y dos ejercicios; el ticket siguiente, con la de generate_ticket. */
function parsePlanReteach(json: object): PlanReteachOutput | null {
  const out = json as Record<string, unknown>;
  const groups =
    arrayOf(out.groups, { key: 'string', activity: 'string' }) &&
    out.groups.every((g) => Array.isArray(g.exercises) && g.exercises.length === 2 && g.exercises.every((e: unknown) => typeof e === 'string'));
  const next = out.nextTicket;
  const nextTicket = next === null || (typeof next === 'object' && next !== null && parseGenerateTicket(next) !== null);
  return groups && nextTicket ? (json as PlanReteachOutput) : null;
}

/**
 * La regla de ortografía de un texto generado, en una línea: en español, con sus tildes y la ñ. Sin ella, los modelos
 * escribían "fraccion" o "rectangulo" (prueba en Chrome con Gemini Nano y en la nube, 21 nov).
 */
function spellingRule(language: 'es' | 'en'): string {
  return language === 'es'
    ? '- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación).'
    : '- Spell every word as English is normally written.';
}

/**
 * Cómo se nombra el ticket en una nota o en el mensaje al curso: "el ticket de hoy", un ticket de salida corto, nunca un
 * examen. En castellano, las notas y el mensaje decían "examen final" o "examen de salida" (sesión 11).
 */
export function ticketNameRule(): string {
  return `- Call it "today's exit ticket" (in Spanish, "el ticket de hoy"): it is a short exit ticket, never an exam, a test or a final, so never write "examen", "prueba" or "evaluación".`;
}

/**
 * La voz del docente: el texto no sabe su género. En español, cuando escribe por el docente, sin palabras que cambian
 * con el género ("Estoy muy orgulloso", sesión 11). En inglés la primera persona no cambia con el género: null.
 */
export function teacherVoiceRule(language: 'es' | 'en'): string | null {
  return language === 'es'
    ? `- When you write as the teacher, never use a word whose form depends on the teacher's gender, such as orgulloso or orgullosa, or contento or contenta: write "me alegra", "es una alegría" or "felicitaciones" instead.`
    : null;
}

/** Las reglas de una nota o del mensaje al curso que van junto a la de ortografía: el nombre del ticket y la voz del docente. */
function familyTextRules(language: 'es' | 'en'): string[] {
  const voice = teacherVoiceRule(language);
  return voice ? [ticketNameRule(), voice] : [ticketNameRule()];
}

/** Una lista de nombres de errores entre comillas. */
function names(list: readonly string[]): string {
  return list.map(quoted).join(', ');
}

/**
 * Las reglas de un texto para familias que nombra errores: un error nunca es un logro, y se nombra solo como algo que
 * `ways` dice (lo que la clase o el alumno va a trabajar para corregir; "practicar" junto a un error se leía como
 * practicar el error). Gemini Nano escribió en el mensaje de la demo que la clase usó la estrategia de "reconocer
 * cuándo un denominador mayor indica una fracción mayor", que es el error m2, y anunció para mañana una frase que se
 * leía como el error m1 (tarea 18, 21 nov).
 */
function mistakeRules(ways: string): string[] {
  return [
    '- A mistake is never a skill, a strategy or an achievement: never present one as such.',
    `- Name a mistake only as something ${ways}, in plain words that cannot be read as doing it. If you cannot name it that way, do not name the mistakes.`,
  ];
}

/**
 * La regla del género en una nota: el texto no lo sabe y no lo adivina. `who` es cómo se nombra al alumno (`name`, o
 * `{name}` en una plantilla). Gemini Nano escribió "She answered…" para Ava y "He seems…" para Finn, nombres ficticios
 * de la demo (tarea 18, 21 nov). En español, tampoco las palabras que cambian con el género del alumno.
 */
function genderRule(language: 'es' | 'en', who: string): string {
  return language === 'es'
    ? `- The student's gender is not known, so never guess it: refer to the student by ${who} or with neutral wording, and never use a word whose form depends on the student's gender, such as él or ella, contento or contenta, or el alumno or la alumna.`
    : `- The student's gender is not known, so never guess it: refer to the student by ${who} or as "they", and never use he, she, him, her, his or hers for the student.`;
}

/**
 * Las reglas de una nota, la de un alumno o la plantilla de un grupo (`template`: su único hueco es `{name}`). La
 * última pide solo la nota: un modelo local copiaba en la nota una instrucción condicional entre corchetes
 * ("[… if any, otherwise …]").
 */
function noteRules(language: 'es' | 'en', template: boolean): string[] {
  return [
    '- Write two or three sentences for the student and their family: warm, specific and in plain words.',
    genderRule(language, template ? '{name}' : 'name'),
    '- Use only the facts listed here: do not invent scores, grades or other students.',
    `- Write the note in ${LANGUAGE_NAMES[language]}, the language of the class.`,
    spellingRule(language),
    ...familyTextRules(language),
    // Gemini Nano cerraba algunas notas como una carta, con "Sincerely, [Teacher's Name]" (tarea 18, F6).
    "- Write it as plain sentences, not as a letter or a greeting card: no sign-off, no signature and no teacher's name. End the note with its last sentence.",
    template
      ? '- Write only the note itself, in plain sentences, with {name} as its only blank: no brackets or notes to the teacher.'
      : '- Write only the note itself, in plain sentences: no brackets, notes to the teacher or blanks to fill in.',
  ];
}

const NOTE_SYSTEM =
  'You help math teachers of grades 4 to 8 write short, warm notes about an exit ticket for a student and their ' +
  'family. Answer only with JSON that follows the schema.';

/**
 * La nota de un alumno, armada solo con sus hechos: cada lista de errores, y la regla que pide hablar de ella, va solo
 * si no está vacía. El texto nunca lleva una instrucción condicional que el modelo pueda copiar en la nota.
 */
function studentNoteText(input: StudentNoteInput): string {
  const { facts } = input;
  const shown = facts.shown.length > 0;
  const repeated = facts.repeated.length > 0;
  const overcome = facts.overcome.length > 0;
  return [
    'Write a note about an exit ticket for one student and their family.',
    `Student: ${input.studentName}`,
    `Language: ${LANGUAGE_NAMES[input.language]}`,
    `Result: ${facts.correct} of ${facts.total} questions correct.`,
    ...(shown ? [`Misconceptions shown on this ticket: ${names(facts.shown)}`] : []),
    ...(repeated ? [`Misconceptions repeated from an earlier ticket: ${names(facts.repeated)}`] : []),
    ...(overcome ? [`Misconceptions from an earlier ticket not shown this time: ${names(facts.overcome)}`] : []),
    '',
    'Rules:',
    '- Call the student by the name given above, and say the result.',
    // Una sola manera de nombrar un error, la de mistakeRules: como algo que trabajar para corregir.
    ...(shown ? ['- Name each misconception shown on this ticket, only as something the student will work on correcting.'] : []),
    // "Keeps practicing each repeated misconception" se leía como practicar el error mismo.
    ...(repeated ? ['- Say that the student is still working to correct each repeated misconception.'] : []),
    ...(overcome ? ['- Say, as progress, that the student no longer showed each misconception from an earlier ticket.'] : []),
    ...(shown || repeated || overcome ? mistakeRules(`the student will work on correcting${overcome ? ', or no longer makes' : ''}`) : []),
    ...noteRules(input.language, false),
  ].join('\n');
}

const TEMPLATE_SYSTEM =
  'You help math teachers of grades 4 to 8 write short, warm note templates about an exit ticket: one template for ' +
  'every student of a group and their family. Answer only with JSON that follows the schema.';

function noteTemplateGroup(input: NoteTemplateInput): string {
  switch (input.groupKind) {
    case 'ready':
      return `every student in it answered all ${input.total} questions correctly.`;
    case 'misconception':
      return input.misconception ? `its students showed the misconception ${misconceptionLine(input.misconception)}` : 'its students showed a misconception of the ticket.';
    case 'close_look':
      return 'half or more of the answers of its students were blank or illegible, or their errors matched no misconception of the ticket.';
  }
}

function noteTemplateText(input: NoteTemplateInput): string {
  return [
    'Write a note template about an exit ticket for the students of one group and their families.',
    `Language: ${LANGUAGE_NAMES[input.language]}`,
    `Questions on the ticket: ${input.total}`,
    `The group: ${noteTemplateGroup(input)}`,
    '',
    'Rules:',
    "- Write {name} wherever the student's name goes, at least once: it is filled in later, on the teacher's device. Use no other placeholder.",
    ...(input.groupKind === 'misconception' ? mistakeRules('the student will work on correcting') : []),
    ...noteRules(input.language, true),
  ].join('\n');
}

const MESSAGE_SYSTEM =
  'You help math teachers of grades 4 to 8 write short messages about an exit ticket for all the families of a ' +
  'class. Answer only with JSON that follows the schema.';

/**
 * El mensaje para las familias, atado a los conteos: los grupos son los que tienen resultado, y los que entregaron sin
 * resultado todavía (falta leerlos o revisarlos) se cuentan aparte y no son un resultado. Un modelo local escribió
 * "la mayoría comprendió" con 1 alumno listo, 1 para mirar de cerca y 4 sin resultado. El grupo de un error lleva al
 * lado que es un error de esos alumnos, y las reglas de los errores van solo si hay alguno (ver mistakeRules).
 */
function classMessageText(input: ClassMessageInput): string {
  const language = LANGUAGE_NAMES[input.language];
  const withResult = input.groups.reduce((sum, g) => sum + g.size, 0);
  const pending = Math.max(0, input.submitted - withResult);
  const mistakes = input.groups.some((g) => g.mistake);
  return [
    'Write a message about an exit ticket for all the families of a class.',
    `Topic: ${input.topic}`,
    `Language: ${language}`,
    `Students who submitted the ticket: ${input.submitted} of ${input.total}`,
    `Students with a result so far: ${withResult}`,
    ...(pending > 0 ? [`Students still being read or reviewed, with no result yet: ${pending}`] : []),
    'The groups of the students with a result, with how many students are in each:',
    ...input.groups.map((g) => `- ${quoted(g.label)}: ${g.size}${g.mistake ? ' (a mistake these students made, not a skill)' : ''}`),
    '',
    'Rules:',
    '- Write three to five sentences about the class as a whole: never name or single out a student.',
    '- Keep to these counts and groups: do not say how well the class, or most of it, understood beyond what they show.',
    ...(pending > 0 ? ['- The students still being read or reviewed have no result yet: say nothing about how they did.'] : []),
    '- Say what the class will work on next, based on the groups.',
    ...(mistakes ? mistakeRules('the class will work on correcting') : []),
    '- Use only the facts listed here: do not invent scores, grades or other numbers.',
    `- Write the message in ${language}, the language of the class.`,
    spellingRule(input.language),
    ...familyTextRules(input.language),
    '- Write only the message itself, in plain sentences: no brackets or blanks to fill in.',
  ].join('\n');
}

/** Una salida de texto: la de las notas, las plantillas y el mensaje del curso. */
function textSchema(): JsonSchema {
  return { type: 'object', properties: { text: STRING }, required: ['text'] };
}

const BRACKETED = /\[[^\]]*\]/;
const BRACED = /\{[^}]*\}/g;

/** Una línea que es solo un hueco entre corchetes: "[Teacher's Name]". */
const PLACEHOLDER_LINE = /^\[[^\]\n]*\]$/;
/** La despedida de una carta, al comienzo de una línea, en inglés o en español: "Sincerely", "Atentamente"… */
const CLOSING =
  /^(?:sincerely(?: yours)?|yours (?:sincerely|truly)|best(?: regards| wishes)?|kind regards|warm(?:est)? regards|regards|warmly|warm wishes|atentamente|cordialmente|un (?:cordial |afectuoso )?saludo|saludos(?: cordiales)?|cari[ñn]os|con cari[ñn]o)(?![\p{L}])/iu;
/** Un nombre propio de hasta cuatro palabras, cada una con mayúscula: "Ms. Lopez", "Sra. López". Sin la bandera i. */
const NAME = /^\p{Lu}[\p{L}.'’-]*(?:\s+\p{Lu}[\p{L}.'’-]*){0,3}$/u;

/** Lo que sigue a la fórmula de despedida con que empieza `line`, sin espacios; null si no empieza con una. */
function afterClosing(line: string): string | null {
  const head = CLOSING.exec(line);
  return head ? line.slice(head[0].length).trim() : null;
}

/** Si `line` es solo la fórmula, sin nombre ni hueco: "Best,", "Saludos". */
function bareClosing(line: string): boolean {
  const rest = afterClosing(line);
  return rest !== null && /^[,.!]?$/.test(rest);
}

/**
 * Si `line` es entera una despedida: la fórmula sola ("Sincerely,", "Saludos cordiales."), con un hueco
 * ("Sincerely, [Teacher's Name]", "Regards [Teacher]") o con una coma y un nombre ("Best, Ms. Lopez"). "Saludos a la
 * familia." no lo es.
 */
function isSignOff(line: string): boolean {
  const rest = afterClosing(line);
  if (rest === null) return false;
  if (/^[,.!]?$/.test(rest)) return true;
  if (PLACEHOLDER_LINE.test(rest.replace(/^[,.!]?\s*/, ''))) return true;
  return rest.startsWith(',') && NAME.test(rest.slice(1).trim());
}

/**
 * El texto sin la despedida de carta con que termina, si la tiene: las últimas líneas que son solo un hueco
 * ("[Teacher's Name]", "[School Name]"), y después una línea de despedida (isSignOff), o una fórmula sola seguida de
 * una línea con un nombre ("Best," y "Ms. Lopez"), o una despedida al final de la última frase ("¡Sigue así!
 * Sincerely, [Teacher's Name]"). Lo demás queda igual. Gemini Nano firmaba así algunas notas (tarea 18, F6).
 */
function withoutSignOff(text: string): string {
  const lines = text.trimEnd().split('\n');
  const at = (i: number) => lines[i].trim();
  let end = lines.length;
  const skipBlank = () => {
    while (end > 0 && at(end - 1) === '') end--;
  };
  while (end > 0 && PLACEHOLDER_LINE.test(at(end - 1))) {
    end--;
    skipBlank();
  }
  if (end > 0 && isSignOff(at(end - 1))) {
    end--;
  } else if (end > 1 && NAME.test(at(end - 1)) && bareClosing(at(end - 2))) {
    end -= 2;
  } else if (end > 0) {
    // Una despedida pegada a la última frase: lo que sigue a un fin de frase es entero una despedida.
    const last = lines[end - 1];
    for (const boundary of last.matchAll(/[.!?…]\s+/gu)) {
      const cut = boundary.index + boundary[0].length;
      if (isSignOff(last.slice(cut).trim())) {
        lines[end - 1] = last.slice(0, boundary.index + 1);
        break;
      }
    }
  }
  skipBlank();
  return end === lines.length && lines.join('\n') === text.trimEnd() ? text : lines.slice(0, end).join('\n').trimEnd();
}

/**
 * Un texto para una familia, sin marcadores: un tramo entre corchetes, o entre llaves salvo las de `allowed` (`{name}`
 * en una plantilla), es una instrucción o un hueco que el modelo copió, y la salida es mala (runTask: `bad_json`).
 * Antes se quita la despedida de carta del final (withoutSignOff), con su firma o su hueco: un corchete en cualquier
 * otro lugar sigue siendo una salida mala, y también un texto que era solo la despedida.
 */
function parseCleanText(allowed: readonly string[]): (json: object) => TextOutput | null {
  return (json) => {
    const out = parseText(json);
    if (!out) return null;
    const text = withoutSignOff(out.text);
    if (text !== out.text && text.trim() === '') return null;
    if (BRACKETED.test(text)) return null;
    if (!(text.match(BRACED) ?? []).every((marker) => allowed.includes(marker))) return null;
    return text === out.text ? out : { ...out, text };
  };
}

// ---------------------------------------------------------------------------------------------------------------

export const TASKS: { [K in TaskId]: TaskDef<TaskIO[K][0], TaskIO[K][1], TaskRoutes[K]> } = {
  read_box: {
    id: 'read_box',
    privacy: 'imagen_anonima',
    allowedRoutes: ['on_device', 'cloud'],
    system: SYSTEM,
    userText: (input) => typeHint(input.type, input.language),
    schema: readBoxSchema,
    inputLanguages,
    parseOutput: parseText,
  },
  read_boxes_view: {
    id: 'read_boxes_view',
    privacy: 'imagen_anonima',
    allowedRoutes: ['on_device', 'cloud'],
    system: SYSTEM,
    userText: (input) =>
      [
        `This image shows ${input.boxes.length} answer boxes in a row. Box 1 is the leftmost. Number the boxes from 1 to ${input.boxes.length}.`,
        ...input.boxes.map((b) => `Box ${b.n}: ${typeHint(b.type, input.language)}`),
        'Return one entry per box.',
      ].join(' '),
    schema: readBoxesViewSchema,
    inputLanguages,
    parseOutput: parseReadBoxesView,
  },
  arbitrate_box: {
    id: 'arbitrate_box',
    privacy: 'imagen_anonima',
    allowedRoutes: ['cloud'],
    system: SYSTEM,
    userText: (input) => typeHint(input.type, input.language),
    schema: readBoxSchema,
    inputLanguages,
    parseOutput: parseText,
  },
  generate_ticket: {
    id: 'generate_ticket',
    privacy: 'texto_anonimo',
    allowedRoutes: ['cloud'],
    system: TICKET_SYSTEM,
    userText: generateTicketText,
    schema: generateTicketSchema,
    inputLanguages,
    parseOutput: parseGenerateTicket,
  },
  classify_errors: {
    id: 'classify_errors',
    privacy: 'texto_anonimo',
    allowedRoutes: ['cloud'],
    system: CLASSIFY_SYSTEM,
    userText: classifyErrorsText,
    schema: classifyErrorsSchema,
    inputLanguages,
    parseOutput: parseClassifyErrors,
  },
  plan_reteach: {
    id: 'plan_reteach',
    privacy: 'texto_anonimo',
    allowedRoutes: ['cloud'],
    system: PLAN_SYSTEM,
    userText: planReteachText,
    schema: planReteachSchema,
    inputLanguages,
    parseOutput: parsePlanReteach,
  },
  student_note: {
    id: 'student_note',
    privacy: 'individual',
    allowedRoutes: ['on_device'],
    system: NOTE_SYSTEM,
    userText: studentNoteText,
    schema: textSchema,
    inputLanguages,
    parseOutput: parseCleanText([]),
  },
  note_template: {
    id: 'note_template',
    privacy: 'texto_anonimo',
    allowedRoutes: ['cloud'],
    system: TEMPLATE_SYSTEM,
    userText: noteTemplateText,
    schema: textSchema,
    inputLanguages,
    parseOutput: parseCleanText(['{name}']),
  },
  class_message: {
    id: 'class_message',
    privacy: 'texto_anonimo',
    allowedRoutes: ['prefer_on_device'],
    system: MESSAGE_SYSTEM,
    userText: classMessageText,
    schema: textSchema,
    inputLanguages,
    parseOutput: parseCleanText([]),
  },
};

export class RouteNotAllowedError extends Error {}

/**
 * Lanza si la ruta no está en allowedRoutes, o si privacy es 'individual' y la ruta no es 'on_device': una tarea
 * individual no va a la nube, tampoco por preferir el dispositivo (que cae a la nube si no hay modelo local).
 */
export function assertRouteAllowed(task: { privacy: PrivacyClass; allowedRoutes: readonly Route[] }, route: Route): void {
  if (!task.allowedRoutes.includes(route)) {
    throw new RouteNotAllowedError(`la ruta ${route} no está en allowedRoutes [${task.allowedRoutes.join(', ')}]`);
  }
  if (task.privacy === 'individual' && route !== 'on_device') {
    throw new RouteNotAllowedError(`una tarea individual solo va por el dispositivo, nunca por ${route}`);
  }
}
