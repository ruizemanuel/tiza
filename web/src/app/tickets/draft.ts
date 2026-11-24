import { QUESTIONS_PER_TICKET } from '@tiza/shared';
import type { AnswerType, GenerateTicketInput, GenerateTicketOutput, Misconception, Question, TicketContent } from '@tiza/shared';

/*
 * A ticket's draft while the teacher edits it. It has the shape of TicketContent, but its values may not validate yet:
 * parseTicketContent says what is missing, and on approving, what it returns (the canonical one) is saved.
 */

/** Same shape as TicketContent; the values may not validate yet. */
export type TicketDraft = TicketContent;

/**
 * The editor's actions. A question is named by its number `n` (its place, from 1); a misconception, by its id. In
 * `move_question` and `move_misconception`, `from` and `to` are places from 1: moving question 1 to place 3, or the
 * misconception at place 2 to 1. A map entry is named by question and answer.
 */
export type DraftAction =
  | { type: 'edit_question'; n: number; patch: Partial<Omit<Question, 'n'>> }
  | { type: 'move_question'; from: number; to: number }
  | { type: 'add_question' }
  | { type: 'remove_question'; n: number }
  | { type: 'edit_misconception'; id: string; patch: Partial<Omit<Misconception, 'id'>> }
  | { type: 'add_misconception' }
  | { type: 'remove_misconception'; id: string }
  | { type: 'move_misconception'; from: number; to: number }
  | { type: 'set_map_entry'; question: number; answer: string; misconceptionId: string }
  | { type: 'remove_map_entry'; question: number; answer: string };

function blankQuestion(n: number): Question {
  return { n, prompt: '', type: 'integer', key: '', acceptEquivalentFractions: false };
}

function blankMisconception(id: string): Misconception {
  return { id, name: '', explanation: '', hint: '' };
}

/** Fraction equivalence applies only to a question of type `fraction`. */
function withEquivalence(q: Question): Question {
  const accept = q.type === 'fraction' && q.acceptEquivalentFractions === true;
  return accept === q.acceptEquivalentFractions ? q : { ...q, acceptEquivalentFractions: accept };
}

/** The first `m1`, `m2`… that no misconception uses. */
function freeMisconceptionId(misconceptions: readonly Misconception[]): string {
  const used = new Set(misconceptions.map((m) => m.id));
  let i = 1;
  while (used.has(`m${i}`)) i++;
  return `m${i}`;
}

/** Whether `place` is a place from 1 in a list of `length`. */
function isPlace(place: number, length: number): boolean {
  return Number.isInteger(place) && place >= 1 && place <= length;
}

/** The list with the element at place `from` moved to place `to` (from 1). */
function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from - 1, 1);
  next.splice(to - 1, 0, item);
  return next;
}

/** The questions numbered from 1 to k, in their order. A question that already had its number stays the same. */
function renumbered(questions: readonly Question[]): Question[] {
  return questions.map((q, i) => (q.n === i + 1 ? q : { ...q, n: i + 1 }));
}

/** The draft of what the model wrote: the questions numbered from 1 and the answer as the key. */
export function draftFromOutput(out: GenerateTicketOutput, input: GenerateTicketInput): TicketDraft {
  return {
    topic: input.topic,
    grade: input.grade,
    language: input.language,
    // The type arrives restricted by the schema; if it were not one of the six, parseTicketContent flags it.
    questions: out.questions.map((q, i) =>
      withEquivalence({ n: i + 1, prompt: q.prompt, type: q.type as AnswerType, key: q.answer, acceptEquivalentFractions: q.acceptEquivalentFractions }),
    ),
    misconceptions: out.misconceptions.map(({ id, name, explanation, hint }) => ({ id, name, explanation, hint })),
    errorMap: out.errorMap.map(({ question, answer, misconceptionId }) => ({ question, answer, misconceptionId })),
  };
}

/** A blank draft: `questionCount` empty questions, an empty misconception and the empty map. */
export function blankDraft(input: GenerateTicketInput): TicketDraft {
  return {
    topic: input.topic,
    grade: input.grade,
    language: input.language,
    questions: Array.from({ length: input.questionCount }, (_, i) => blankQuestion(i + 1)),
    misconceptions: [blankMisconception('m1')],
    errorMap: [],
  };
}

