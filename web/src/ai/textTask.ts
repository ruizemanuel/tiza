import { RETRYABLE_FAILURES } from '@tiza/shared';
import type { TaskIO, TaskRoutes, TasksWithRoute } from '@tiza/shared';
import { isDeviceTimeout } from './modelClient';
import type { ModelClient } from './modelClient';
import { runTask } from './runTask';
import type { RouteOptions, TaskResult } from './runTask';

/** Lo que devuelve runTextTask: lo de runTask, más los modelos probados en orden. */
export type TextTaskResult<O> = TaskResult<O> & { tried: string[] };

type CloudTask = TasksWithRoute<'cloud'>;
type PreferTask = TasksWithRoute<'prefer_on_device'>;

/**
 * Una tarea de texto con la lista ordenada de modelos de Remote Config (`text_models`), por la nube o, con
 * `'prefer_on_device'` (solo el mensaje del curso), por el modelo local si está disponible y si no por la nube. Prueba
 * los modelos en orden, una vez cada uno (un modelo repetido en la lista no se vuelve a probar), y se detiene en el
 * primer éxito o en una falla que no está en RETRYABLE_FAILURES: un `route_violation` o un `privacy_violation` no se
 * arreglan con otro modelo. Tampoco un plazo vencido de Gemini Nano (`prefer_on_device`): el modelo siguiente iría al
 * mismo dispositivo colgado y esperaría otro plazo entero. Si todos fallan, devuelve la última falla. `tried` lista los modelos probados, en orden.
 * Sin modelos, `missing_cloud_model` sin llamar al cliente.
 *
 * Por tipo, la ruta es la de la tarea: la nube solo para las tareas que la admiten (nunca una individual), y
 * `'prefer_on_device'` solo para las que la admiten.
 *
 * `forbiddenTexts` va a cada llamada de runTask: toda tarea de texto de la app pasa los nombres completos de la lista
 * abierta del curso, tal como están guardados.
 */
export function runTextTask<K extends CloudTask>(
  client: ModelClient,
  taskId: K,
  input: TaskIO[K][0],
  models: readonly string[],
  forbiddenTexts: readonly string[],
): Promise<TextTaskResult<TaskIO[K][1]>>;
export function runTextTask<K extends PreferTask>(
  client: ModelClient,
  taskId: K,
  input: TaskIO[K][0],
  models: readonly string[],
  forbiddenTexts: readonly string[],
  route: 'prefer_on_device',
): Promise<TextTaskResult<TaskIO[K][1]>>;
export async function runTextTask(
  client: ModelClient,
  taskId: CloudTask | PreferTask,
  input: TaskIO[CloudTask | PreferTask][0],
  models: readonly string[],
  forbiddenTexts: readonly string[],
  route: 'cloud' | 'prefer_on_device' = 'cloud',
): Promise<TextTaskResult<TaskIO[CloudTask | PreferTask][1]>> {
  const tried: string[] = [];
  let last: TaskResult<TaskIO[CloudTask | PreferTask][1]> = { ok: false, failure: 'missing_cloud_model', detail: 'no hay modelos de texto', ms: 0 };
  for (const model of models) {
    if (tried.includes(model)) continue;
    tried.push(model);
    // Las firmas de arriba ya atan la ruta a la tarea; runTask la vuelve a comprobar al correr.
    const via = { route, cloudModel: model, forbiddenTexts } as RouteOptions<TaskRoutes[CloudTask | PreferTask]>;
    last = await runTask(client, taskId, input, via);
    // Un plazo vencido de Gemini Nano tampoco se arregla con otro modelo: la llamada siguiente iría al mismo dispositivo.
    if (last.ok || !RETRYABLE_FAILURES.includes(last.failure) || isDeviceTimeout(last.detail)) break;
  }
  return { ...last, tried };
}
