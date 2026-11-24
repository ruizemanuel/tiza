import type { AnswerType } from '../answers/types';
import { resolveBox } from './consensus';
import type { RecipeDecision } from './routing';
import { ON_DEVICE_MODEL, type BoxState, type ConsensusPolicy, type ReaderRole, type Reading } from './types';

/** Attempts per key, the first included (spec §6.4, "Cloud failures"). */
export const MAX_ATTEMPTS = 4;
/** Wait after attempt 1, 2 and 3, whether it failed or not. */
export const RETRY_WAITS_MS = [60000, 240000, 900000] as const;
/** Deadline of each cloud call. When it expires, the SDK throws an error and runTask turns it into model_error. */
export const CLOUD_TIMEOUT_MS = 60000;
/** Deadline of each Nano call. */
export const ON_DEVICE_TIMEOUT_MS = 120000;
/** Minimum gap between two calls to the same model: 15 calls per minute per model (R4). */
export const MODEL_MIN_INTERVAL_MS = 4000;
/** The runTask failures that are retried. Any other exhausts the key on the spot. */
export const RETRYABLE_FAILURES: readonly string[] = ['model_error', 'bad_json'];

/** The key of the attempt log: the role in the views; `${role}#${n}` in nano:per_box and cloud:arbiter. */
export type AttemptKey = string;

/** The roles that read one box per call, and so carry the number in the key. */
function perBox(role: ReaderRole): boolean {
  return role === 'nano:per_box' || role === 'cloud:arbiter';
}

export function attemptKey(role: ReaderRole, box?: number): AttemptKey {
  if (!perBox(role)) return role;
  if (box === undefined) throw new Error(`the key of ${role} needs the box number`);
  return `${role}#${box}`;
}

export interface RoleAttempts {
  count: number;
  failures: number;
  nextAt: number; // epoch ms from which it can be called again
  exhausted: boolean;
  lastFailure: string | null;
  models: string[]; // the model of each attempt, in order
}
export type AttemptLog = Record<AttemptKey, RoleAttempts>;

/** The ordered lists of cloud models from Remote Config. */
export interface ModelLists {
  reader1: string[]; // cloud:boxes_view
  reader2: string[]; // cloud:boxes_view_reversed
  arbiter: string[]; // cloud:arbiter
}

/**
 * Walks `list` from position `attempt % n` and returns the first model that is not in `avoid`. If all of them are,
 * the one at position `attempt % n`. With an empty list, null.
 */
export function pickModel(list: readonly string[], avoid: readonly string[], attempt: number): string | null {
  const n = list.length;
  if (n === 0) return null;
  const start = attempt % n;
  for (let i = 0; i < n; i++) {
    const model = list[(start + i) % n];
    if (!avoid.includes(model)) return model;
  }
  return list[start];
}

/**
 * Records an attempt of `key` and returns a new log. The key is exhausted by a failure that is not retried or on
 * reaching the cap, and once exhausted it stays exhausted: the late result of a call that was already in flight does
 * not reopen it. Exhausted, `nextAt` is `now`. Otherwise it waits `RETRY_WAITS_MS[count − 1]`; a success also waits,
 * because a re-read with another model may be needed afterwards (D7), and the cap cuts that cycle.
 */
export function recordAttempt(
  log: AttemptLog,
  key: AttemptKey,
  outcome: { ok: true } | { ok: false; failure: string },
  model: string,
  now: number,
): AttemptLog {
  const prev = log[key];
  const count = (prev?.count ?? 0) + 1;
  const failure = outcome.ok ? null : outcome.failure;
  const exhausted =
    prev?.exhausted === true || (failure !== null && !RETRYABLE_FAILURES.includes(failure)) || count >= MAX_ATTEMPTS;
  return {
    ...log,
    [key]: {
      count,
      failures: (prev?.failures ?? 0) + (failure === null ? 0 : 1),
      nextAt: exhausted ? now : now + RETRY_WAITS_MS[count - 1],
      exhausted,
      lastFailure: failure,
      models: [...(prev?.models ?? []), model],
    },
  };
}

export interface BoxPlanInput {
  n: number;
  type: AnswerType;
  readings: Reading[];
  cropFlagged: boolean;
}
export interface PlannedCall {
  role: Exclude<ReaderRole, 'teacher'>;
  model: string;
  boxes: number[]; // in ascending order; a view lists all the boxes of the slip
}
export interface SlipPlan {
  calls: PlannedCall[]; // in the order the engine runs them
  wakeAt: number | null; // the smallest nextAt of the calls that are waiting; null if none is waiting
  exhaustedBoxes: number[]; // pending with no call that could complete them
}

type MachineRole = PlannedCall['role'];

/** What happens in this plan with a call that is needed. */
type CallStatus = { kind: 'planned'; model: string } | { kind: 'waiting' | 'exhausted' | 'offline' };

interface SlipBox extends BoxPlanInput {
  state: BoxState;
}

const CLOUD_PRIMARY: readonly ReaderRole[] = ['cloud:boxes_view', 'cloud:boxes_view_reversed'];

function has(b: SlipBox, role: ReaderRole): boolean {
  return b.readings.some((r) => r.readerId === role);
}

/** A box needs a role if the teacher did not resolve it and it has no reading of that role. */
function needs(b: SlipBox, role: ReaderRole): boolean {
  return b.state.status !== 'reviewed' && !has(b, role);
}

function sameModelPending(b: SlipBox): boolean {
  return b.state.status === 'pending' && b.state.reason === 'same_model';
}

