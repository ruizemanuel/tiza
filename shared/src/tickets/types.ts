import type { AnswerType } from '../answers/types';

/** The six answer types of this version (spec §6.1). */
export const ANSWER_TYPES: readonly AnswerType[] = ['integer', 'decimal', 'fraction', 'percent', 'choice', 'word'];

/** Questions per ticket (D1). */
export const QUESTIONS_PER_TICKET = { min: 4, max: 5 } as const;

/** Maximum length of a statement, in code points: it fits on one line of the slip. */
export const PROMPT_MAX_CHARS = 80;

export interface Question {
  n: number; // from 1 to k, in order
  prompt: string;
  type: AnswerType;
  key: string; // canonical of the type
  acceptEquivalentFractions: boolean;
}

/** A conceptual mistake. The order in the ticket is the priority. */
export interface Misconception {
  id: string;
  name: string;
  explanation: string;
  hint: string;
}

/** A foreseeable wrong answer that reveals a mistake. */
export interface ErrorMapEntry {
  question: number; // the n of the question
  answer: string; // canonical of the question's type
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

/** `path` points to the field in the document: `''` (the root), `topic`, `questions`, `questions[1].key`, `errorMap[0]`… */
export interface TicketProblem {
  path: string;
  code: TicketProblemCode;
}
