import { TASKS, assertRouteAllowed } from '@tiza/shared';
import type { Route, TaskDef, TaskId } from '@tiza/shared';
import type { ModelCall, ModelClient, ModelResponse } from './modelClient';

export type TaskFailure = 'route_not_allowed' | 'missing_cloud_model' | 'route_violation' | 'bad_json' | 'model_error';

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

/**
 * Corre una tarea del registro por la ruta pedida. Nunca rechaza la promesa: toda falla vuelve como TaskResult.
 * Nunca acepta una respuesta que vino por otra ruta, ni una cuya forma no sea la del esquema de la tarea.
 * Una llamada de nube sin modelo (ausente o en blanco) es `missing_cloud_model` y no llega al cliente.
 */
export async function runTask<I, O>(
  client: ModelClient,
  taskId: TaskId,
  input: I,
  opts: RouteOptions & { image?: Blob },
): Promise<TaskResult<O>> {
  const task = TASKS[taskId] as unknown as TaskDef<I, O>;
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
  } catch (e) {
    return { ok: false, failure: 'model_error', detail: `no se pudo armar la llamada: ${describe(e)}`, ms: 0 };
  }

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
