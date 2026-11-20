import {
  ON_DEVICE_MODEL,
  type AnswerType,
  type ReadBoxInput,
  type ReadBoxOutput,
  type ReadBoxesViewInput,
  type ReadBoxesViewOutput,
  type ReaderRole,
  type Reading,
  type ReadingKind,
} from '@tiza/shared';
import type { ModelClient } from './modelClient';
import { runTask, type RouteOptions, type TaskResult } from './runTask';

export type RecipeId = 'local' | 'cloud';

export interface SlipToRead {
  boxes: { n: number; type: AnswerType; image: Blob }[]; // n desde 1, de izquierda a derecha
  boxesView: Blob; // casilleros en orden 1..n
  boxesViewReversed: Blob; // los mismos casilleros en orden n..1
  language: 'es' | 'en';
}

/** Los roles que leen una vista de casilleros entera. */
export type ViewRole = 'nano:boxes_view' | 'cloud:boxes_view' | 'cloud:boxes_view_reversed';

/**
 * `model` es el que se pidió: ON_DEVICE_MODEL en el dispositivo. `ms` es el del TaskResult y `at`, `now()`:
 * distinguen un plazo vencido de un rechazo inmediato. `box` solo en las fallas de una llamada de un solo casillero
 * (`nano:per_box` y el árbitro).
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

/** Lo que dejó un rol sobre una tira: a lo sumo una lectura por casillero (clave: su n) y sus fallas. */
export interface RoleRun {
  readings: Map<number, Reading>;
  failures: ReaderFailure[];
}

export interface SlipReadings {
  byBox: Map<number, Reading[]>;
  failures: ReaderFailure[];
}

/** Modelos de nube del laboratorio: el de cada lectura de la receta de nube y el del árbitro. */
export interface CloudModels {
  readerA: string;
  readerB: string;
  arbiter: string;
}

export type ArbiterResult = { ok: true; reading: Reading } | { ok: false; failure: ReaderFailure };

/** El rol de cada lector de las recetas del laboratorio. */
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

/** `raw` es el texto del modelo tal cual: normalizar es cosa de resolveBox. `model` es el que devolvió runTask. */
function reading(readerId: ReaderRole, kind: ReadingKind, result: Done, raw: string, at: number): Reading {
  return { readerId, kind, source: result.source, model: result.model, raw, ms: result.ms, at };
}

function readerFailure(readerId: ReaderRole, model: string, result: Failed, at: number, box?: number): ReaderFailure {
  const failure: ReaderFailure = { readerId, model, failure: result.failure, detail: result.detail, ms: result.ms, at };
  if (box !== undefined) failure.box = box;
  return failure;
}

/**
 * Por qué la numeración de una respuesta de vista no sirve, o null si cada `box` está en 1..n y ninguno se repite.
 * El motivo lleva la respuesta entera, para que una vista rechazada deje en la corrida lo que leyó.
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
 * `read_box` en el dispositivo, en serie, por cada casillero de la tira cuyo n está en `boxes`, en el orden de la tira.
 * Una llamada fallida deja una falla con su casillero y ninguna lectura.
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
    const r = await runTask<ReadBoxInput, ReadBoxOutput>(client, 'read_box', input, { route: 'on_device', image: box.image });
    if (r.ok) run.readings.set(box.n, reading(READER_IDS.localPerBox, 'per_box', r, r.json.text, now()));
    else run.failures.push(readerFailure(READER_IDS.localPerBox, ON_DEVICE_MODEL, r, now(), box.n));
  }
  return run;
}

/**
 * Una lectura de vista con un rol. `nano:boxes_view` va por el dispositivo e ignora `model`; los roles de nube van por
 * la nube con `model` (sin modelo, runTask devuelve `missing_cloud_model`). `cloud:boxes_view_reversed` lee
 * `boxesViewReversed`, con los casilleros en orden n..1; los otros dos leen `boxesView`.
 *
 * La entrada `box: k` de la respuesta es el k-ésimo casillero de la imagen, de izquierda a derecha. La forma ya la
 * validó runTask. Si una entrada trae `box` fuera de 1..n o repetido, toda la respuesta es una falla `bad_json` y el
 * rol no deja ninguna lectura de la llamada: una numeración corrida invalida todas las entradas, no solo la que sobra.
 * Un casillero sin entrada queda sin lectura de este rol.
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
  const via: RouteOptions = role === 'nano:boxes_view' ? { route: 'on_device' } : { route: 'cloud', cloudModel: model ?? '' };
  const asked = via.route === 'on_device' ? ON_DEVICE_MODEL : via.cloudModel;

  const input: ReadBoxesViewInput = { boxes: ordered.map((b, i) => ({ n: i + 1, type: b.type })), language: slip.language };
  const image = reversed ? slip.boxesViewReversed : slip.boxesView;
  const r = await runTask<ReadBoxesViewInput, ReadBoxesViewOutput>(client, 'read_boxes_view', input, { ...via, image });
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

/** Desempate de un casillero: `arbitrate_box` por la nube con `model` y la imagen del casillero. */
export async function arbitrateBox(
  client: ModelClient,
  box: Box,
  language: Language,
  model: string,
  now: () => number = Date.now,
): Promise<ArbiterResult> {
  const input: ReadBoxInput = { type: box.type, language };
  const r = await runTask<ReadBoxInput, ReadBoxOutput>(client, 'arbitrate_box', input, { route: 'cloud', cloudModel: model, image: box.image });
  if (!r.ok) return { ok: false, failure: readerFailure(READER_IDS.arbiter, model, r, now(), box.n) };
  return { ok: true, reading: reading(READER_IDS.arbiter, 'arbiter', r, r.json.text, now()) };
}

/**
 * Lee una tira con una receta del laboratorio, armada con las funciones por rol. Las llamadas van en serie.
 * - `local`: `readPerBox` con todos los casilleros, y después `readView` con `nano:boxes_view`.
 * - `cloud`: `readView` con `cloud:boxes_view` y `models.readerA`, y después con `cloud:boxes_view_reversed` y `models.readerB`.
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
