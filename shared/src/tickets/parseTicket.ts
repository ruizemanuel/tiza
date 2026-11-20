import { matchesKey, normalizeAnswer } from '../answers/normalize';
import type { AnswerType } from '../answers/types';
import {
  ANSWER_TYPES,
  PROMPT_MAX_CHARS,
  QUESTIONS_PER_TICKET,
  type ErrorMapEntry,
  type Misconception,
  type Question,
  type TicketContent,
  type TicketProblem,
  type TicketProblemCode,
} from './types';

const MISCONCEPTIONS_PER_TICKET = { min: 1, max: 8 } as const;
const MISCONCEPTION_ID_MAX_CHARS = 40;

/** Tabla de tipos. Se consulta con Object.hasOwn, para que 'constructor' o 'toString' no pasen por heredados. */
const TYPE_TABLE: Readonly<Record<string, true>> = Object.fromEntries(ANSWER_TYPES.map((type) => [type, true] as const));

type Fields = Record<string, unknown>;

/** Lo que el mapa necesita saber de una pregunta, aunque la pregunta tenga problemas. */
interface QuestionDraft {
  question: Question | null; // null si la pregunta tiene algún problema
  type: AnswerType | null;
  key: string | null;
  acceptEquivalentFractions: boolean;
}

/** Un objeto que no es arreglo, o null. */
function fields(value: unknown): Fields | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Un texto recortado y no vacío, o null. */
function text(value: unknown): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed === '' ? null : trimmed;
}

/** En puntos de código. */
function charCount(s: string): number {
  return Array.from(s).length;
}

function isAnswerType(value: unknown): value is AnswerType {
  return typeof value === 'string' && Object.hasOwn(TYPE_TABLE, value);
}

function isLanguage(value: unknown): value is TicketContent['language'] {
  return value === 'es' || value === 'en';
}

function outside(count: number, range: { min: number; max: number }): boolean {
  return count < range.min || count > range.max;
}

function complete<T>(items: readonly (T | null)[]): items is T[] {
  return items.every((item) => item !== null);
}

/** Agrega los problemas de un elemento con su prefijo de ruta. */
function reporter(problems: TicketProblem[], prefix: string) {
  return (field: string, code: TicketProblemCode) => {
    problems.push({ path: field === '' ? prefix : `${prefix}.${field}`, code });
  };
}

/** Un elemento que no es objeto se revisa como `{}`: le faltan todos los campos. */
function parseQuestion(value: unknown, i: number, problems: TicketProblem[]): QuestionDraft {
  const q = fields(value) ?? {};
  const report = reporter(problems, `questions[${i}]`);
  const before = problems.length;

  const n = i + 1;
  if (q.n !== n) report('n', 'question_number');
  const prompt = text(q.prompt);
  if (prompt === null) report('prompt', 'prompt_missing');
  else if (charCount(prompt) > PROMPT_MAX_CHARS) report('prompt', 'prompt_too_long');
  const type = isAnswerType(q.type) ? q.type : null;
  if (type === null) report('type', 'type_invalid');
  // Sin tipo no hay contra qué revisar la clave.
  const normalized = type !== null && typeof q.key === 'string' ? normalizeAnswer(type, q.key) : null;
  const key = normalized?.kind === 'value' ? normalized.canonical : null;
  if (type !== null && key === null) report('key', 'key_invalid_for_type');
  const acceptEquivalentFractions = q.acceptEquivalentFractions === true;

  const ok = problems.length === before && prompt !== null && type !== null && key !== null;
  return { question: ok ? { n, prompt, type, key, acceptEquivalentFractions } : null, type, key, acceptEquivalentFractions };
}

function parseMisconception(value: unknown, i: number, seen: Set<string>, problems: TicketProblem[]): Misconception | null {
  const m = fields(value) ?? {};
  const report = reporter(problems, `misconceptions[${i}]`);
  const before = problems.length;

  const id = typeof m.id === 'string' ? m.id.trim() : '';
  if (id === '' || charCount(id) > MISCONCEPTION_ID_MAX_CHARS || seen.has(id)) report('id', 'misconception_id');
  seen.add(id);
  const name = text(m.name);
  const explanation = text(m.explanation);
  const hint = text(m.hint);
  if (name === null) report('name', 'misconception_text');
  if (explanation === null) report('explanation', 'misconception_text');
  if (hint === null) report('hint', 'misconception_text');

  const ok = problems.length === before && name !== null && explanation !== null && hint !== null;
  return ok ? { id, name, explanation, hint } : null;
}