/** The models, without repeats, of the readings of those roles. */
function modelsOf(readings: readonly Reading[], roles: readonly ReaderRole[]): string[] {
  return [...new Set(readings.filter((r) => roles.includes(r.readerId)).map((r) => r.model))];
}

/**
 * Which calls a slip still needs according to the recipe and the attempt log (spec §6.4, "Cloud failures").
 * With `wait` or `none` there is nothing to do. It never plans a cloud call offline; that call does not
 * count as exhausted or as waiting either.
 */
export function planSlip(
  decision: RecipeDecision,
  boxes: BoxPlanInput[],
  log: AttemptLog,
  lists: ModelLists,
  policy: ConsensusPolicy,
  online: boolean,
  now: number,
): SlipPlan {
  if (decision.recipe !== 'local' && decision.recipe !== 'cloud') return { calls: [], wakeAt: null, exhaustedBoxes: [] };

  const slip: SlipBox[] = [...boxes]
    .sort((a, b) => a.n - b.n)
    .map((b) => ({ ...b, state: resolveBox(b.type, b.readings, policy, { cropFlagged: b.cropFlagged, retriesExhausted: false }) }));
  const allBoxes = slip.map((b) => b.n);
  const slipReadings = slip.flatMap((b) => b.readings);
  const calls: PlannedCall[] = [];
  const waits: number[] = [];
  const completers = new Map<number, CallStatus[]>(allBoxes.map((n) => [n, []])); // the calls that would complete each box

  /** The model of a cloud call (D7), or null if the key counts as exhausted for this plan. */
  function cloudModel(key: AttemptKey, list: readonly string[], avoid: readonly string[], reread: boolean): string | null {
    const k = log[key]?.count ?? 0;
    const picked = pickModel(list, avoid, k);
    if (picked === null) return null; // empty list
    if (reread) return avoid.includes(picked) ? null : picked; // repeating the same model does not complete the pair
    return k <= 1 ? picked : list[k % list.length];
  }

  function status(role: MachineRole, key: AttemptKey, model: () => string | null): CallStatus {
    if (role.startsWith('cloud:') && !online) return { kind: 'offline' };
    const attempts = log[key];
    if (attempts?.exhausted) return { kind: 'exhausted' };
    if (attempts && attempts.nextAt > now) {
      waits.push(attempts.nextAt);
      return { kind: 'waiting' };
    }
    const m = model();
    return m === null ? { kind: 'exhausted' } : { kind: 'planned', model: m };
  }

  /** A view, if some box needs it: it reads the whole slip in a single call. */
  function view(role: MachineRole, needed: SlipBox[], model: () => string | null): void {
    if (needed.length === 0) return;
    const s = status(role, role, model);
    for (const b of needed) completers.get(b.n)!.push(s);
    if (s.kind === 'planned') calls.push({ role, model: s.model, boxes: [...allBoxes] }); // one array per call
  }

  if (decision.recipe === 'local') {
    const ready: number[] = [];
    for (const b of slip.filter((b) => needs(b, 'nano:per_box'))) {
      const s = status('nano:per_box', attemptKey('nano:per_box', b.n), () => ON_DEVICE_MODEL);
      completers.get(b.n)!.push(s);
      if (s.kind === 'planned') ready.push(b.n);
    }
    if (ready.length > 0) calls.push({ role: 'nano:per_box', model: ON_DEVICE_MODEL, boxes: ready });

    if (decision.reading2 === 'nano') {
      view('nano:boxes_view', slip.filter((b) => needs(b, 'nano:boxes_view')), () => ON_DEVICE_MODEL);
    } else {
      const avoid = modelsOf(slipReadings, ['cloud:boxes_view_reversed']);
      view('cloud:boxes_view', slip.filter((b) => needs(b, 'cloud:boxes_view')), () => cloudModel('cloud:boxes_view', lists.reader1, avoid, false));
    }

    if (decision.arbiter) {
      for (const b of slip.filter((b) => b.state.status === 'disputed' && !has(b, 'cloud:arbiter'))) {
        const key = attemptKey('cloud:arbiter', b.n);
        const avoid = modelsOf(b.readings, CLOUD_PRIMARY);
        const s = status('cloud:arbiter', key, () => cloudModel(key, lists.arbiter, avoid, false));
        if (s.kind === 'planned') calls.push({ role: 'cloud:arbiter', model: s.model, boxes: [b.n] });
      }
    }
  } else {
    const avoidC = modelsOf(slipReadings, ['cloud:boxes_view_reversed']);
    view('cloud:boxes_view', slip.filter((b) => needs(b, 'cloud:boxes_view')), () => cloudModel('cloud:boxes_view', lists.reader1, avoidC, false));

    // A pair from the same model has both views: if no box needs the reversed one, it is a re-read.
    const reread = !slip.some((b) => needs(b, 'cloud:boxes_view_reversed'));
    const avoidD = modelsOf(slipReadings, ['cloud:boxes_view']);
    view(
      'cloud:boxes_view_reversed',
      slip.filter((b) => needs(b, 'cloud:boxes_view_reversed') || sameModelPending(b)),
      () => cloudModel('cloud:boxes_view_reversed', lists.reader2, avoidD, reread),
    );
  }

  return {
    calls,
    wakeAt: waits.length > 0 ? Math.min(...waits) : null,
    // A box in dispute with the arbiter exhausted does not count: it already goes to review.
    exhaustedBoxes: slip
      .filter((b) => b.state.status === 'pending' && completers.get(b.n)!.every((s) => s.kind === 'exhausted'))
      .map((b) => b.n),
  };
}
