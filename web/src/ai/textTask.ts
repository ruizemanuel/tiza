import { RETRYABLE_FAILURES } from '@tiza/shared';
import type { TaskIO, TaskRoutes, TasksWithRoute } from '@tiza/shared';
import { isDeviceTimeout } from './modelClient';
import type { ModelClient } from './modelClient';
import { runTask } from './runTask';
import type { RouteOptions, TaskResult } from './runTask';

/** What runTextTask returns: what runTask returns, plus the models tried in order. */
export type TextTaskResult<O> = TaskResult<O> & { tried: string[] };

type CloudTask = TasksWithRoute<'cloud'>;
type PreferTask = TasksWithRoute<'prefer_on_device'>;

/**
 * A text task with the ordered list of Remote Config models (`text_models`), through the cloud or, with
 * `'prefer_on_device'` (only the class message), through the local model if it is available and otherwise through the
 * cloud. It tries the models in order, once each (a model repeated in the list is not tried again), and stops at the
 * first success or at a failure that is not in RETRYABLE_FAILURES: a `route_violation` or a `privacy_violation` is not
 * fixed by another model. Nor is an expired Gemini Nano deadline (`prefer_on_device`): the next model would go to the
 * same hung device and wait a whole other deadline. If all fail, it returns the last failure. `tried` lists the
 * models tried, in order. Without models, `missing_cloud_model` without calling the client.
 *
 * By type, the route is the task's: the cloud only for the tasks that admit it (never an individual one), and
 * `'prefer_on_device'` only for the ones that admit it.
 *
 * `forbiddenTexts` goes to each runTask call: every text task of the app passes the full names of the class's open
 * roster, as they are stored.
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
  let last: TaskResult<TaskIO[CloudTask | PreferTask][1]> = { ok: false, failure: 'missing_cloud_model', detail: 'there are no text models', ms: 0 };
  for (const model of models) {
    if (tried.includes(model)) continue;
    tried.push(model);
    // The signatures above already tie the route to the task; runTask checks it again when running.
    const via = { route, cloudModel: model, forbiddenTexts } as RouteOptions<TaskRoutes[CloudTask | PreferTask]>;
    last = await runTask(client, taskId, input, via);
    // An expired Gemini Nano deadline is not fixed by another model either: the next call would go to the same device.
    if (last.ok || !RETRYABLE_FAILURES.includes(last.failure) || isDeviceTimeout(last.detail)) break;
  }
  return { ...last, tried };
}
