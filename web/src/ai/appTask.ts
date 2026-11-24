import type { TizaUser } from '../data/auth';
import { incrementUsage, localDay } from '../data/repo';
import type { TizaConfig } from '../data/remoteConfig';
import { confirmUnreachable, isNetworkError, isNetworkFailure, markReachable } from '../data/connectivity';
import { isOffline } from '../data/writes';
import { appModelClient } from './appClient';
import { DEMO_LIMIT_DETAIL } from './modelClient';
import type { ModelCall, ModelClient } from './modelClient';
import type { TaskResult } from './runTask';

/** A TaskResult failure. */
export type TaskFailed = Extract<TaskResult<never>, { ok: false }>;

/**
 * The daily cap on cloud calls for a demo visitor: `count` counts one more call and returns the day's total. Past
 * `limit`, the call does not go out. `deviceReady`: this device's local model is ready (the `ready` capability of
 * reading), so a `prefer_on_device` call is answered by the device and is not counted.
 */
export interface DemoBudget {
  limit: number;
  count(): Promise<number>;
  deviceReady?: boolean;
}

/**
 * The session's cap: only the demo's anonymous account has one, with `demoDailyCallLimit` from Remote Config, and each
 * call is counted in the local day's `meta/usage` with incrementUsage. With Google, or without a user, null.
 */
export function demoBudget(user: TizaUser | null | undefined, config: Pick<TizaConfig, 'demoDailyCallLimit'>, deviceReady = false): DemoBudget | null {
  if (!user?.isAnonymous) return null;
  const { uid } = user;
  return { limit: config.demoDailyCallLimit, count: () => incrementUsage(uid, localDay(Date.now())), deviceReady };
}

/** The start of the `detail` of a call that did not go out because it could not be counted (needs a connection). */
const UNCOUNTED_DETAIL = 'tiza demo: no se pudo contar la llamada';

/** Why the demo did not let a call go out: it passed its daily cap, or it could not be counted. */
export type DemoFailure = 'demo_limit' | 'demo_offline';

/** The demo failure of a task, or null if the task failed for another reason. */
export function demoFailure(r: TaskFailed): DemoFailure | null {
  if (r.failure !== 'model_error') return null;
  if (r.detail === DEMO_LIMIT_DETAIL) return 'demo_limit';
  return r.detail.startsWith(UNCOUNTED_DETAIL) ? 'demo_offline' : null;
}

export function isDemoFailure(failure: string): failure is DemoFailure {
  return failure === 'demo_limit' || failure === 'demo_offline';
}

/**
 * The client, counting each call that may reach the cloud before it is made. Counting needs the server.
 * - `cloud` is always counted. Without a connection it cannot be counted: it fails at once, as "a connection is
 *   needed".
 * - `prefer_on_device` with the local model ready on this device (`budget.deviceReady`) goes out uncounted, like
 *   `on_device`: a visitor at the cap still writes the message with Gemini Nano (task 18, F7). If availability
 *   changes between the capability the page saw and the call, the call fails: it does not reach the cloud uncounted
 *   (D6).
 * - `prefer_on_device` without the local model ready, with a connection, is counted, even though the device may
 *   answer afterwards: which one answers is only known later, and counting it anyway is the prudent choice. Without a
 *   connection it goes out uncounted, also like `on_device`: no call reaches the cloud uncounted, not even if the
 *   connection comes back midway (if the device cannot, the call fails).
 * A call that does not go out throws, and runTask returns it as `model_error` with that message in `detail`. Past the
 * cap, or if it could not be counted, the rest of the task does not go to the cloud either and does not count again.
 */
function countedClient(client: ModelClient, budget: DemoBudget): ModelClient {
  let blocked: string | null = null;
  return {
    initDeviceModel: (onProgress) => client.initDeviceModel(onProgress),
    async generate(call: ModelCall) {
      if (call.route === 'on_device') return client.generate(call);
      if (call.route === 'prefer_on_device' && (budget.deviceReady === true || isOffline())) return client.generate({ ...call, route: 'on_device' });
      if (blocked !== null) throw new Error(blocked);
      let calls: number;
      try {
        if (isOffline()) throw new Error('no connection');
        calls = await budget.count();
      } catch (error) {
        // Firestore `unavailable`: if the probe does not reach the origin either, the session is left offline.
        if (isNetworkError(error)) await confirmUnreachable();
        blocked = `${UNCOUNTED_DETAIL}: ${error instanceof Error ? error.message : String(error)}`;
        throw new Error(blocked);
      }
      if (calls > budget.limit) {
        blocked = DEMO_LIMIT_DETAIL;
        throw new Error(blocked);
      }
      return client.generate(call);
    },
  };
}

/**
 * How a page calls a model task: with the app's only client (`appModelClient`). If the client could not be loaded, it
 * returns `model_error` without calling anything. With `budget` (the demo: `demoBudget`), each call that may reach the
 * cloud is counted before it goes out, and past the cap it does not go out (`demoFailure` recognises it). The reading
 * engine does not go through here: it counts its readings with its store. A failure is logged with console.warn under
 * `what`, with its `detail` and, if there are any, the models tried; the detail never carries a name (in
 * `privacy_violation` it is only the field, and runTask does not quote the response of an individual task). Which
 * text to show for each failure is up to the page. A network failure that the probe confirms leaves the session
 * offline (connectivity.ts), and a response from the cloud turns it back on.
 */
export async function runWithAppClient<R extends TaskResult<unknown>>(
  what: string,
  budget: DemoBudget | null,
  run: (client: ModelClient) => Promise<R>,
): Promise<R | TaskFailed> {
  let client: ModelClient;
  try {
    client = await appModelClient();
  } catch (error) {
    console.error('Could not load the AI Logic client', error);
    return { ok: false, failure: 'model_error', detail: 'could not load the AI Logic client', ms: 0 };
  }
  const r = await run(budget ? countedClient(client, budget) : client);
  if (!r.ok) console.warn(what, { failure: r.failure, detail: r.detail, ...('tried' in r ? { tried: r.tried } : {}) });
  // The session's connection: a failure that looks like a network one turns it off if the probe does not reach the
  // origin either; a response from the cloud turns it on.
  if (!r.ok && isNetworkFailure(r.detail)) await confirmUnreachable();
  if (r.ok && r.source === 'IN_CLOUD') markReachable();
  return r;
}