/**
 * Applies an editor action. The questions stay numbered from 1 to k. Moving or deleting a question moves or deletes its
 * map entries; deleting a misconception deletes its own. Adding a question does not go past 5 and deleting does not go
 * below 4. Fraction equivalence applies only to `fraction`. An action that does not apply (a place out of range, a
 * question that does not exist, an empty answer in the map) returns the same draft.
 */
export function draftReducer(d: TicketDraft, a: DraftAction): TicketDraft {
  const k = d.questions.length;
  switch (a.type) {
    case 'edit_question': {
      if (!isPlace(a.n, k)) return d;
      const questions = d.questions.map((q, i) => (i + 1 === a.n ? withEquivalence({ ...q, ...a.patch, n: q.n }) : q));
      return { ...d, questions: renumbered(questions) };
    }
    case 'move_question': {
      if (!isPlace(a.from, k) || !isPlace(a.to, k) || a.from === a.to) return d;
      // The new place of each question, by its old place: the map entries follow their question.
      const order = moved(
        d.questions.map((_, i) => i + 1),
        a.from,
        a.to,
      );
      const place = new Map(order.map((old, i) => [old, i + 1]));
      return {
        ...d,
        questions: renumbered(order.map((old) => d.questions[old - 1])),
        errorMap: d.errorMap.map((e) => {
          const next = place.get(e.question);
          return next === undefined || next === e.question ? e : { ...e, question: next };
        }),
      };
    }
    case 'add_question':
      if (k >= QUESTIONS_PER_TICKET.max) return d;
      return { ...d, questions: [...renumbered(d.questions), blankQuestion(k + 1)] };
    case 'remove_question': {
      if (k <= QUESTIONS_PER_TICKET.min || !isPlace(a.n, k)) return d;
      return {
        ...d,
        questions: renumbered(d.questions.filter((_, i) => i + 1 !== a.n)),
        errorMap: d.errorMap.filter((e) => e.question !== a.n).map((e) => (e.question > a.n ? { ...e, question: e.question - 1 } : e)),
      };
    }
    case 'edit_misconception': {
      if (!d.misconceptions.some((m) => m.id === a.id)) return d;
      return { ...d, questions: renumbered(d.questions), misconceptions: d.misconceptions.map((m) => (m.id === a.id ? { ...m, ...a.patch, id: m.id } : m)) };
    }
    case 'add_misconception':
      return { ...d, questions: renumbered(d.questions), misconceptions: [...d.misconceptions, blankMisconception(freeMisconceptionId(d.misconceptions))] };
    case 'remove_misconception': {
      if (!d.misconceptions.some((m) => m.id === a.id)) return d;
      return {
        ...d,
        questions: renumbered(d.questions),
        misconceptions: d.misconceptions.filter((m) => m.id !== a.id),
        errorMap: d.errorMap.filter((e) => e.misconceptionId !== a.id),
      };
    }
    case 'move_misconception': {
      const count = d.misconceptions.length;
      if (!isPlace(a.from, count) || !isPlace(a.to, count) || a.from === a.to) return d;
      return { ...d, questions: renumbered(d.questions), misconceptions: moved(d.misconceptions, a.from, a.to) };
    }
    case 'set_map_entry': {
      const answer = a.answer.trim();
      if (!isPlace(a.question, k) || answer === '') return d;
      const entry = { question: a.question, answer, misconceptionId: a.misconceptionId };
      const at = d.errorMap.findIndex((e) => e.question === a.question && e.answer.trim() === answer);
      const errorMap = at === -1 ? [...d.errorMap, entry] : d.errorMap.map((e, j) => (j === at ? entry : e));
      return { ...d, questions: renumbered(d.questions), errorMap };
    }
    case 'remove_map_entry': {
      const answer = a.answer.trim();
      const errorMap = d.errorMap.filter((e) => !(e.question === a.question && e.answer.trim() === answer));
      return errorMap.length === d.errorMap.length ? d : { ...d, questions: renumbered(d.questions), errorMap };
    }
  }
}
