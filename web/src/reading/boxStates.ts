import { planSlip, primaryReadings, resolveBox } from '@tiza/shared';
import type { AnswerType, AttemptLog, BoxPlanInput, BoxReason, BoxState, ConsensusPolicy, ModelLists, Reading, RecipeDecision, SlipPlan } from '@tiza/shared';
import type { SlipDoc } from '../data/schema';
import type { QueueSlip } from './store';

/*
 * El estado de los casilleros de una tira. Dos miradas sobre las mismas reglas (resolveBox):
 * - `slipStates`, para el motor: arma el plan de este equipo y le pasa a resolveBox los casilleros que ese plan da
 *   por agotados.
 * - `displayStates`, para las pantallas: usa el `exhaustedBoxes` que guardó el motor con la captura vigente, así que
 *   no depende de la receta del equipo que mira.
 */

type BoxReading = Reading & { box: number };

/** El registro de intentos guardado y sus casilleros agotados, solo si son de la captura vigente; si no, vacíos. */
export function storedAttempts(slip: SlipDoc): { log: AttemptLog; exhaustedBoxes: number[] } {
  const attempts = slip.attempts;
  if (!attempts || attempts.captureId !== slip.captureId) return { log: {}, exhaustedBoxes: [] };
  return { log: attempts.log ?? {}, exhaustedBoxes: attempts.exhaustedBoxes ?? [] };
}

/** Un casillero por tipo, del 1 en adelante, con sus lecturas y la marca de borde impreso de su recorte. */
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
 * El motor: el plan de este equipo (planSlip) y los estados con los agotados de ese plan. También cloudWorkLeft
 * (rearm.ts), para que la página sepa si la receta de nube tiene algo que leer.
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

/** Las pantallas: los estados con el `exhaustedBoxes` guardado. `readings`, las de la captura vigente. */
export function displayStates(slip: SlipDoc, readings: (Reading & { box: number })[], types: AnswerType[], policy: ConsensusPolicy): BoxState[] {
  return resolveAll(boxInputs(slip, readings, types), policy, storedAttempts(slip).exhaustedBoxes);
}

/** Por qué un casillero va a revisión cuando otra lectura todavía lo puede resolver: se agotaron los intentos de una receta. */
const REREADABLE: readonly BoxReason[] = ['retries_exhausted', 'same_model'];

/**
 * Si a la tira todavía le puede faltar una lectura: algún casillero pendiente, en disputa y sin árbitro, o a revisión
 * porque se agotaron los intentos (`retries_exhausted`, `same_model`), que son de la receta con que se leyó: con otra
 * receta o con "leer ahora en la nube" se puede terminar. A revisión por un árbitro que no confirma, un borde impreso,
 * un `word` de Nano o una fracción impropia sin parte entera (`improper_fraction`: en el conjunto B, los dos modelos de
 * nube cometieron el mismo error), otra lectura no cambia nada (tarea 18, F3, la enmienda del controlador y la tarea 6b
 * del plan 4). No depende de la política: `arbiterAutoAccept` solo cambia un casillero con árbitro entre estados
 * resueltos (`arbitrated`, o `needs_review` con `arbiter_unconfirmed` o `improper_fraction`).
 */
export function readingOpen(q: Pick<QueueSlip, 'slip' | 'readings' | 'types'>): boolean {
  return displayStates(q.slip, q.readings, q.types, { arbiterAutoAccept: false }).some(
    (s) => s.status === 'pending' || s.status === 'disputed' || (s.status === 'needs_review' && s.reason !== null && REREADABLE.includes(s.reason)),
  );
}

export type DisplayStatus = 'accepted' | 'blank' | 'arbitrated' | 'reviewed' | 'pending' | 'pending_retrying' | 'to_review';

/**
 * Lo que muestra la pantalla. `disputed` y `needs_review` van a revisión. Un `pending` está "pendiente, reintentando"
 * (spec §6.4) si es un par del mismo modelo o si alguna clave de `log` tiene fallas y no está agotada.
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
 * El más tardío de dos árbitros, con el mismo orden total que resolveBox: `at`, `raw` y la marca (el rol es el mismo).
 * Empatados, `b`, que viene después: resolveBox toma el último de un orden estable.
 */
function laterArbiter(a: Reading, b: Reading): Reading {
  if (a.at !== b.at) return a.at > b.at ? a : b;
  if (a.raw !== b.raw) return a.raw > b.raw ? a : b;
  return a.mark === 'illegible' && b.mark !== 'illegible' ? a : b;
}

function isSource(source: Reading['source']): source is ReadingSource {
  return (SOURCE_ORDER as readonly string[]).includes(source);
}

/** Las fuentes, sin repetir y en orden; los modelos, sin repetir y en el orden de las lecturas. */
function summarize(readings: readonly Reading[]): { sources: ReadingSource[]; models: string[] } {
  const machine = readings.filter((r) => isSource(r.source));
  return {
    sources: SOURCE_ORDER.filter((s) => machine.some((r) => r.source === s)),
    models: [...new Set(machine.map((r) => r.model))],
  };
}

/**
 * Las fuentes reales y los modelos de las lecturas que sostienen el estado de un casillero: las dos primarias que
 * compara resolveBox (primaryReadings) y el último árbitro. De acá salen las etiquetas de fuente, nunca de la receta.
 */
export function boxSources(readings: Reading[]): { sources: ReadingSource[]; models: string[] } {
  const backing = primaryReadings(readings);
  const arbiter = readings.filter((r) => r.kind === 'arbiter').reduce<Reading | null>((last, r) => (last ? laterArbiter(last, r) : r), null);
  return summarize(arbiter ? [...backing, arbiter] : backing);
}

/** La unión de `boxSources` de cada casillero, en orden de casillero. */
export function slipSources(readings: (Reading & { box: number })[]): { sources: ReadingSource[]; models: string[] } {
  const boxes = [...new Set(readings.map((r) => r.box))].sort((a, b) => a - b);
  const parts = boxes.map((n) => boxSources(readings.filter((r) => r.box === n)));
  return {
    sources: SOURCE_ORDER.filter((s) => parts.some((p) => p.sources.includes(s))),
    models: [...new Set(parts.flatMap((p) => p.models))],
  };
}
