import { planSlip, primaryReadings, resolveBox } from '@tiza/shared';
import type { AnswerType, AttemptLog, BoxPlanInput, BoxReason, BoxState, ConsensusPolicy, ModelLists, Reading, RecipeDecision, SlipPlan } from '@tiza/shared';
import type { SlipDoc } from '../data/schema';
import type { QueueSlip } from './store';

/*
 * The state of a slip's boxes. Two views over the same rules (resolveBox):
 * - `slipStates`, for the engine: builds this device's plan and passes resolveBox the boxes that plan counts as
 *   exhausted.
 * - `displayStates`, for the screens: uses the `exhaustedBoxes` that the engine saved with the current capture, so it
 *   does not depend on the recipe of the device that looks.
 */

type BoxReading = Reading & { box: number };

/** The saved attempt log and its exhausted boxes, only if they are from the current capture; otherwise, empty. */
export function storedAttempts(slip: SlipDoc): { log: AttemptLog; exhaustedBoxes: number[] } {
  const attempts = slip.attempts;
  if (!attempts || attempts.captureId !== slip.captureId) return { log: {}, exhaustedBoxes: [] };
  return { log: attempts.log ?? {}, exhaustedBoxes: attempts.exhaustedBoxes ?? [] };
}

/** One box per type, from 1 on, with its readings and the printed-edge mark of its crop. */
function boxInputs(slip: SlipDoc, readings: readonly BoxReading[], types: readonly AnswerType[]): BoxPlanInput[] {
  return types.map((type, i) => ({
    n: i + 1,
    type,
    readings: readings.filter((r) => r.box === i + 1),
    cropFlagged: slip.cropFlags[i] === true,
  }));
}

function resolveAll(boxes: BoxPlanInput[], policy: ConsensusPolicy, exhaustedBoxes: readonly number[]): BoxState[] {
  return boxes.map((b) => resolveBox(b.type, b.readings, policy, { cropFlagged: b.cropFlagged, retriesExhausted: exhaustedBoxes.includes(b.n) }));
}

/**
 * The engine: this device's plan (planSlip) and the states with that plan's exhausted ones. Also cloudWorkLeft
 * (rearm.ts), so the page knows whether the cloud recipe has anything to read.
 */
export function slipStates(
  q: Pick<QueueSlip, 'slip' | 'readings' | 'types'>,
  decision: RecipeDecision,
  lists: ModelLists,
  policy: ConsensusPolicy,
  online: boolean,
  now: number,
): { states: BoxState[]; plan: SlipPlan } {
  const boxes = boxInputs(q.slip, q.readings, q.types);
  const plan = planSlip(decision, boxes, storedAttempts(q.slip).log, lists, policy, online, now);
  return { states: resolveAll(boxes, policy, plan.exhaustedBoxes), plan };
}

/** The screens: the states with the saved `exhaustedBoxes`. `readings`, those of the current capture. */
export function displayStates(slip: SlipDoc, readings: (Reading & { box: number })[], types: AnswerType[], policy: ConsensusPolicy): BoxState[] {
  return resolveAll(boxInputs(slip, readings, types), policy, storedAttempts(slip).exhaustedBoxes);
}

/** Why a box goes to review when another reading could still resolve it: a recipe's attempts ran out. */
const REREADABLE: readonly BoxReason[] = ['retries_exhausted', 'same_model'];

/**
 * Whether the slip may still lack a reading: some box pending, in dispute and without an arbiter, or sent to review
 * because the attempts ran out (`retries_exhausted`, `same_model`), which belong to the recipe it was read with: with
 * another recipe or with "Read now in the cloud" it can be finished. For review because of an arbiter that does not
 * confirm, a printed edge, a Nano `word` or an improper fraction without a whole part (`improper_fraction`: in set B,
 * both cloud models made the same mistake), another reading changes nothing (task 18, F3, the controller's amendment
 * and task 6b of plan 4). It does not depend on the policy: `arbiterAutoAccept` only changes a box with an arbiter
 * between resolved states (`arbitrated`, or `needs_review` with `arbiter_unconfirmed` or `improper_fraction`).
 */
export function readingOpen(q: Pick<QueueSlip, 'slip' | 'readings' | 'types'>): boolean {
  return displayStates(q.slip, q.readings, q.types, { arbiterAutoAccept: false }).some(
    (s) => s.status === 'pending' || s.status === 'disputed' || (s.status === 'needs_review' && s.reason !== null && REREADABLE.includes(s.reason)),
  );
}

export type DisplayStatus = 'accepted' | 'blank' | 'arbitrated' | 'reviewed' | 'pending' | 'pending_retrying' | 'to_review';

/**
 * What the screen shows. `disputed` and `needs_review` go to review. A `pending` is "Pending, retrying"
 * (spec §6.4) if it is a pair from the same model or if some key of `log` has failures and is not exhausted.
 */
export function displayStatus(state: BoxState, log: AttemptLog): DisplayStatus {
  switch (state.status) {
    case 'disputed':
    case 'needs_review':
      return 'to_review';
    case 'pending': {
      const retrying = state.reason === 'same_model' || Object.values(log).some((a) => a.failures > 0 && !a.exhausted);
      return retrying ? 'pending_retrying' : 'pending';
    }
    default:
      return state.status;
  }
}

export type ReadingSource = 'ON_DEVICE' | 'IN_CLOUD' | 'RECORDED';

const SOURCE_ORDER: readonly ReadingSource[] = ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'];

/**
 * The later of two arbiters, with the same total order as resolveBox: `at`, `raw` and the mark (the role is the same).
 * Tied, `b`, which comes after: resolveBox takes the last one of a stable order.
 */
function laterArbiter(a: Reading, b: Reading): Reading {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  if (a.raw !== b.raw) return a.raw > b.raw ? a : b;
  return a.mark === 'illegible' && b.mark !== 'illegible' ? a : b;
}

function isSource(source: Reading['source']): source is ReadingSource {
  return (SOURCE_ORDER as readonly string[]).includes(source);
}

/** The sources, without repeats and in order; the models, without repeats and in the order of the readings. */
function summarize(readings: readonly Reading[]): { sources: ReadingSource[]; models: string[] } {
  const machine = readings.filter((r) => isSource(r.source));
  return {
    sources: SOURCE_ORDER.filter((s) => machine.some((r) => r.source === s)),
    models: [...new Set(machine.map((r) => r.model))],
  };
}

/**
 * The real sources and the models of the readings that support a box's state: the two primaries that resolveBox
 * compares (primaryReadings) and the last arbiter. The source labels come from here, never from the recipe.
 */
export function boxSources(readings: Reading[]): { sources: ReadingSource[]; models: string[] } {
  const backing = primaryReadings(readings);
  const arbiter = readings.filter((r) => r.kind === 'arbiter').reduce<Reading | null>((last, r) => (last ? laterArbiter(last, r) : r), null);
  return summarize(arbiter ? [...backing, arbiter] : backing);
}

/** The union of each box's `boxSources`, in box order. */
export function slipSources(readings: (Reading & { box: number })[]): { sources: ReadingSource[]; models: string[] } {
  const boxes = [...new Set(readings.map((r) => r.box))].sort((a, b) => a - b);
  const parts = boxes.map((n) => boxSources(readings.filter((r) => r.box === n)));
  return {
    sources: SOURCE_ORDER.filter((s) => parts.some((p) => p.sources.includes(s))),
    models: [...new Set(parts.flatMap((p) => p.models))],
  };
}
