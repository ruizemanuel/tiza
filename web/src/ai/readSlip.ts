import {
  ON_DEVICE_MODEL,
  type AnswerType,
  type ReadBoxInput,
  type ReadBoxesViewInput,
  type ReadBoxesViewOutput,
  type ReaderRole,
  type Reading,
  type ReadingKind,
  type TaskRoutes,
} from '@tiza/shared';
import type { ModelClient } from './modelClient';
import { runTask, type RouteOptions, type TaskResult } from './runTask';

export type RecipeId = 'local' | 'cloud';

export interface SlipToRead {
  boxes: { n: number; type: AnswerType; image: Blob }[]; // n from 1, left to right
  boxesView: Blob; // boxes in order 1..n
  boxesViewReversed: Blob; // the same boxes in order n..1
  language: 'es' | 'en';
}

/** The roles that read a whole view of boxes. */
export type ViewRole = 'nano:boxes_view' | 'cloud:boxes_view' | 'cloud:boxes_view_reversed';

/**
 * `model` is the one that was requested: ON_DEVICE_MODEL on the device. `ms` is the TaskResult's and `at`, `now()`:
 * they tell an expired deadline from an immediate rejection. `box` only in the failures of a single-box call
 * (`nano:per_box` and the arbiter).
 */
export interface ReaderFailure {
  readerId: ReaderRole;
  model: string;
  failure: string;
  detail: string;
  ms: number;
  at: number;
  box?: number;
}

/** What a role left on a slip: at most one reading per box (key: its n) and its failures. */
export interface RoleRun {
  readings: Map<number, Reading>;
  failures: ReaderFailure[];
}

export interface SlipReadings {
  byBox: Map<number, Reading[]>;
  failures: ReaderFailure[];
}

/** Cloud models of the lab: the one for each reading of the cloud recipe and the arbiter's. */
export interface CloudModels {
  readerA: string;
  readerB: string;
  arbiter: string;
}

export type ArbiterResult = { ok: true; reading: Reading } | { ok: false; failure: ReaderFailure };

/** The role of each reader in the lab recipes. */
export const READER_IDS = {
  localPerBox: 'nano:per_box',
  localView: 'nano:boxes_view',
  cloudA: 'cloud:boxes_view',
  cloudB: 'cloud:boxes_view_reversed',
  arbiter: 'cloud:arbiter',
} as const;

type Box = SlipToRead['boxes'][number];
type Language = SlipToRead['language'];
type Done = Extract<TaskResult<unknown>, { ok: true }>;
type Failed = { failure: string; detail: string; ms: number };

/** `raw` is the model's text as is: normalising is resolveBox's business. `model` is the one runTask returned. */
function reading(readerId: ReaderRole, kind: ReadingKind, result: Done, raw: string, at: number): Reading {
  return { readerId, kind, source: result.source, model: result.model, raw, ms: result.ms, at };
}

function readerFailure(readerId: ReaderRole, model: string, result: Failed, at: number, box?: number): ReaderFailure {
  const failure: ReaderFailure = { readerId, model, failure: result.failure, detail: result.detail, ms: result.ms, at };
  if (box !== undefined) failure.box = box;
  return failure;
}

/**
 * Why the numbering of a view response is no good, or null if every `box` is in 1..n and none is repeated.
 * The reason carries the whole response, so a rejected view leaves in the run what it read.
 */
function numberingProblem(answers: ReadBoxesViewOutput['answers'], n: number): string | null {
  const raw = JSON.stringify(answers);
  const seen = new Set<number>();
  for (const { box } of answers) {
    if (box < 1 || box > n) return `casillero ${box} fuera de 1..${n}: ${raw}`;
    if (seen.has(box)) return `casillero ${box} repetido: ${raw}`;
    seen.add(box);
  }
  return null;
}

/**
 * `read_box` on the device, in series, for each box of the slip whose n is in `boxes`, in the slip's order.
 * A failed call leaves a failure with its box and no reading.
 */
export async function readPerBox(
  client: ModelClient,
  slip: SlipToRead,
  boxes: number[],
  now: () => number = Date.now,
): Promise<RoleRun> {
  const run: RoleRun = { readings: new Map(), failures: [] };
  for (const box of slip.boxes.filter((b) => boxes.includes(b.n))) {
    const input: ReadBoxInput = { type: box.type, language: slip.language };
    const r = await runTask(client, 'read_box', input, { route: 'on_device', image: box.image });
    if (r.ok) run.readings.set(box.n, reading(READER_IDS.localPerBox, 'per_box', r, r.json.text, now()));
    else run.failures.push(readerFailure(READER_IDS.localPerBox, ON_DEVICE_MODEL, r, now(), box.n));
  }
  return run;
}

