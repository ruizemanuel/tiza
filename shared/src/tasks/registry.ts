import type { AnswerType } from '../answers/types';
import { ANSWER_TYPES, PROMPT_MAX_CHARS } from '../tickets/types';

export type PrivacyClass = 'imagen_anonima' | 'texto_anonimo' | 'individual';
/** `prefer_on_device`: the local model if it is available in this browser and, if not, the cloud one (spec §6.7). */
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
 * The routes of each task, as a type: runTask accepts in `opts.route` only those of the task, so an `individual` task
 * cannot be requested through the cloud or by type (spec §7, "Task registry"). `allowedRoutes` of TASKS is the same
 * list as a value: its type admits no others.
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

/** The tasks that admit route R. */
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

/** What the cloud receives to write a ticket: of the class, only the grade and the language; never a student. */
export interface GenerateTicketInput {
  topic: string;
  grade: string;
  language: 'es' | 'en';
  questionCount: 4 | 5;
}
/** The ticket as the model writes it. `answer` is the key; `question`, the number of the question from 1. */
export interface GenerateTicketOutput {
  questions: { prompt: string; type: string; answer: string; acceptEquivalentFractions: boolean }[];
  misconceptions: { id: string; name: string; explanation: string; hint: string }[];
  errorMap: { question: number; answer: string; misconceptionId: string }[];
}

/**
 * What the cloud receives to classify the answers the ticket did not foresee: of each question, the statement, the
 * type, the key and those answers as text; of the ticket, its mistakes without the hint. Never a seat number or a
 * name.
 */
export interface ClassifyErrorsInput {
  language: 'es' | 'en';
  questions: { n: number; prompt: string; type: AnswerType; key: string; answers: string[] }[];
  misconceptions: { id: string; name: string; explanation: string }[];
}
/** Per answer: a mistake of the ticket (`misconceptionId`) or a new one (`newMisconception`). `question` is the `n`. */
export interface ClassifyErrorsOutput {
  items: {
    question: number;
    answer: string;
    misconceptionId: string | null;
    newMisconception: { name: string; explanation: string; hint: string } | null;
  }[];
}

/** A conceptual mistake as the ticket describes it, without its id. */
export interface MisconceptionText {
  name: string;
  explanation: string;
  hint: string;
}

/**
 * What the cloud receives to plan the reteaching: of the ticket, the topic, the grade and the statements; of each
 * group, its key (`ready`, `m:<id>`, `close_look`), how many students it has and its mistake. Never a student.
 */
export interface PlanReteachInput {
  language: 'es' | 'en';
  topic: string;
  grade: string;
  questions: { n: number; prompt: string }[];
  groups: { key: string; size: number; misconception: MisconceptionText | null }[];
  includeNextTicket: boolean;
}
/** Per group, a 10-minute activity and two exercises; and the draft of the next ticket, or null. */
export interface PlanReteachOutput {
  groups: { key: string; activity: string; exercises: [string, string] }[];
  nextTicket: GenerateTicketOutput | null;
}

/** What a student's note shows: their correct answers on this ticket and the names of their mistakes. */
export interface NoteFacts {
  correct: number;
  total: number;
  shown: string[];
  repeated: string[];
  overcome: string[];
}
/** A student's note, with their name and their history: the `individual` task, which only runs on the device. */
export interface StudentNoteInput {
  language: 'es' | 'en';
  studentName: string;
  facts: NoteFacts;
}
/** A note template for a group, without names or history: the output puts `{name}` where the name goes. */
export interface NoteTemplateInput {
  language: 'es' | 'en';
  groupKind: 'ready' | 'misconception' | 'close_look';
  misconception: MisconceptionText | null;
  total: number; // how many questions the ticket has
}
/**
 * The message for all the families: the topic, how many handed in out of how many, and each group with its size.
 * `mistake`: the group's name is that of a mistake its students made (an `m:<id>` group), never something they achieved.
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

/** The input and the output of each task. */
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
   * Returns the object with its type, or null if its shape is not the schema's. It does not look at the values, except
   * in the notes, the templates and the class message: a text with a marker copied from the instructions is also null.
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

