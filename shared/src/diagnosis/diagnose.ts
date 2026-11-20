import { matchesKey, normalizeAnswer } from '../answers/normalize';
import type { BoxState, BoxStatus } from '../reading/types';
import type { ErrorMapEntry, Question, TicketContent } from '../tickets/types';

/** Una respuesta sin prever asignada a un error: por la nube (sugerida) o por el docente (confirmada). */
export interface Classification {
  question: number;
  answer: string; // canónico del tipo de la pregunta
  misconceptionId: string;
}

export type AnswerClass =
  | { kind: 'correct' }
  | { kind: 'misconception'; id: string; suggested: boolean }
  | { kind: 'unclassified'; answer: string }
  | { kind: 'blank' }
  | { kind: 'illegible' }
  | { kind: 'unresolved' };

/** La tira de un alumno: boxes[i] es la pregunta i + 1. */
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
  /** Todas las del ticket, en su orden. `seats`: del mapa o confirmadas; `suggestedSeats`: sugeridas. No se pisan. */
  misconceptions: { id: string; seats: number[]; suggestedSeats: number[] }[];
  /** Ordenado por respuesta, en unidades de código. */
  unclassified: { answer: string; seats: number[] }[];
}

export interface Diagnosis {
  submitted: number[];
  missing: number[];
  questions: QuestionDiagnosis[];
  /** Solo los no vacíos: ready, los m:<id> en el orden del ticket, close_look, to_review, not_submitted. */
  groups: { key: GroupKey; seats: number[] }[];
  groupOf: Record<number, GroupKey>;
}

/** Estados con un resultado; el resto (pending, disputed, needs_review o uno desconocido) queda sin resolver. */
const SETTLED: readonly BoxStatus[] = ['accepted', 'blank', 'arbitrated', 'reviewed'];
const UNRESOLVED: AnswerClass = { kind: 'unresolved' };
/** Los traslados que el docente puede hacer, además de m:<id> con un id del ticket. */
const MOVABLE_TO: readonly GroupKey[] = ['ready', 'close_look'];

function ascending(seats: Iterable<number>): number[] {
  return [...new Set(seats)].sort((a, b) => a - b);
}

/** Orden por unidades de código UTF-16, sin reglas de idioma: el mismo en cualquier plataforma. */
function byCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * La clase de la respuesta de un casillero a una pregunta, en este orden: sin resolver; ilegible; en blanco; un valor
 * que no normaliza al tipo (el texto de un docente) queda sin clasificar tal cual; la clave; la primera entrada del
 * mapa de esa pregunta; la primera confirmada; la primera sugerida; si no, sin clasificar con el canónico. Todas las
 * comparaciones usan `matchesKey` con la equivalencia de la pregunta. Un valor vacío sin la marca de en blanco (un
 * documento raro) cuenta como en blanco. `errorMap`, `confirmed` y `suggested` tienen que venir ya sin los ids que no
 * están en el ticket: `diagnose` los filtra así.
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

/** Las reglas de grupo de un alumno que entregó (D14 y spec §6.6); gana la primera. */
function groupFor(classes: readonly AnswerClass[], ids: readonly string[]): GroupKey {
  if (classes.some((c) => c.kind === 'unresolved')) return 'to_review';
  if (classes.every((c) => c.kind === 'correct')) return 'ready';
  const empty = classes.filter((c) => c.kind === 'blank' || c.kind === 'illegible').length;
  if (2 * empty >= classes.length) return 'close_look';
  // El error que mostró en más preguntas; a igualdad, el que va antes en el ticket.
  let best: string | null = null;
  let bestCount = 0;
  for (const id of ids) {
    const count = classes.filter((c) => c.kind === 'misconception' && c.id === id).length;
    if (count > bestCount) [best, bestCount] = [id, count];
  }
  return best === null ? 'close_look' : `m:${best}`;
}

/** Un traslado vale si va a ready, close_look o m:<id> con un id del ticket. */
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
 * El diagnóstico de un ticket. No valida el ticket (lo validó parseTicketContent al aprobarlo) y nunca lanza por un
 * documento raro: una tira con menos casilleros que preguntas tiene los que faltan sin resolver, los de más se ignoran;
 * un casillero null o ausente queda sin resolver; si llegan dos tiras del mismo alumno vale la primera; una tira de un
 * número que no está en `seats` cuenta como entregada; las entradas del mapa y las clasificaciones con un id que no
 * está en el ticket se ignoran, igual que los traslados inválidos; `overrides` null o ausente cuenta como `{}`. Todas
 * las listas de números van en orden ascendente.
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
        return box == null ? UNRESOLVED : classifyAnswer(q, box, errorMap, firm, hinted); // null o ausente: sin resolver
      }),
    );
  }
  const questions = ticket.questions.map((q, i) =>
    questionDiagnosis(q, submitted.map((seat) => ({ seat, c: classesOf.get(seat)?.[i] ?? UNRESOLVED })), ids),
  );

  const moves: Readonly<Record<number, GroupKey>> = overrides ?? {}; // un documento sin traslados puede traer null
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
