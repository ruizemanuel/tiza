import type { AnswerType } from '../answers/types';
import { resolveBox } from './consensus';
import type { RecipeDecision } from './routing';
import { ON_DEVICE_MODEL, type BoxState, type ConsensusPolicy, type ReaderRole, type Reading } from './types';

/** Intentos por clave, el primero incluido (spec §6.4, "Fallas de la nube"). */
export const MAX_ATTEMPTS = 4;
/** Espera después del intento 1, 2 y 3, haya fallado o no. */
export const RETRY_WAITS_MS = [60000, 240000, 900000] as const;
/** Plazo de cada llamada a la nube. Al vencer, el SDK lanza un error y runTask lo vuelve model_error. */
export const CLOUD_TIMEOUT_MS = 60000;
/** Plazo de cada llamada a Nano. */
export const ON_DEVICE_TIMEOUT_MS = 120000;
/** Separación mínima entre dos llamadas al mismo modelo: 15 llamadas por minuto por modelo (R4). */
export const MODEL_MIN_INTERVAL_MS = 4000;
/** Las fallas de runTask que se reintentan. Cualquier otra agota la clave en el acto. */
export const RETRYABLE_FAILURES: readonly string[] = ['model_error', 'bad_json'];

/** La clave del registro de intentos: el rol en las vistas; `${rol}#${n}` en nano:per_box y cloud:arbiter. */
export type AttemptKey = string;

/** Los roles que leen un casillero por llamada, y por eso llevan el número en la clave. */
function perBox(role: ReaderRole): boolean {
  return role === 'nano:per_box' || role === 'cloud:arbiter';
}

export function attemptKey(role: ReaderRole, box?: number): AttemptKey {
  if (!perBox(role)) return role;
  if (box === undefined) throw new Error(`la clave de ${role} necesita el número de casillero`);
  return `${role}#${box}`;
}

export interface RoleAttempts {
  count: number;
  failures: number;
  nextAt: number; // epoch ms desde el que se puede volver a llamar
  exhausted: boolean;
  lastFailure: string | null;
  models: string[]; // el modelo de cada intento, en orden
}
export type AttemptLog = Record<AttemptKey, RoleAttempts>;

/** Las listas ordenadas de modelos de nube de Remote Config. */
export interface ModelLists {
  reader1: string[]; // cloud:boxes_view
  reader2: string[]; // cloud:boxes_view_reversed
  arbiter: string[]; // cloud:arbiter
}

/**
 * Recorre `list` desde la posición `attempt % n` y devuelve el primer modelo que no está en `avoid`. Si todos lo
 * están, el de la posición `attempt % n`. Con la lista vacía, null.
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
 * Anota un intento de `key` y devuelve un registro nuevo. La clave se agota con una falla que no se reintenta o al
 * llegar al tope, y una vez agotada queda agotada: el resultado tardío de una llamada que ya estaba en curso no la
 * reabre. Agotada, `nextAt` es `now`. Si no, espera `RETRY_WAITS_MS[count − 1]`; un éxito también espera, porque
 * después puede hacer falta una relectura con otro modelo (D7), y el tope corta ese ciclo.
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
  boxes: number[]; // en orden ascendente; una vista lista todos los casilleros de la tira
}
export interface SlipPlan {
  calls: PlannedCall[]; // en el orden en que el motor las corre
  wakeAt: number | null; // el menor nextAt de las llamadas que esperan; null si ninguna espera
  exhaustedBoxes: number[]; // pendientes sin ninguna llamada que los pueda completar
}

type MachineRole = PlannedCall['role'];

/** Qué pasa en este plan con una llamada que hace falta. */
type CallStatus = { kind: 'planned'; model: string } | { kind: 'waiting' | 'exhausted' | 'offline' };

interface SlipBox extends BoxPlanInput {
  state: BoxState;
}

const CLOUD_PRIMARY: readonly ReaderRole[] = ['cloud:boxes_view', 'cloud:boxes_view_reversed'];

function has(b: SlipBox, role: ReaderRole): boolean {
  return b.readings.some((r) => r.readerId === role);
}

/** Un casillero necesita un rol si no lo resolvió el docente y no tiene ninguna lectura de ese rol. */
function needs(b: SlipBox, role: ReaderRole): boolean {
  return b.state.status !== 'reviewed' && !has(b, role);
}

function sameModelPending(b: SlipBox): boolean {
  return b.state.status === 'pending' && b.state.reason === 'same_model';
}

/** Los modelos, sin repetir, de las lecturas de esos roles. */
function modelsOf(readings: readonly Reading[], roles: readonly ReaderRole[]): string[] {
  return [...new Set(readings.filter((r) => roles.includes(r.readerId)).map((r) => r.model))];
}

/**
 * Qué llamadas le faltan a una tira según la receta y el registro de intentos (spec §6.4, "Fallas de la nube").
 * Con `wait` o `none` no hay nada que hacer. Nunca planea una llamada de nube sin conexión; esa llamada tampoco
 * cuenta como agotada ni como espera.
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
  const completers = new Map<number, CallStatus[]>(allBoxes.map((n) => [n, []])); // las llamadas que completarían cada casillero

  /** El modelo de una llamada de nube (D7), o null si la clave cuenta como agotada para este plan. */
  function cloudModel(key: AttemptKey, list: readonly string[], avoid: readonly string[], reread: boolean): string | null {
    const k = log[key]?.count ?? 0;
    const picked = pickModel(list, avoid, k);
    if (picked === null) return null; // lista vacía
    if (reread) return avoid.includes(picked) ? null : picked; // repetir el mismo modelo no completa el par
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

  /** Una vista, si algún casillero la necesita: lee toda la tira en una sola llamada. */
  function view(role: MachineRole, needed: SlipBox[], model: () => string | null): void {
    if (needed.length === 0) return;
    const s = status(role, role, model);
    for (const b of needed) completers.get(b.n)!.push(s);
    if (s.kind === 'planned') calls.push({ role, model: s.model, boxes: [...allBoxes] }); // un arreglo por llamada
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

    // Un par del mismo modelo tiene las dos vistas: si ningún casillero necesita la invertida, es una relectura.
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
    // Un casillero en disputa con el árbitro agotado no entra: ya va a revisión.
    exhaustedBoxes: slip
      .filter((b) => b.state.status === 'pending' && completers.get(b.n)!.every((s) => s.kind === 'exhausted'))
      .map((b) => b.n),
  };
}
