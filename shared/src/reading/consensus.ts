import { normalizeAnswer, sameReading } from '../answers/normalize';
import type { AnswerType, Normalized } from '../answers/types';
import {
  ON_DEVICE_MODEL,
  type BoxContext,
  type BoxReason,
  type BoxState,
  type BoxStatus,
  type ConsensusPolicy,
  type ReaderRole,
  type Reading,
} from './types';

/** The default context. Frozen: no caller can change it for everyone. */
export const NO_CONTEXT: Readonly<BoxContext> = Object.freeze({ cropFlagged: false, retriesExhausted: false });

type ResolvedBy = BoxState['resolvedBy'];

/** Total order: `at`, `readerId`, `raw` and, last, the mark. Strings with `<`, never with localeCompare. */
function byOrder(a: Reading, b: Reading): number {
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.readerId !== b.readerId) return a.readerId < b.readerId ? -1 : 1;
  if (a.raw !== b.raw) return a.raw < b.raw ? -1 : 1;
  return Number(a.mark === 'illegible') - Number(b.mark === 'illegible'); // without a mark goes first
}

function state(status: BoxStatus, fields: Partial<BoxState> = {}): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates: [], resolvedBy: null, reason: null, ...fields };
}

/** Value or blank already agreed (sameReading excludes the invalids). */
function settled(status: BoxStatus, resolvedBy: ResolvedBy, n: Normalized): BoxState {
  return state(status, { resolvedBy, ...(n.kind === 'value' ? { value: n.canonical } : { blank: true }) });
}

function review(reason: BoxReason, candidates: string[]): BoxState {
  return state('needs_review', { reason, candidates });
}

/** The mark rules over the text; an invalid text is stored as it is. */
function reviewed(type: AnswerType, teacher: Reading): BoxState {
  if (teacher.mark === 'illegible') return state('reviewed', { resolvedBy: 'teacher', illegible: true });
  const n = normalizeAnswer(type, teacher.raw);
  if (n.kind === 'blank') return state('reviewed', { resolvedBy: 'teacher', blank: true });
  return state('reviewed', { resolvedBy: 'teacher', value: n.kind === 'value' ? n.canonical : teacher.raw });
}

function isPrimary(r: Reading): boolean {
  return r.kind === 'per_box' || r.kind === 'boxes_view';
}

function onDevice(r: Reading): boolean {
  return r.model === ON_DEVICE_MODEL;
}

/** Two readings can accept a value if they come from different models, or if both are from Nano. */
function allowed(a: Reading, b: Reading): boolean {
  return a.model !== b.model || onDevice(a);
}

interface Pair {
  readings: [Reading, Reading]; // in total order
  sameModel: boolean;
}

/**
 * The primary pair: one reading from each of the first two distinct roles. Of the allowed pairs, the one that is
 * completed first in the total order wins (its latest reading comes first) and, on a tie, the one with the earlier
 * other reading. With no allowed pair, the first reading of each role, marked as same model. null with fewer than two
 * roles. `ordered` is already in total order.
 */
function primaryPair(ordered: Reading[]): Pair | null {
  const roles: ReaderRole[] = [];
  for (const r of ordered) if (isPrimary(r) && !roles.includes(r.readerId)) roles.push(r.readerId);
  if (roles.length < 2) return null;
  const two = ordered.filter((r) => isPrimary(r) && (r.readerId === roles[0] || r.readerId === roles[1]));
  for (let later = 1; later < two.length; later++) {
    for (let earlier = 0; earlier < later; earlier++) {
      const [a, b] = [two[earlier], two[later]];
      if (a.readerId !== b.readerId && allowed(a, b)) return { readings: [a, b], sameModel: false };
    }
  }
  const firstOf = (role: ReaderRole) => two.find((r) => r.readerId === role)!;
  return { readings: [firstOf(roles[0]), firstOf(roles[1])], sameModel: true };
}

/** The two primary readings that resolveBox compares, in total order. With a single role, its first reading; with none, nothing. */
export function primaryReadings(readings: readonly Reading[]): Reading[] {
  const ordered = [...readings].sort(byOrder);
  const pair = primaryPair(ordered);
  return pair ? [...pair.readings] : ordered.filter(isPrimary).slice(0, 1);
}

/** Valid canonicals without repeats, in the given order. */
function candidates(readings: Normalized[]): string[] {
  const out: string[] = [];
  for (const n of readings) if (n.kind === 'value' && !out.includes(n.canonical)) out.push(n.canonical);
  return out;
}