/** `box` only admits the positions 1..n of the image, from left to right (also in the reversed view). */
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

/** An object with a string `text`: the output of the readings of a box. The text tasks add parseCleanText. */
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
// Writing a ticket

const TICKET_SYSTEM =
  'You write short exit tickets for math teachers of grades 4 to 8. An exit ticket has a few quick questions that ' +
  'students answer on paper at the end of a lesson, so the teacher sees what the class understood and which ' +
  'misconceptions to reteach. Answer only with JSON that follows the schema.';

/** One line per answer type; they go in the order of ANSWER_TYPES. */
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

/** The answer types of a ticket, with their line. Writing a ticket and the plan's next ticket use them. */
const TICKET_TYPES: readonly string[] = [
  'Each question has one of these answer types:',
  ...ANSWER_TYPES.map((type) => `- ${type}: ${TYPE_LINES[type]}`),
];

/** The rules of a ticket, without the language one, which each task puts at the end of its own. */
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
 * `questions` carries exactly `questionCount` elements, and `type`, one of the six types: the cloud respects `enum`,
 * `minItems` and `maxItems` (docs/startup-validations.md). The values are checked afterwards by parseTicketContent.
 */
function generateTicketSchema(input: GenerateTicketInput): JsonSchema {
  return ticketSchema(input.questionCount);
}

/** The schema of a ticket of `count` questions: that of generate_ticket and that of the plan's next ticket. */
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

/** An object with each field of `shape` of its type. Allows extra keys. */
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

/** An array of objects with each field of `shape` of its type. Allows extra keys. */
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
// Classifying the unforeseen answers

const CLASSIFY_SYSTEM =
  'You help math teachers of grades 4 to 8 understand the wrong answers on their exit tickets. For each wrong ' +
  'answer, you find the misconception that most likely explains it. Answer only with JSON that follows the schema.';

/** Each answer in quotes, as in JSON: that way it shows where it starts and where it ends. */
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

/** The schema or null. The Gemini API admits `anyOf` and the `null` type in `responseJsonSchema`. */
function orNull(schema: JsonSchema): JsonSchema {
  return { anyOf: [schema, NULL] };
}

/** `question` only admits the questions of the input, and `misconceptionId`, the ids of the ticket or null. */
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
            // An empty enum is not a valid schema: with no mistakes on the ticket, only null.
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

/** Only the shape: that the pairs are in the input and the ids in the ticket is checked by whoever stores the suggestions. */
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
// Acting: the reteach plan, the notes and the class message (spec §6.7)

/** A conceptual mistake on one line: the name in quotes, the explanation and the hint. */
function misconceptionLine(m: MisconceptionText): string {
  return `${quoted(m.name)}. ${m.explanation} Hint to reteach it: ${m.hint}`;
}

/** What a group without a conceptual mistake means, by its key. */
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
    // Only the group kinds that exist: a rule about an absent group invites writing extra.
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

/** One plan per group, with the keys of the input and two exercises; the next ticket with the questions of this one. */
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
            // An empty enum is not a valid schema: with no groups, any key (the page does not ask for it without groups).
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

/** Only the shape: each group with its key, its activity and two exercises; the next ticket, with that of generate_ticket. */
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
 * The spelling rule of a generated text, on one line: in Spanish, with its accents and the ñ. Without it, the models
 * wrote "fraccion" or "rectangulo" (test in Chrome with Gemini Nano and in the cloud, 21 Nov).
 */
function spellingRule(language: 'es' | 'en'): string {
  return language === 'es'
    ? '- Spell every word as Spanish is normally written, with all its accents and ñ (for example: fracción, rectángulo, multiplicación).'
    : '- Spell every word as English is normally written.';
}

/**
 * How the ticket is named in a note or in the class message: a short exit ticket, never an exam. The instruction is in
 * English, like the other rules, and only the quoted words are the ones of the language of the note: "today's exit
 * ticket" in English, "el ticket de hoy" in Spanish. In Spanish, the notes and the message said "examen final" or
 * "examen de salida" (session 11); and quoting the Spanish name in an English note leaked it into the text: an English
 * note on the iPhone ended "Goodbye! El ticket de hoy." (video recording, 25 Nov).
 */