/**
 * Una entrada del mapa. La respuesta se revisa contra el tipo de su pregunta; sin pregunta o sin tipo válido, solo que
 * sea un texto con algo. `earlier` son las respuestas canónicas ya vistas, para encontrar repetidas.
 */
function parseMapEntry(
  value: unknown,
  j: number,
  drafts: readonly QuestionDraft[],
  ids: ReadonlySet<string>,
  earlier: { question: number; answer: string }[],
  problems: TicketProblem[],
): ErrorMapEntry | null {
  const e = fields(value) ?? {};
  const report = reporter(problems, `errorMap[${j}]`);
  const before = problems.length;

  const n = e.question;
  const question = typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= drafts.length ? n : null;
  if (question === null) report('question', 'map_question');
  const draft = question === null ? null : drafts[question - 1];

  let answer: string | null = null;
  if (typeof e.answer !== 'string' || e.answer.trim() === '') report('answer', 'map_answer_invalid');
  else if (question !== null && draft !== null && draft.type !== null) {
    const { type, key, acceptEquivalentFractions } = draft;
    const normalized = normalizeAnswer(type, e.answer);
    if (normalized.kind !== 'value') report('answer', 'map_answer_invalid');
    else {
      const canonical = normalized.canonical;
      const same = (other: string) => matchesKey(type, canonical, other, { acceptEquivalentFractions });
      if (key !== null && same(key)) report('answer', 'map_answer_is_key');
      if (earlier.some((p) => p.question === question && same(p.answer))) report('', 'map_duplicate');
      earlier.push({ question, answer: canonical });
      answer = canonical;
    }
  }
  const misconceptionId = typeof e.misconceptionId === 'string' ? e.misconceptionId.trim() : '';
  if (!ids.has(misconceptionId)) report('misconceptionId', 'map_misconception');

  return problems.length === before && question !== null && answer !== null ? { question, answer, misconceptionId } : null;
}

/**
 * El contenido de un ticket que llega de afuera (la nube, el editor, Firestore), validado. Junta todos los problemas,
 * sin parar en el primero, en el orden del documento. En `ok`, las claves y las respuestas del mapa quedan canónicas,
 * los textos y los ids recortados, y el objeto trae solo los campos de TicketContent. `acceptEquivalentFractions` que
 * no es `true` queda en `false`. Un mapa ausente o que no es arreglo es `map_invalid`; un arreglo vacío vale.
 */
export function parseTicketContent(json: unknown): { ok: true; ticket: TicketContent } | { ok: false; problems: TicketProblem[] } {
  const root = fields(json);
  if (root === null) return { ok: false, problems: [{ path: '', code: 'not_object' }] };
  const problems: TicketProblem[] = [];

  const topic = text(root.topic);
  if (topic === null) problems.push({ path: 'topic', code: 'topic_missing' });
  const grade = text(root.grade);
  if (grade === null) problems.push({ path: 'grade', code: 'grade_missing' });
  const language = root.language;
  if (!isLanguage(language)) problems.push({ path: 'language', code: 'language_invalid' });

  const rawQuestions = list(root.questions);
  if (outside(rawQuestions.length, QUESTIONS_PER_TICKET)) problems.push({ path: 'questions', code: 'question_count' });
  const drafts = rawQuestions.map((value, i) => parseQuestion(value, i, problems));

  const rawMisconceptions = list(root.misconceptions);
  if (outside(rawMisconceptions.length, MISCONCEPTIONS_PER_TICKET)) {
    problems.push({ path: 'misconceptions', code: 'misconception_count' });
  }
  const seen = new Set<string>();
  const misconceptions = rawMisconceptions.map((value, i) => parseMisconception(value, i, seen, problems));
  seen.delete(''); // un id vacío ya es un problema; el mapa no puede apuntarle

  if (!Array.isArray(root.errorMap)) problems.push({ path: 'errorMap', code: 'map_invalid' });
  const earlier: { question: number; answer: string }[] = [];
  const errorMap = list(root.errorMap).map((value, j) => parseMapEntry(value, j, drafts, seen, earlier, problems));

  const questions = drafts.map((d) => d.question);
  if (
    problems.length === 0 &&
    topic !== null &&
    grade !== null &&
    isLanguage(language) &&
    complete(questions) &&
    complete(misconceptions) &&
    complete(errorMap)
  ) {
    return { ok: true, ticket: { topic, grade, language, questions, misconceptions, errorMap } };
  }
  return { ok: false, problems };
}
