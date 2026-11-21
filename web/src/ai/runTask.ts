import { TASKS, assertRouteAllowed } from '@tiza/shared';
import type { Route, TaskDef, TaskIO, TaskId } from '@tiza/shared';
import type { ModelCall, ModelClient, ModelResponse } from './modelClient';

export type TaskFailure =
  | 'route_not_allowed'
  | 'missing_cloud_model'
  | 'route_violation'
  | 'bad_json'
  | 'model_error'
  | 'privacy_violation';

export type TaskResult<O> =
  | { ok: true; json: O; source: 'ON_DEVICE' | 'IN_CLOUD'; model: string; ms: number }
  | { ok: false; failure: TaskFailure; detail: string; ms: number };

/**
 * El par de nube del producto (spec §6.4, 20 nov; vistas intercambiadas el 21 nov): lectura A con la vista,
 * `gemini-3.1-flash-lite`; lectura B con la vista invertida, `gemini-3.5-flash-lite`.
 * El árbitro es un valor provisional del laboratorio: plan 2 fija el inicial del producto con Remote Config.
 */
export const CLOUD_MODELS = {
  readerA: 'gemini-3.1-flash-lite',
  readerB: 'gemini-3.5-flash-lite',
  arbiter: 'gemini-3.5-flash-lite',
} as const;

/** La ruta de una llamada. La de nube nombra su modelo: no hay modelo de nube por defecto. */
export type RouteOptions = { route: 'on_device' } | { route: 'cloud'; cloudModel: string };

const EXPECTED_SOURCE: Record<Route, ModelResponse['source']> = { on_device: 'ON_DEVICE', cloud: 'IN_CLOUD' };

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Un texto prohibido más corto que esto no se busca: casi cualquier texto lo contendría. */
const MIN_FORBIDDEN_CHARS = 3;

/** Para comparar sin distinguir mayúsculas, y con los acentos compuestos de una sola forma. */
function fold(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** La ruta del primer texto de `value` que cumple `hit`, en el orden del objeto, o null. */
function textField(value: unknown, path: string, hit: (text: string) => boolean): string | null {
  if (typeof value === 'string') return hit(value) ? path : null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const found = textField(value[i], `${path}[${i}]`, hit);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      const found = textField(item, `${path}.${key}`, hit);
      if (found) return found;
    }
  }
  return null;
}

/** El texto como literal de una expresión regular: un nombre puede traer `(`, `.` o `*`. */
function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

/**
 * El texto como palabra entera: sin una letra ni una cifra (de cualquier alfabeto) pegada antes o después. Así "Ana"
 * no coincide dentro de "banana" ni de "explanation", ni "Ava" dentro de "available".
 */
