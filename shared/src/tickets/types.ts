import type { AnswerType } from '../answers/types';

/** Los seis tipos de respuesta de esta versión (spec §6.1). */
export const ANSWER_TYPES: readonly AnswerType[] = ['integer', 'decimal', 'fraction', 'percent', 'choice', 'word'];

/** Preguntas por ticket (D1). */
export const QUESTIONS_PER_TICKET = { min: 4, max: 5 } as const;

/** Largo máximo de un enunciado, en puntos de código: entra en una línea de la tira. */
export const PROMPT_MAX_CHARS = 80;

export interface Question {
  n: number; // de 1 a k, en orden
  prompt: string;
  type: AnswerType;
  key: string; // canónico del tipo
  acceptEquivalentFractions: boolean;
}

/** Un error conceptual. El orden en el ticket es la prioridad. */
export interface Misconception {
  id: string;
  name: string;
  explanation: string;
  hint: string;
}

/** Una respuesta incorrecta previsible que delata un error. */
export interface ErrorMapEntry {
  question: number; // el n de la pregunta
  answer: string; // canónico del tipo de la pregunta
  misconceptionId: string;
}

export interface TicketContent {
  topic: string;
  grade: string;
  language: 'es' | 'en';
  questions: Question[];
  misconceptions: Misconception[];
  errorMap: ErrorMapEntry[];
}

export type TicketProblemCode =
  | 'not_object'
  | 'topic_missing'
  | 'grade_missing'
  | 'language_invalid'
  | 'question_count'
  | 'question_number'
  | 'prompt_missing'
  | 'prompt_too_long'
  | 'type_invalid'
  | 'key_invalid_for_type'
  | 'misconception_count'
  | 'misconception_id'
  | 'misconception_text'
  | 'map_invalid'
  | 'map_question'
  | 'map_answer_invalid'
  | 'map_answer_is_key'
  | 'map_misconception'
  | 'map_duplicate';

/** `path` señala el campo en el documento: `''` (la raíz), `topic`, `questions`, `questions[1].key`, `errorMap[0]`… */
export interface TicketProblem {
  path: string;
  code: TicketProblemCode;
}