export function ticketNameRule(language: 'es' | 'en'): string {
  return language === 'es'
    ? `- Call it "el ticket de hoy": it is a short exit ticket, never an exam, a test or a final, so never write "examen", "prueba" or "evaluación".`
    : `- Call it "today's exit ticket": it is a short exit ticket, never an exam, a test or a final, so never write "exam", "test" or "final".`;
}

/**
 * The teacher's voice: the text does not know their gender. In Spanish, when it writes for the teacher, no words that
 * change with gender ("Estoy muy orgulloso", session 11). In English the first person does not change with gender: null.
 */
export function teacherVoiceRule(language: 'es' | 'en'): string | null {
  return language === 'es'
    ? `- When you write as the teacher, never use a word whose form depends on the teacher's gender, such as orgulloso or orgullosa, or contento or contenta: write "me alegra", "es una alegría" or "felicitaciones" instead.`
    : null;
}

/** The rules of a note or of the class message that go next to the spelling one: the ticket's name and the teacher's voice. */
function familyTextRules(language: 'es' | 'en'): string[] {
  const voice = teacherVoiceRule(language);
  const ticket = ticketNameRule(language);
  return voice ? [ticket, voice] : [ticket];
}

/** A list of mistake names in quotes. */
function names(list: readonly string[]): string {
  return list.map(quoted).join(', ');
}

/**
 * The rules of a text for families that names mistakes: a mistake is never an achievement, and it is named only as
 * something `ways` says (what the class or the student will work on to correct; "practicar" next to a mistake read as
 * practising the mistake). Gemini Nano wrote in the demo's message that the class used the strategy of "reconocer
 * cuándo un denominador mayor indica una fracción mayor", which is mistake m2, and announced for tomorrow a phrase that
 * read as mistake m1 (task 18, 21 Nov).
 */
function mistakeRules(ways: string): string[] {
  return [
    '- A mistake is never a skill, a strategy or an achievement: never present one as such.',
    `- Name a mistake only as something ${ways}, in plain words that cannot be read as doing it. If you cannot name it that way, do not name the mistakes.`,
  ];
}

/**
 * The gender rule in a note: the text does not know it and does not guess it. `who` is how the student is named
 * (`name`, or `{name}` in a template). Gemini Nano wrote "She answered…" for Ava and "He seems…" for Finn, fictitious
 * names of the demo (task 18, 21 Nov). In Spanish, also not the words that change with the student's gender.
 */
function genderRule(language: 'es' | 'en', who: string): string {
  return language === 'es'
    ? `- The student's gender is not known, so never guess it: refer to the student by ${who} or with neutral wording, and never use a word whose form depends on the student's gender, such as él or ella, contento or contenta, or el alumno or la alumna.`
    : `- The student's gender is not known, so never guess it: refer to the student by ${who} or as "they", and never use he, she, him, her, his or hers for the student.`;
}

/**
 * The rules of a note, a student's or a group's template (`template`: its only blank is `{name}`). The last one asks
 * for only the note: a local model copied into the note a conditional instruction in brackets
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
    // Gemini Nano closed some notes like a letter, with "Sincerely, [Teacher's Name]" (task 18, F6).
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
 * A student's note, built only from their facts: each list of mistakes, and the rule that asks to talk about it, goes
 * only if it is not empty. The text never carries a conditional instruction that the model could copy into the note.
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
    // A single way to name a mistake, that of mistakeRules: as something to work on correcting.
    ...(shown ? ['- Name each misconception shown on this ticket, only as something the student will work on correcting.'] : []),
    // "Keeps practicing each repeated misconception" read as practising the mistake itself.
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
 * The message for the families, tied to the counts: the groups are those with a result, and those who handed in
 * without a result yet (they still have to be read or reviewed) are counted apart and are not a result. A local model
 * wrote "la mayoría comprendió" with 1 student ready, 1 to look at closely and 4 without a result. A mistake's group
 * carries next to it that it is a mistake of those students, and the mistake rules go only if there is any (see mistakeRules).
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

/** A text output: that of the notes, the templates and the class message. */
function textSchema(): JsonSchema {
  return { type: 'object', properties: { text: STRING }, required: ['text'] };
}

