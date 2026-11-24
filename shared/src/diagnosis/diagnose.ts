import { matchesKey, normalizeAnswer } from '../answers/normalize';
import type { BoxState, BoxStatus } from '../reading/types';
import type { ErrorMapEntry, Question, TicketContent } from '../tickets/types';

/** An unforeseen answer assigned to a mistake: by the cloud (suggested) or by the teacher (confirmed). */
export interface Classification {
  question: number;
  answer: string; // canonical of the question's type
  misconceptionId: string;
}

export type AnswerClass =
  | { kind: 'correct' }
  | { kind: 'misconception'; id: string; suggested: boolean }
  | { kind: 'unclassified'; answer: string }
  | { kind: 'blank' }
  | { kind: 'illegible' }
  | { kind: 'unresolved' };

/** A student's slip: boxes[i] is question i + 1. */
export interface SlipResult {
  seat: number;
  boxes: BoxState[];
}

export type GroupKey = 'ready' | 'to_review' | 'close_look' | 'not_submitted' | `m:${string}`;

export interface QuestionDiagnosis {
  n: number;
  correct: number[];
  blank: number[];
  illegible: number[];
  unresolved: number[];
  /** All those of the ticket, in its order. `seats`: from the map or confirmed; `suggestedSeats`: suggested. They do not overlap. */
  misconceptions: { id: string; seats: number[]; suggestedSeats: number[] }[];
  /** Sorted by answer, in code units. */
  unclassified: { answer: string; seats: number[] }[];
}

export interface Diagnosis {
  submitted: number[];
  missing: number[];
  questions: QuestionDiagnosis[];
  /** Only the non-empty ones: ready, the m:<id> in the ticket's order, close_look, to_review, not_submitted. */
  groups: { key: GroupKey; seats: number[] }[];
  groupOf: Record<number, GroupKey>;
}

/** States with a result; the rest (pending, disputed, needs_review or an unknown one) stays unresolved. */
const SETTLED: readonly BoxStatus[] = ['accepted', 'blank', 'arbitrated', 'reviewed'];
const UNRESOLVED: AnswerClass = { kind: 'unresolved' };
/** The moves the teacher can make, besides m:<id> with an id of the ticket. */
const MOVABLE_TO: readonly GroupKey[] = ['ready', 'close_look'];

function ascending(seats: Iterable<number>): number[] {
  return [...new Set(seats)].sort((a, b) => a - b);
}

