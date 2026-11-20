import type { AnswerType } from '../answers/types';
import { ANSWER_TYPES, PROMPT_MAX_CHARS } from '../tickets/types';

export type PrivacyClass = 'imagen_anonima' | 'texto_anonimo' | 'individual';
export type Route = 'on_device' | 'cloud';
export type TaskId = 'read_box' | 'read_boxes_view' | 'arbitrate_box' | 'generate_ticket';
export type JsonSchema = Record<string, unknown>;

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

/** La entrada y la salida de cada tarea. */
export interface TaskIO {
  read_box: [ReadBoxInput, ReadBoxOutput];
  read_boxes_view: [ReadBoxesViewInput, ReadBoxesViewOutput];
  arbitrate_box: [ReadBoxInput, ReadBoxOutput];
  generate_ticket: [GenerateTicketInput, GenerateTicketOutput];
}

export interface TaskDef<I, O> {
  id: TaskId;
  privacy: PrivacyClass;
  allowedRoutes: Route[];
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

function parseReadBox(json: object): ReadBoxOutput | null {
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

function generateTicketText(input: GenerateTicketInput): string {
  const language = LANGUAGE_NAMES[input.language];
  return [
    'Write an exit ticket.',
    `Topic: ${input.topic}`,
    `Grade: ${input.grade}`,
    `Language: ${language}`,
    `Number of questions: ${input.questionCount}`,
    '',
    'Each question has one of these answer types:',
    ...ANSWER_TYPES.map((type) => `- ${type}: ${TYPE_LINES[type]}`),
    '',
    'Rules:',
    `- Each question is answered with a single short value of its type, and its prompt is at most ${PROMPT_MAX_CHARS} characters long. The answer field holds the correct answer.`,
    '- List from 2 to 6 misconceptions, most frequent first. Each has a short id (such as m1), a short name, a one-line explanation and a hint to reteach it.',
    `- A choice question lists its four options inside its prompt as "A) … B) … C) … D) …", and the whole prompt stays within ${PROMPT_MAX_CHARS} characters.`,
    '- For each question, give from 1 to 3 predictable wrong answers in errorMap, each linked to one misconception by its id. Questions are numbered from 1, in order.',
    "- Each predictable wrong answer is a valid value of the question's type and different from the correct answer; for a fraction question that accepts equivalent fractions, it is not equivalent to it either.",
    `- Write all the content in ${language}, the language of the class.`,
  ].join('\n');
}

const STRING = { type: 'string' } as const;

/**
 * `questions` lleva exactamente `questionCount` elementos, y `type`, uno de los seis tipos: la nube respeta `enum`,
 * `minItems` y `maxItems` (docs/validaciones-arranque.md). Los valores los revisa después parseTicketContent.
 */
function generateTicketSchema(input: GenerateTicketInput): JsonSchema {
  const count = input.questionCount;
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

/** Un arreglo de objetos con cada campo de `shape` de su tipo. Admite claves de más. */
function arrayOf(value: unknown, shape: Shape): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        Object.entries(shape).every(([field, kind]) => {
          const v = (item as Record<string, unknown>)[field];
          return kind === 'integer' ? Number.isInteger(v) : typeof v === kind;
        }),
    )
  );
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

export const TASKS: { [K in TaskId]: TaskDef<TaskIO[K][0], TaskIO[K][1]> } = {
  read_box: {
    id: 'read_box',
    privacy: 'imagen_anonima',
    allowedRoutes: ['on_device', 'cloud'],
    system: SYSTEM,
    userText: (input) => typeHint(input.type, input.language),
    schema: readBoxSchema,
    inputLanguages,
    parseOutput: parseReadBox,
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
    parseOutput: parseReadBox,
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
};

export class RouteNotAllowedError extends Error {}

/** Lanza si la ruta no está en allowedRoutes, o si privacy es 'individual' y la ruta es 'cloud'. */
export function assertRouteAllowed(task: { privacy: PrivacyClass; allowedRoutes: Route[] }, route: Route): void {
  if (!task.allowedRoutes.includes(route)) {
    throw new RouteNotAllowedError(`la ruta ${route} no está en allowedRoutes [${task.allowedRoutes.join(', ')}]`);
  }
  if (task.privacy === 'individual' && route === 'cloud') {
    throw new RouteNotAllowedError('una tarea individual nunca va a la nube');
  }
}