const BRACKETED = /\[[^\]]*\]/;
const BRACED = /\{[^}]*\}/g;

/** A line that is only a blank in brackets: "[Teacher's Name]". */
const PLACEHOLDER_LINE = /^\[[^\]\n]*\]$/;
/** The sign-off of a letter, at the start of a line, in English or in Spanish: "Sincerely", "Atentamente"… */
const CLOSING =
  /^(?:sincerely(?: yours)?|yours (?:sincerely|truly)|best(?: regards| wishes)?|kind regards|warm(?:est)? regards|regards|warmly|warm wishes|atentamente|cordialmente|un (?:cordial |afectuoso )?saludo|saludos(?: cordiales)?|cari[ñn]os|con cari[ñn]o)(?![\p{L}])/iu;
/** A proper name of up to four words, each capitalized: "Ms. Lopez", "Sra. López". Without the i flag. */
const NAME = /^\p{Lu}[\p{L}.'’-]*(?:\s+\p{Lu}[\p{L}.'’-]*){0,3}$/u;

/** What follows the sign-off formula that `line` starts with, without spaces; null if it does not start with one. */
function afterClosing(line: string): string | null {
  const head = CLOSING.exec(line);
  return head ? line.slice(head[0].length).trim() : null;
}

/** Whether `line` is only the formula, without a name or a blank: "Best,", "Saludos". */
function bareClosing(line: string): boolean {
  const rest = afterClosing(line);
  return rest !== null && /^[,.!]?$/.test(rest);
}

/**
 * Whether `line` is entirely a sign-off: the formula alone ("Sincerely,", "Saludos cordiales."), with a blank
 * ("Sincerely, [Teacher's Name]", "Regards [Teacher]") or with a comma and a name ("Best, Ms. Lopez"). "Saludos a la
 * familia." is not.
 */
function isSignOff(line: string): boolean {
  const rest = afterClosing(line);
  if (rest === null) return false;
  if (/^[,.!]?$/.test(rest)) return true;
  if (PLACEHOLDER_LINE.test(rest.replace(/^[,.!]?\s*/, ''))) return true;
  return rest.startsWith(',') && NAME.test(rest.slice(1).trim());
}

/**
 * The text without the letter sign-off it ends with, if it has one: the last lines that are only a blank
 * ("[Teacher's Name]", "[School Name]"), and then a sign-off line (isSignOff), or a formula alone followed by a line
 * with a name ("Best," and "Ms. Lopez"), or a sign-off at the end of the last sentence ("¡Sigue así! Sincerely,
 * [Teacher's Name]"). The rest stays the same. Gemini Nano signed some notes like this (task 18, F6).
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
    // A sign-off stuck to the last sentence: what follows a sentence end is entirely a sign-off.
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
 * A text for a family, without markers: a stretch in brackets, or in braces except those of `allowed` (`{name}` in a
 * template), is an instruction or a blank that the model copied, and the output is bad (runTask: `bad_json`).
 * First the letter sign-off is removed from the end (withoutSignOff), with its signature or its blank: a bracket in any
 * other place is still a bad output, and so is a text that was only the sign-off.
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
 * Throws if the route is not in allowedRoutes, or if privacy is 'individual' and the route is not 'on_device': an
 * individual task does not go to the cloud, not even by preferring the device (which falls back to the cloud if there
 * is no local model).
 */
export function assertRouteAllowed(task: { privacy: PrivacyClass; allowedRoutes: readonly Route[] }, route: Route): void {
  if (!task.allowedRoutes.includes(route)) {
    throw new RouteNotAllowedError(`the route ${route} is not in allowedRoutes [${task.allowedRoutes.join(', ')}]`);
  }
  if (task.privacy === 'individual' && route !== 'on_device') {
    throw new RouteNotAllowedError(`an individual task only goes through the device, never through ${route}`);
  }
}
