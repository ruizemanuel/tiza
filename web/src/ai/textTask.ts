import { RETRYABLE_FAILURES } from '@tiza/shared';
import type { TaskIO, TaskId } from '@tiza/shared';
import type { ModelClient } from './modelClient';
import { runTask } from './runTask';
import type { TaskResult } from './runTask';

/**
 * Una tarea de texto por la nube, con la lista ordenada de modelos de Remote Config (`text_models`). Prueba los modelos
 * en orden, una vez cada uno (un modelo repetido en la lista no se vuelve a probar), y se detiene en el primer éxito o
 * en una falla que no está en RETRYABLE_FAILURES: un `route_violation` o un `privacy_violation` no se arreglan con
 * otro modelo. Si todos fallan, devuelve la última falla. `tried` lista los modelos probados, en orden. Sin modelos,
 * `missing_cloud_model` sin llamar al cliente.
 *
 * `forbiddenTexts` va a cada llamada de runTask: toda tarea de texto de la app pasa los nombres completos de la lista
 * abierta del curso, tal como están guardados.
 */
export async function runTextTask<K extends TaskId>(
  client: ModelClient,
  taskId: K,
  input: TaskIO[K][0],
  models: readonly string[],
  forbiddenTexts: readonly string[],
): Promise<TaskResult<TaskIO[K][1]> & { tried: string[] }> {
  const tried: string[] = [];
  let last: TaskResult<TaskIO[K][1]> = { ok: false, failure: 'missing_cloud_model', detail: 'no hay modelos de texto', ms: 0 };
  for (const model of models) {
    if (tried.includes(model)) continue;
    tried.push(model);
    last = await runTask(client, taskId, input, { route: 'cloud', cloudModel: model, forbiddenTexts });
    if (last.ok || !RETRYABLE_FAILURES.includes(last.failure)) break;
  }
  return { ...last, tried };
}