/** Order by UTF-16 code units, without language rules: the same on any platform. */
function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The class of a box's answer to a question, in this order: unresolved; illegible; blank; a value that does not
 * normalize to the type (a teacher's text) stays unclassified as it is; the key; the first entry of that question's
 * map; the first confirmed; the first suggested; otherwise unclassified with the canonical. All comparisons use
 * `matchesKey` with the question's equivalence. An empty value without the blank mark (an odd document) counts as
 * blank. `errorMap`, `confirmed` and `suggested` must already come without the ids that are not in the ticket:
 * `diagnose` filters them like that.
 */
export function classifyAnswer(
  q: Question,
  box: BoxState,
  errorMap: readonly ErrorMapEntry[],
  confirmed: readonly Classification[],
  suggested: readonly Classification[],
): AnswerClass {
  if (!SETTLED.includes(box.status)) return { kind: 'unresolved' };
  if (box.illegible) return { kind: 'illegible' };
  if (box.blank) return { kind: 'blank' };
  const normalized = normalizeAnswer(q.type, box.value);
  if (normalized.kind === 'blank') return { kind: 'blank' };
  if (normalized.kind === 'invalid') return { kind: 'unclassified', answer: box.value ?? '' };

  const value = normalized.canonical;
  const options = { acceptEquivalentFractions: q.acceptEquivalentFractions };
  const matches = (entry: { question: number; answer: string }) => entry.question === q.n && matchesKey(q.type, value, entry.answer, options);
  if (matchesKey(q.type, value, q.key, options)) return { kind: 'correct' };
  const firm = errorMap.find(matches) ?? confirmed.find(matches);
  if (firm) return { kind: 'misconception', id: firm.misconceptionId, suggested: false };
  const hinted = suggested.find(matches);
  if (hinted) return { kind: 'misconception', id: hinted.misconceptionId, suggested: true };
  return { kind: 'unclassified', answer: value };
}

/** The group rules for a student who handed in (D14 and spec §6.6); the first one wins. */
function groupFor(classes: readonly AnswerClass[], ids: readonly string[]): GroupKey {
  if (classes.some((c) => c.kind === 'unresolved')) return 'to_review';
  if (classes.every((c) => c.kind === 'correct')) return 'ready';
  const empty = classes.filter((c) => c.kind === 'blank' || c.kind === 'illegible').length;
  if (2 * empty >= classes.length) return 'close_look';
  // The mistake shown in the most questions; on a tie, the one that comes first in the ticket.
  let best: string | null = null;
  let bestCount = 0;
  for (const id of ids) {
    const count = classes.filter((c) => c.kind === 'misconception' && c.id === id).length;
    if (count > bestCount) [best, bestCount] = [id, count];
  }
  return best === null ? 'close_look' : `m:${best}`;
}

/** A move is valid if it goes to ready, close_look or m:<id> with an id of the ticket. */
function validOverride(key: unknown, ids: readonly string[]): GroupKey | null {
  if (MOVABLE_TO.includes(key as GroupKey)) return key as GroupKey;
  if (typeof key === 'string' && key.startsWith('m:') && ids.includes(key.slice(2))) return key as GroupKey;
  return null;
}

function questionDiagnosis(q: Question, classes: readonly { seat: number; c: AnswerClass }[], ids: readonly string[]): QuestionDiagnosis {
  const seatsWhere = (test: (c: AnswerClass) => boolean) => classes.filter(({ c }) => test(c)).map(({ seat }) => seat);
  const byAnswer = new Map<string, number[]>();
  for (const { seat, c } of classes) {
    if (c.kind === 'unclassified') byAnswer.set(c.answer, [...(byAnswer.get(c.answer) ?? []), seat]);
  }
  return {
    n: q.n,
    correct: seatsWhere((c) => c.kind === 'correct'),
    blank: seatsWhere((c) => c.kind === 'blank'),
    illegible: seatsWhere((c) => c.kind === 'illegible'),
    unresolved: seatsWhere((c) => c.kind === 'unresolved'),
    misconceptions: ids.map((id) => ({
      id,
      seats: seatsWhere((c) => c.kind === 'misconception' && c.id === id && !c.suggested),
      suggestedSeats: seatsWhere((c) => c.kind === 'misconception' && c.id === id && c.suggested),
    })),
    unclassified: [...byAnswer.keys()].sort(byCodeUnits).map((answer) => ({ answer, seats: byAnswer.get(answer) ?? [] })),
  };
}

/**
 * The diagnosis of a ticket. It does not validate the ticket (parseTicketContent did when it was approved) and never
 * throws on an odd document: a slip with fewer boxes than questions has the missing ones unresolved, the extra ones are
 * ignored; a null or absent box stays unresolved; if two slips of the same student arrive, the first one counts; a
 * slip of a number that is not in `seats` counts as handed in; the map entries and the classifications with an id that
 * is not in the ticket are ignored, as are the invalid moves; `overrides` null or absent counts as `{}`. All the
 * lists of numbers are in ascending order.
 */
export function diagnose(
  ticket: TicketContent,
  seats: readonly number[],
  slips: readonly SlipResult[],
  confirmed: readonly Classification[],
  suggested: readonly Classification[],
  overrides: Readonly<Record<number, GroupKey>>,
): Diagnosis {
  const ids = [...new Set(ticket.misconceptions.map((m) => m.id))];
  const known = (entry: { misconceptionId: string }) => ids.includes(entry.misconceptionId);
  const errorMap = ticket.errorMap.filter(known);
  const firm = confirmed.filter(known);
  const hinted = suggested.filter(known);

  const slipOf = new Map<number, SlipResult>();
  for (const slip of slips) if (!slipOf.has(slip.seat)) slipOf.set(slip.seat, slip);
  const submitted = ascending(slipOf.keys());
  const missing = ascending(seats.filter((seat) => !slipOf.has(seat)));

  const classesOf = new Map<number, AnswerClass[]>();
  for (const seat of submitted) {
    const boxes = slipOf.get(seat)?.boxes ?? [];
    classesOf.set(
      seat,
      ticket.questions.map((q, i) => {
        const box = i < boxes.length ? boxes[i] : null;
        return box == null ? UNRESOLVED : classifyAnswer(q, box, errorMap, firm, hinted); // null or absent: unresolved
      }),
    );
  }
  const questions = ticket.questions.map((q, i) =>
    questionDiagnosis(q, submitted.map((seat) => ({ seat, c: classesOf.get(seat)?.[i] ?? UNRESOLVED })), ids),
  );

  const moves: Readonly<Record<number, GroupKey>> = overrides ?? {}; // a document without moves may bring null
  const groupOf: Record<number, GroupKey> = {};
  for (const seat of missing) groupOf[seat] = 'not_submitted';
  for (const seat of submitted) {
    const override = Object.hasOwn(moves, seat) ? validOverride(moves[seat], ids) : null;
    groupOf[seat] = override ?? groupFor(classesOf.get(seat) ?? [], ids);
  }
  const order: GroupKey[] = ['ready', ...ids.map((id): GroupKey => `m:${id}`), 'close_look', 'to_review', 'not_submitted'];
  const everyone = ascending([...submitted, ...missing]);
  const groups = order
    .map((key) => ({ key, seats: everyone.filter((seat) => groupOf[seat] === key) }))
    .filter((group) => group.seats.length > 0);

  return { submitted, missing, questions, groups, groupOf };
}
