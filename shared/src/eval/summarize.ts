import { matchesKey, normalizeAnswer, sameReading } from '../answers/normalize';
import type { AnswerType, EquivalenceOptions, Normalized } from '../answers/types';
import { primaryReadings } from '../reading/consensus';
import type { BoxState, BoxStatus, Reading } from '../reading/types';

/** A box of an evaluation run: what was expected, the readings and the state that resulted. */
export interface EvalRow {
  sheet: string;
  boxId: string;
  type: AnswerType;
  expected: string;
  readings: Reading[];
  state: BoxState;
}

export interface EvalSummary {
  n: number;
  autoAccepted: number; // accepted + blank + arbitrated
  silentErrors: { sheet: string; boxId: string; expected: string; got: string | null }[];
  byStatus: Record<BoxStatus, number>;
  autoAcceptRate: number; // autoAccepted / n
  perReader: Record<string, { n: number; correct: number; avgMs: number }>; // key: `${readerId}|${model}`
  sharedWrongValues: number; // boxes where the primary pair of resolveBox gave the same wrong value
}

const AUTO_ACCEPTED: BoxStatus[] = ['accepted', 'blank', 'arbitrated'];

function emptyByStatus(): Record<BoxStatus, number> {
  return { pending: 0, accepted: 0, blank: 0, disputed: 0, arbitrated: 0, needs_review: 0, reviewed: 0 };
}

/** An invalid is never correct; blank only if what was expected normalizes to blank. */
function isCorrect(type: AnswerType, got: Normalized, expected: Normalized, opts: EquivalenceOptions): boolean {
  if (got.kind === 'blank') return expected.kind === 'blank';
  return got.kind === 'value' && expected.kind === 'value' && matchesKey(type, got.canonical, expected.canonical, opts);
}

/** What the state takes as read. A state with neither value nor blank is never correct. */
function settledReading(state: BoxState): Normalized {
  if (state.blank) return { kind: 'blank' };
  return state.value === null ? { kind: 'invalid', raw: '' } : { kind: 'value', canonical: state.value };
}

/**
 * Summarizes a run. What was expected is normalized with the type of each box and compared with `matchesKey`.
 * `perReader` separates the readers by role and model; its `avgMs` averages the readings that carry `ms` and, with none, is 0.
 */
export function summarizeRun(rows: EvalRow[], opts: EquivalenceOptions): EvalSummary {
  const byStatus = emptyByStatus();
  const silentErrors: EvalSummary['silentErrors'] = [];
  const readers = new Map<string, { n: number; correct: number; msTotal: number; msCount: number }>();
  let autoAccepted = 0;
  let sharedWrongValues = 0;

  for (const row of rows) {
    const expected = normalizeAnswer(row.type, row.expected);
    byStatus[row.state.status]++;

    if (AUTO_ACCEPTED.includes(row.state.status)) {
      autoAccepted++;
      if (!isCorrect(row.type, settledReading(row.state), expected, opts)) {
        silentErrors.push({ sheet: row.sheet, boxId: row.boxId, expected: row.expected, got: row.state.value });
      }
    }

    for (const r of row.readings) {
      const key = `${r.readerId}|${r.model}`;
      let stats = readers.get(key);
      if (!stats) {
        stats = { n: 0, correct: 0, msTotal: 0, msCount: 0 };
        readers.set(key, stats);
      }
      stats.n++;
      if (isCorrect(row.type, normalizeAnswer(row.type, r.raw), expected, opts)) stats.correct++;
      if (r.ms !== undefined) {
        stats.msTotal += r.ms;
        stats.msCount++;
      }
    }

    const pair = primaryReadings(row.readings).map((r) => normalizeAnswer(row.type, r.raw));
    if (pair.length === 2 && sameReading(pair[0], pair[1]) && !isCorrect(row.type, pair[0], expected, opts)) {
      sharedWrongValues++;
    }
  }

  const perReader: EvalSummary['perReader'] = {};
  for (const [key, s] of readers) {
    perReader[key] = { n: s.n, correct: s.correct, avgMs: s.msCount === 0 ? 0 : s.msTotal / s.msCount };
  }
  return {
    n: rows.length,
    autoAccepted,
    silentErrors,
    byStatus,
    autoAcceptRate: rows.length === 0 ? 0 : autoAccepted / rows.length,
    perReader,
    sharedWrongValues,
  };
}