/** A fraction canonical N/D, without a whole part and with N of two digits or more (the canonical carries no leading zeros). */
const NO_WHOLE_PART = /^([0-9]{2,})\/([0-9]+)$/;

/**
 * An improper fraction without a whole part, like 81/2: N/D with N of two digits or more and N ≥ D. That is how both
 * cloud models read, in agreement, a mixed number written with the fraction stuck to the whole ("8 1/2" → "81/2"; set
 * B, 24 Nov). With a one-digit N there is no whole and numerator that could have been stuck together.
 */
function improperFraction(type: AnswerType, n: Normalized): boolean {
  if (type !== 'fraction' || n.kind !== 'value') return false;
  const m = NO_WHOLE_PART.exec(n.canonical);
  return m !== null && Number(m[1]) >= Number(m[2]);
}

/**
 * The state of a box, derived from its readings in any order (rules of 20 Nov and 24 Nov, spec §6.4):
 * - the teacher rules, even if there are later machine readings, with any value;
 * - with fewer than two primary roles it stays pending, or goes to review if the retries ran out;
 * - two primaries that agree are accepted, except, in this order, a pair from the same model (pending, or to review
 *   without retries), a `word` with a Nano reading, a crop with a printed edge or an improper fraction without a
 *   whole part, like 81/2 (the last three, to review);
 * - if they do not agree, dispute; with an arbiter, the tie is broken only with `arbiterAutoAccept`, if the arbiter
 *   agrees with a primary from another model, and outside a `word` with Nano, a crop with a printed edge and a verdict
 *   that is an improper fraction without a whole part; otherwise, to review (`crop_flagged` with a printed edge;
 *   otherwise `improper_fraction` when only that stopped the tiebreak; otherwise `arbiter_unconfirmed`).
 */
export function resolveBox(
  type: AnswerType,
  readings: readonly Reading[],
  policy: ConsensusPolicy,
  ctx: BoxContext = NO_CONTEXT,
): BoxState {
  const ordered = [...readings].sort(byOrder);
  const teacher = ordered.filter((r) => r.kind === 'teacher').at(-1);
  if (teacher) return reviewed(type, teacher);

  const pair = primaryPair(ordered);
  if (!pair) {
    if (!ctx.retriesExhausted) return state('pending');
    return review('retries_exhausted', candidates(ordered.filter(isPrimary).map((r) => normalizeAnswer(type, r.raw))));
  }

  const [a, b] = pair.readings;
  const [first, second] = [a, b].map((r) => normalizeAnswer(type, r.raw));
  const nanoWord = type === 'word' && (onDevice(a) || onDevice(b));
  if (sameReading(first, second)) {
    const agreed = first.kind === 'value' ? [first.canonical] : [];
    if (pair.sameModel) return ctx.retriesExhausted ? review('same_model', agreed) : state('pending', { reason: 'same_model' });
    if (nanoWord && first.kind === 'value') return review('word_local', agreed);
    if (ctx.cropFlagged) return review('crop_flagged', agreed);
    if (improperFraction(type, first)) return review('improper_fraction', agreed);
    return settled(first.kind === 'blank' ? 'blank' : 'accepted', 'consensus', first);
  }

  // In a `word` with Nano, the Nano reading goes first among the teacher's options.
  const primaries = nanoWord && !onDevice(a) ? [second, first] : [first, second];
  const arbiter = ordered.filter((r) => r.kind === 'arbiter').at(-1);
  if (!arbiter) return state('disputed', { reason: 'disagree', candidates: candidates(primaries) });
  const verdict = normalizeAnswer(type, arbiter.raw);
  // Agreeing with a primary from its own model is not an independent second reading: it does not break the tie.
  const backs = (n: Normalized, r: Reading) => sameReading(verdict, n) && r.model !== arbiter.model;
  const confirms = backs(first, a) || backs(second, b);
  const tiebreak = policy.arbiterAutoAccept && confirms && !nanoWord;
  const improper = tiebreak && improperFraction(type, verdict);
  if (tiebreak && !ctx.cropFlagged && !improper) return settled('arbitrated', 'arbiter', verdict);
  const reason = ctx.cropFlagged ? 'crop_flagged' : improper ? 'improper_fraction' : 'arbiter_unconfirmed';
  return review(reason, candidates([verdict, ...primaries]));
}
