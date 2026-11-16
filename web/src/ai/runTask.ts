import { TASKS, assertRouteAllowed } from '@tiza/shared';
import type { Route, TaskDef, TaskId } from '@tiza/shared';
import type { ModelCall, ModelClient, ModelResponse } from './modelClient';

export type TaskFailure = 'route_not_allowed' | 'route_violation' | 'bad_json' | 'model_error';

export type TaskResult<O> =
  | { ok: true; json: O; source: 'ON_DEVICE' | 'IN_CLOUD'; model: string; ms: number }
  | { ok: false; failure: TaskFailure; detail: string; ms: number };

export const CLOUD_MODELS = {
  readerA: 'gemini-3.8-flash',
  readerB: 'gemini-3.5-flash-lite',
  arbiter: 'gemini-3.8-flash',
} as const;

const EXPECTED_SOURCE: Record<Route, ModelResponse['source']> = { on_device: 'ON_DEVICE', cloud: 'IN_CLOUD' };

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Corre una tarea del registro por la ruta pedida.
 * Nunca acepta una respuesta que vino por otra ruta, ni una que no sea un objeto JSON.
 */
export async function runTask<I, O>(
  client: ModelClient,
  taskId: TaskId,
  input: I,
  opts: { route: Route; cloudModel?: string; image?: Blob },
): Promise<TaskResult<O>> {
  const task = TASKS[taskId] as unknown as TaskDef<I>;
  try {
    assertRouteAllowed(task, opts.route);
  } catch (e) {
    return { ok: false, failure: 'route_not_allowed', detail: describe(e), ms: 0 };
  }

  const cloudModel = opts.cloudModel ?? (taskId === 'arbitrate_box' ? CLOUD_MODELS.arbiter : CLOUD_MODELS.readerA);
  const call: ModelCall = {
    route: opts.route,
    cloudModel,
    system: task.system,
    userText: task.userText(input),
    image: opts.image,
    schema: task.schema(input),
    inputLanguages: task.inputLanguages(input),
  };

  const start = performance.now();
  let response: ModelResponse;
  try {
    response = await client.generate(call);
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

  let json: unknown;
  try {
    json = JSON.parse(response.text);
  } catch (e) {
    return { ok: false, failure: 'bad_json', detail: `${describe(e)}: ${JSON.stringify(response.text.slice(0, 200))}`, ms };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, failure: 'bad_json', detail: `no es un objeto JSON: ${JSON.stringify(response.text.slice(0, 200))}`, ms };
  }

  return { ok: true, json: json as O, source: response.source, model: response.source === 'ON_DEVICE' ? 'gemini-nano' : cloudModel, ms };
}