/**
 * A view reading with a role. `nano:boxes_view` goes through the device and ignores `model`; the cloud roles go
 * through the cloud with `model` (without a model, runTask returns `missing_cloud_model`). `cloud:boxes_view_reversed`
 * reads `boxesViewReversed`, with the boxes in order n..1; the other two read `boxesView`.
 *
 * The response entry `box: k` is the k-th box of the image, left to right. runTask already validated the shape. If an
 * entry has `box` outside 1..n or repeated, the whole response is a `bad_json` failure and the role leaves no reading
 * from the call: a shifted numbering invalidates all the entries, not just the extra one.
 * A box without an entry is left without a reading from this role.
 */
export async function readView(
  client: ModelClient,
  role: ViewRole,
  slip: SlipToRead,
  model: string | null,
  now: () => number = Date.now,
): Promise<RoleRun> {
  const run: RoleRun = { readings: new Map(), failures: [] };
  const reversed = role === 'cloud:boxes_view_reversed';
  const ordered = reversed ? [...slip.boxes].reverse() : slip.boxes;
  const via: RouteOptions<TaskRoutes['read_boxes_view']> = role === 'nano:boxes_view' ? { route: 'on_device' } : { route: 'cloud', cloudModel: model ?? '' };
  const asked = via.route === 'on_device' ? ON_DEVICE_MODEL : via.cloudModel;

  const input: ReadBoxesViewInput = { boxes: ordered.map((b, i) => ({ n: i + 1, type: b.type })), language: slip.language };
  const image = reversed ? slip.boxesViewReversed : slip.boxesView;
  const r = await runTask(client, 'read_boxes_view', input, { ...via, image });
  if (!r.ok) {
    run.failures.push(readerFailure(role, asked, r, now()));
    return run;
  }
  const at = now();
  const problem = numberingProblem(r.json.answers, ordered.length);
  if (problem !== null) {
    run.failures.push(readerFailure(role, asked, { failure: 'bad_json', detail: problem, ms: r.ms }, at));
    return run;
  }
  for (const entry of r.json.answers) run.readings.set(ordered[entry.box - 1].n, reading(role, 'boxes_view', r, entry.text, at));
  return run;
}

/** Tie-break of a box: `arbitrate_box` through the cloud with `model` and the box's image. */
export async function arbitrateBox(
  client: ModelClient,
  box: Box,
  language: Language,
  model: string,
  now: () => number = Date.now,
): Promise<ArbiterResult> {
  const input: ReadBoxInput = { type: box.type, language };
  const r = await runTask(client, 'arbitrate_box', input, { route: 'cloud', cloudModel: model, image: box.image });
  if (!r.ok) return { ok: false, failure: readerFailure(READER_IDS.arbiter, model, r, now(), box.n) };
  return { ok: true, reading: reading(READER_IDS.arbiter, 'arbiter', r, r.json.text, now()) };
}

/**
 * Reads a slip with a lab recipe, built from the per-role functions. The calls go in series.
 * - `local`: `readPerBox` with all the boxes, and then `readView` with `nano:boxes_view`.
 * - `cloud`: `readView` with `cloud:boxes_view` and `models.readerA`, and then with `cloud:boxes_view_reversed` and `models.readerB`.
 */
export async function readSlip(
  client: ModelClient,
  recipe: RecipeId,
  slip: SlipToRead,
  models: CloudModels,
  now: () => number = Date.now,
): Promise<SlipReadings> {
  const runs: RoleRun[] = [];
  if (recipe === 'local') {
    runs.push(await readPerBox(client, slip, slip.boxes.map((b) => b.n), now));
    runs.push(await readView(client, READER_IDS.localView, slip, null, now));
  } else {
    runs.push(await readView(client, READER_IDS.cloudA, slip, models.readerA, now));
    runs.push(await readView(client, READER_IDS.cloudB, slip, models.readerB, now));
  }

  const out: SlipReadings = { byBox: new Map(slip.boxes.map((b) => [b.n, []])), failures: [] };
  for (const run of runs) {
    for (const [n, r] of run.readings) out.byBox.get(n)!.push(r);
    out.failures.push(...run.failures);
  }
  return out;
}