function wholeWord(needle: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`, 'u');
}

/**
 * La regla de `forbiddenTexts`: si un texto contiene alguno de los textos prohibidos de 3 o más caracteres como palabra
 * entera, sin distinguir mayúsculas (en NFC). runTask la aplica a cada texto de la entrada; quien arma una entrada la
 * usa para dejar afuera antes lo que runTask rechazaría.
 */
export function forbiddenMatcher(forbidden: readonly string[]): (text: string) => boolean {
  const patterns = forbidden
    .map((text) => fold(text.trim()))
    .filter((text) => Array.from(text).length >= MIN_FORBIDDEN_CHARS)
    .map(wholeWord);
  return (text) => {
    if (patterns.length === 0) return false;
    const folded = fold(text);
    return patterns.some((pattern) => pattern.test(folded));
  };
}

/**
 * La ruta del primer texto de la entrada (como `input.topic`) que cumple `forbiddenMatcher`, o null. Se miran solo los
 * textos de la entrada, que son lo que escribió el docente: nunca el texto fijo de las instrucciones, donde un nombre
 * corto aparece dentro de otras palabras. Nunca devuelve el texto que coincidió: puede ser el nombre de un alumno.
 */
function forbiddenField(input: unknown, forbidden: readonly string[]): string | null {
  return textField(input, 'input', forbiddenMatcher(forbidden));
}

const PRIVACY_DETAIL = 'texto prohibido en ';

/** El campo de la entrada que nombra el `detail` de una falla `privacy_violation` (como `input.topic`), o null. */
export function privacyViolationField(detail: string): string | null {
  return detail.startsWith(PRIVACY_DETAIL) ? detail.slice(PRIVACY_DETAIL.length) : null;
}

/**
 * Corre una tarea del registro por la ruta pedida. Nunca rechaza la promesa: toda falla vuelve como TaskResult.
 * Nunca acepta una respuesta que vino por otra ruta, ni una cuya forma no sea la del esquema de la tarea.
 * Una llamada de nube sin modelo (ausente o en blanco) es `missing_cloud_model` y no llega al cliente.
 *
 * `forbiddenTexts` (spec §8): en una ruta que no es `on_device`, si algún texto de la entrada contiene uno de esos
 * textos de 3 o más caracteres como palabra entera, sin distinguir mayúsculas (en NFC), la llamada no sale y vuelve
 * `privacy_violation`, con el campo de la entrada que coincidió en `detail` (`privacyViolationField` lo lee). Las
 * tareas de texto pasan los nombres completos de la lista abierta, tal como están guardados.
 */
export async function runTask<K extends TaskId>(
  client: ModelClient,
  taskId: K,
  input: TaskIO[K][0],
  opts: RouteOptions & { image?: Blob; forbiddenTexts?: readonly string[] },
): Promise<TaskResult<TaskIO[K][1]>> {
  const task: TaskDef<TaskIO[K][0], TaskIO[K][1]> = TASKS[taskId];
  try {
    assertRouteAllowed(task, opts.route);
  } catch (e) {
    return { ok: false, failure: 'route_not_allowed', detail: describe(e), ms: 0 };
  }
  if (opts.route === 'cloud' && !(typeof opts.cloudModel === 'string' && opts.cloudModel.trim() !== '')) {
    const given = opts.cloudModel === undefined ? 'ausente' : JSON.stringify(opts.cloudModel);
    return { ok: false, failure: 'missing_cloud_model', detail: `ruta cloud sin modelo (${given})`, ms: 0 };
  }

  let call: ModelCall;
  let leak: string | null = null;
  try {
    call = {
      route: opts.route,
      system: task.system,
      userText: task.userText(input),
      image: opts.image,
      schema: task.schema(input),
      inputLanguages: task.inputLanguages(input),
    };
    if (opts.route === 'cloud') call.cloudModel = opts.cloudModel;
    if (opts.route !== 'on_device') leak = forbiddenField(input, opts.forbiddenTexts ?? []);
  } catch (e) {
    return { ok: false, failure: 'model_error', detail: `no se pudo armar la llamada: ${describe(e)}`, ms: 0 };
  }
  if (leak !== null) return { ok: false, failure: 'privacy_violation', detail: `${PRIVACY_DETAIL}${leak}`, ms: 0 };

  const start = performance.now();
  let response: ModelResponse;
  try {
    response = await client.generate(call);
    if (typeof response !== 'object' || response === null) throw new Error('el cliente no devolvió una respuesta');
  } catch (e) {
    return { ok: false, failure: 'model_error', detail: describe(e), ms: performance.now() - start };
  }
  const ms = performance.now() - start;

  const expected = EXPECTED_SOURCE[opts.route];
  if (response.source !== expected) {
    return {
      ok: false,
      failure: 'route_violation',
      detail: `ruta ${opts.route}: se esperaba la fuente ${expected} y llegó ${String(response.source)}`,
      ms,
    };
  }

  const raw = JSON.stringify(String(response.text).slice(0, 200));
  let json: unknown;
  try {
    json = JSON.parse(response.text);
  } catch (e) {
    return { ok: false, failure: 'bad_json', detail: `${describe(e)}: ${raw}`, ms };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, failure: 'bad_json', detail: `no es un objeto JSON: ${raw}`, ms };
  }
  const output = task.parseOutput(json);
  if (output === null) {
    return { ok: false, failure: 'bad_json', detail: `la forma no es la del esquema de ${taskId}: ${raw}`, ms };
  }

  // La fuente ya coincide con la ruta: en la nube, `model` es el modelo pedido.
  return { ok: true, json: output, source: response.source, model: opts.route === 'cloud' ? opts.cloudModel : 'gemini-nano', ms };
}
