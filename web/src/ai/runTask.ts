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
 * El par de nube del producto (spec §6.4, 20 nov): lectura A con la vista, lectura B con la vista invertida.
 * El árbitro es un valor provisional del laboratorio: plan 2 fija el inicial del producto con Remote Config.
 */
export const CLOUD_MODELS = {
  readerA: 'gemini-3.5-flash-lite',
  readerB: 'gemini-3.1-flash-lite',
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

/**
 * El campo de la llamada que contiene alguno de los textos prohibidos, o null: primero un texto de la entrada (con su
 * ruta, como `input.topic`), después el JSON de la entrada entero (`input`) y al final el texto del usuario
 * (`userText`). Nunca devuelve el texto que coincidió: puede ser el nombre de un alumno.
 */
function forbiddenField(input: unknown, userText: string, forbidden: readonly string[]): string | null {
  const needles = forbidden.map((text) => fold(text.trim())).filter((text) => Array.from(text).length >= MIN_FORBIDDEN_CHARS);
  if (needles.length === 0) return null;
  const hit = (text: string) => {
    const folded = fold(text);
    return needles.some((needle) => folded.includes(needle));
  };
  return textField(input, 'input', hit) ?? (hit(JSON.stringify(input) ?? '') ? 'input' : null) ?? (hit(userText) ? 'userText' : null);
}

/**
 * Corre una tarea del registro por la ruta pedida. Nunca rechaza la promesa: toda falla vuelve como TaskResult.
 * Nunca acepta una respuesta que vino por otra ruta, ni una cuya forma no sea la del esquema de la tarea.
 * Una llamada de nube sin modelo (ausente o en blanco) es `missing_cloud_model` y no llega al cliente.
 *
 * `forbiddenTexts` (spec §8): en una ruta que no es `on_device`, si el texto del usuario o el JSON de la entrada
 * contienen alguno de esos textos de 3 o más caracteres, sin distinguir mayúsculas, la llamada no sale y vuelve
 * `privacy_violation`, con el campo que coincidió en `detail`. Las tareas de texto pasan los nombres completos de la
 * lista abierta, tal como están guardados: nunca palabras sueltas, que aparecen dentro de otras.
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
    if (opts.route !== 'on_device') leak = forbiddenField(input, call.userText, opts.forbiddenTexts ?? []);
  } catch (e) {
    return { ok: false, failure: 'model_error', detail: `no se pudo armar la llamada: ${describe(e)}`, ms: 0 };
  }
  if (leak !== null) return { ok: false, failure: 'privacy_violation', detail: `texto prohibido en ${leak}`, ms: 0 };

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
