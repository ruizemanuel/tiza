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
/** El mensaje para todas las familias: el tema, cuántos entregaron de cuántos y cada grupo con su tamaño. */
export interface ClassMessageInput {
  language: 'es' | 'en';
  topic: string;
  submitted: number;
  total: number;
  groups: { label: string; size: number }[];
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
  /** Devuelve el objeto con su tipo, o null si su forma no es la del esquema. No mira los valores. */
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

/** Un objeto con `text` cadena: la salida de las lecturas de un casillero y de las tareas de texto. */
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
    '- For the ready group, the activity moves forward from the topic; for a misconception group, it reteaches that misconception, building on its hint; for the close_look group, it finds out what each student understands.',
    '- Each exercise is one short task that the students can do on paper.',
    input.includeNextTicket
      ? `- In nextTicket, write the next exit ticket on the same topic, with ${count} questions, to check whether the misconceptions of the groups were overcome. It follows the rules of an exit ticket, below.`
      : '- Set nextTicket to null.',
    `- Write all the content in ${language}, the language of the class.`,
    ...(input.includeNextTicket ? ['', 'The next exit ticket:', ...TICKET_TYPES, '', 'Its rules:', ...TICKET_RULES] : []),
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

/** Una lista de nombres de errores entre comillas, o "none". */
function namesOrNone(names: readonly string[]): string {
  return names.length > 0 ? names.map(quoted).join(', ') : 'none';
}

/** Las reglas de una nota, la de un alumno o la plantilla de un grupo. */
function noteRules(language: string): string[] {
  return [
    '- Write two or three sentences for the student and their family: warm, specific and in plain words.',
    '- Use only the facts listed here: do not invent scores, grades or other students.',
    `- Write the note in ${language}, the language of the class.`,
  ];
}

const NOTE_SYSTEM =
  'You help math teachers of grades 4 to 8 write short, warm notes about an exit ticket for a student and their ' +
  'family. Answer only with JSON that follows the schema.';

function studentNoteText(input: StudentNoteInput): string {
  const language = LANGUAGE_NAMES[input.language];
  const { facts } = input;
  return [
    'Write a note about an exit ticket for one student and their family.',
    `Student: ${input.studentName}`,
    `Language: ${language}`,
    `Result: ${facts.correct} of ${facts.total} questions correct.`,
    `Misconceptions shown on this ticket: ${namesOrNone(facts.shown)}`,
    `Misconceptions repeated from an earlier ticket: ${namesOrNone(facts.repeated)}`,
    `Misconceptions from an earlier ticket not shown this time: ${namesOrNone(facts.overcome)}`,
    '',
    'Rules:',
    "- Call the student by the name given above, and mention the result.",
    '- Present a repeated misconception as something to keep practicing, and one not shown this time as progress.',
    ...noteRules(language),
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
  const language = LANGUAGE_NAMES[input.language];
  return [
    'Write a note template about an exit ticket for the students of one group and their families.',
    `Language: ${language}`,
    `Questions on the ticket: ${input.total}`,
    `The group: ${noteTemplateGroup(input)}`,
    '',
    'Rules:',
    "- Write {name} wherever the student's name goes, at least once: it is filled in later, on the teacher's device. Use no other placeholder.",
    ...noteRules(language),
  ].join('\n');
}

const MESSAGE_SYSTEM =
  'You help math teachers of grades 4 to 8 write short messages about an exit ticket for all the families of a ' +
  'class. Answer only with JSON that follows the schema.';

function classMessageText(input: ClassMessageInput): string {
  const language = LANGUAGE_NAMES[input.language];
  return [
    'Write a message about an exit ticket for all the families of a class.',
    `Topic: ${input.topic}`,
    `Language: ${language}`,
    `Students who submitted the ticket: ${input.submitted} of ${input.total}`,
    'The groups for the next class, with how many students are in each:',
    ...input.groups.map((g) => `- ${quoted(g.label)}: ${g.size}`),
    '',
    'Rules:',
    '- Write three to five sentences about the class as a whole: never name or single out a student.',
    '- Say what the class showed and what it will work on next.',
    '- Use only the facts listed here: do not invent scores, grades or other numbers.',
    `- Write the message in ${language}, the language of the class.`,
  ].join('\n');
}

/** Una salida de texto: la de las notas, las plantillas y el mensaje del curso. */
function textSchema(): JsonSchema {
  return { type: 'object', properties: { text: STRING }, required: ['text'] };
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
    parseOutput: parseText,
  },
  note_template: {
    id: 'note_template',
    privacy: 'texto_anonimo',
    allowedRoutes: ['cloud'],
    system: TEMPLATE_SYSTEM,
    userText: noteTemplateText,
    schema: textSchema,
    inputLanguages,
    parseOutput: parseText,
  },
  class_message: {
    id: 'class_message',
    privacy: 'texto_anonimo',
    allowedRoutes: ['prefer_on_device'],
    system: MESSAGE_SYSTEM,
    userText: classMessageText,
    schema: textSchema,
    inputLanguages,
    parseOutput: parseText,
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
