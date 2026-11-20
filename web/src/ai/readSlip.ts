import type {
  AnswerType,
  ReadBoxInput,
  ReadBoxOutput,
  ReadBoxesViewInput,
  ReadBoxesViewOutput,
  Reading,
  ReadingKind,
} from '@tiza/shared';
import type { ModelClient } from './modelClient';
import { CLOUD_MODELS, runTask, type RouteOptions } from './runTask';

export type RecipeId = 'local' | 'cloud';

export interface SlipToRead {
  boxes: { n: number; type: AnswerType; image: Blob }[]; // n desde 1, de izquierda a derecha
  boxesView: Blob; // casilleros en orden 1..n
  boxesViewReversed: Blob; // los mismos casilleros en orden n..1
  language: 'es' | 'en';
}

/**
 * `ms` es el del TaskResult y `at`, `now()`: distinguen un plazo vencido de un rechazo inmediato.
 * `box` solo en las fallas de una llamada de un solo casillero (`nano:per_box` y el árbitro).
 */
export interface ReaderFailure {
  readerId: string;
  failure: string;
  detail: string;
  ms: number;
  at: number;
  box?: number;
}

export interface SlipReadings {
  byBox: Map<number, Reading[]>;
  failures: ReaderFailure[];
}

/** Modelos de nube de cada lector. Por defecto, CLOUD_MODELS. */
export interface CloudModels {
  readerA: string;
  readerB: string;
  arbiter: string;
}

export type ArbiterResult = { ok: true; reading: Reading } | { ok: false; failure: ReaderFailure };

/** Identificadores de lector. Los de nube son los que salen con CLOUD_MODELS. */
export const READER_IDS = {
  localPerBox: 'nano:per_box',
  localView: 'nano:boxes_view',
  cloudA: `cloud:${CLOUD_MODELS.readerA}:boxes_view`,
  cloudB: `cloud:${CLOUD_MODELS.readerB}:boxes_view_reversed`,
  arbiter: `cloud:${CLOUD_MODELS.arbiter}:arbiter`,
} as const;

type Box = SlipToRead['boxes'][number];
type Language = SlipToRead['language'];
type Done = { source: Reading['source']; ms: number };
type Failed = { failure: string; detail: string; ms: number };

/** El identificador de cada lector de nube sale del modelo que se usó. */
function cloudReaderIds(models: CloudModels) {
  return {
    readerA: `cloud:${models.readerA}:boxes_view`,
    readerB: `cloud:${models.readerB}:boxes_view_reversed`,
    arbiter: `cloud:${models.arbiter}:arbiter`,
  };
}

/** `raw` es el texto del modelo tal cual: normalizar es cosa de resolveBox. */
function reading(readerId: string, kind: ReadingKind, result: Done, raw: string, at: number): Reading {
  return { readerId, kind, source: result.source, raw, ms: result.ms, at };
}

function readerFailure(readerId: string, result: Failed, at: number, box?: number): ReaderFailure {
  const failure: ReaderFailure = { readerId, failure: result.failure, detail: result.detail, ms: result.ms, at };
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
 * Una lectura de vista. `ordered` son los casilleros en el orden de la imagen, de izquierda a derecha:
 * la entrada `box: k` de la respuesta es `ordered[k - 1]`. La forma ya la validó runTask. Si una entrada
 * trae `box` fuera de 1..n o repetido, toda la respuesta es una falla `bad_json` y este lector no deja
 * ninguna lectura de la llamada: una numeración corrida invalida todas las entradas, no solo la que sobra.
 * Un casillero sin entrada queda sin lectura de este lector.
 */
async function readView(
  client: ModelClient,
  out: SlipReadings,
  view: { ordered: Box[]; image: Blob; readerId: string; via: RouteOptions },
  language: Language,
  now: () => number,
): Promise<void> {
  const input: ReadBoxesViewInput = { boxes: view.ordered.map((b, i) => ({ n: i + 1, type: b.type })), language };
  const r = await runTask<ReadBoxesViewInput, ReadBoxesViewOutput>(client, 'read_boxes_view', input, { ...view.via, image: view.image });
  if (!r.ok) {
    out.failures.push(readerFailure(view.readerId, r, now()));
    return;
  }
  const at = now();
  const problem = numberingProblem(r.json.answers, view.ordered.length);
  if (problem !== null) {
    out.failures.push(readerFailure(view.readerId, { failure: 'bad_json', detail: problem, ms: r.ms }, at));
    return;
  }
  for (const entry of r.json.answers) {
    out.byBox.get(view.ordered[entry.box - 1].n)!.push(reading(view.readerId, 'boxes_view', r, entry.text, at));
  }
}

/**
 * Lee una tira con una receta. Las llamadas van en serie. Una llamada fallida deja una falla y ninguna lectura.
 * - `local`: `read_box` en el dispositivo por cada casillero, y después `read_boxes_view` con `boxesView`.
 * - `cloud`: `read_boxes_view` con `boxesView` (lector A), y después con `boxesViewReversed` (lector B).
 */
export async function readSlip(
  client: ModelClient,
  recipe: RecipeId,
  slip: SlipToRead,
  now: () => number = Date.now,
  models: CloudModels = CLOUD_MODELS,
): Promise<SlipReadings> {
  const out: SlipReadings = { byBox: new Map(slip.boxes.map((b) => [b.n, []])), failures: [] };
  if (recipe === 'local') {
    for (const box of slip.boxes) {
      const input: ReadBoxInput = { type: box.type, language: slip.language };
      const r = await runTask<ReadBoxInput, ReadBoxOutput>(client, 'read_box', input, { route: 'on_device', image: box.image });
      if (r.ok) out.byBox.get(box.n)!.push(reading(READER_IDS.localPerBox, 'per_box', r, r.json.text, now()));
      else out.failures.push(readerFailure(READER_IDS.localPerBox, r, now(), box.n));
    }
    await readView(client, out, { ordered: slip.boxes, image: slip.boxesView, readerId: READER_IDS.localView, via: { route: 'on_device' } }, slip.language, now);
    return out;
  }

  const ids = cloudReaderIds(models);
  await readView(
    client,
    out,
    { ordered: slip.boxes, image: slip.boxesView, readerId: ids.readerA, via: { route: 'cloud', cloudModel: models.readerA } },
    slip.language,
    now,
  );
  await readView(
    client,
    out,
    {
      ordered: [...slip.boxes].reverse(),
      image: slip.boxesViewReversed,
      readerId: ids.readerB,
      via: { route: 'cloud', cloudModel: models.readerB },
    },
    slip.language,
    now,
  );
  return out;
}

/** Desempate de un casillero: `arbitrate_box` por la nube con la imagen del casillero. */
export async function arbitrateBox(
  client: ModelClient,
  box: Box,
  language: Language,
  now: () => number = Date.now,
  models: CloudModels = CLOUD_MODELS,
): Promise<ArbiterResult> {
  const readerId = cloudReaderIds(models).arbiter;
  const input: ReadBoxInput = { type: box.type, language };
  const r = await runTask<ReadBoxInput, ReadBoxOutput>(client, 'arbitrate_box', input, {
    route: 'cloud',
    cloudModel: models.arbiter,
    image: box.image,
  });
  if (!r.ok) return { ok: false, failure: readerFailure(readerId, r, now(), box.n) };
  return { ok: true, reading: reading(readerId, 'arbiter', r, r.json.text, now()) };
}
