import { TASKS, assertRouteAllowed } from '@tiza/shared';
import type { Route, TaskDef, TaskIO, TaskId, TaskRoutes } from '@tiza/shared';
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
 * The product's cloud pair (spec §6.4, 20 Nov; views swapped on 21 Nov): reading A with the view,
 * `gemini-3.1-flash-lite`; reading B with the reversed view, `gemini-3.5-flash-lite`.
 * The arbiter is a provisional lab value: plan 2 sets the product's initial one with Remote Config.
 */
export const CLOUD_MODELS = {
  readerA: 'gemini-3.1-flash-lite',
  readerB: 'gemini-3.5-flash-lite',
  arbiter: 'gemini-3.5-flash-lite',
} as const;

/**
 * The route of a call, among the routes R. The cloud one and the prefer-the-device one name their cloud model: there
 * is no default cloud model.
 */
export type RouteOptions<R extends Route = Route> = R extends 'on_device' ? { route: R } : { route: R; cloudModel: string };

/** The sources each route accepts. `prefer_on_device` accepts both and returns the one that answered. */
const ACCEPTED_SOURCES: Record<Route, readonly ModelResponse['source'][]> = {
  on_device: ['ON_DEVICE'],
  cloud: ['IN_CLOUD'],
  prefer_on_device: ['ON_DEVICE', 'IN_CLOUD'],
};

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A forbidden text shorter than this is not searched for: almost any text would contain it. */
const MIN_FORBIDDEN_CHARS = 3;

/** To compare ignoring case, and with composed accents in a single form. */
function fold(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** The path of the first text of `value` that satisfies `hit`, in the object's order, or null. */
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

/** The text as a regular expression literal: a name may contain `(`, `.` or `*`. */
function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

/**
 * The text as a whole word: with no letter or digit (of any alphabet) attached before or after. That way "Ana"
 * does not match inside "banana" or "explanation", nor "Ava" inside "available".
 */
function wholeWord(needle: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`, 'u');
}

/**
 * The `forbiddenTexts` rule: whether a text contains any of the forbidden texts of 3 or more characters as a whole
 * word, ignoring case (in NFC). runTask applies it to each text of the input; whoever builds an input uses it to
 * leave out beforehand what runTask would reject.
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
 * The path of the first text of the input (like `input.topic`) that satisfies `forbiddenMatcher`, or null. Only the
 * input's texts are looked at, which are what the teacher wrote: never the fixed text of the instructions, where a
 * short name appears inside other words. It never returns the text that matched: it may be a student's name.
 */
function forbiddenField(input: unknown, forbidden: readonly string[]): string | null {
  return textField(input, 'input', forbiddenMatcher(forbidden));
}

const PRIVACY_DETAIL = 'texto prohibido en ';

/** The input field named by the `detail` of a `privacy_violation` failure (like `input.topic`), or null. */
export function privacyViolationField(detail: string): string | null {
  return detail.startsWith(PRIVACY_DETAIL) ? detail.slice(PRIVACY_DETAIL.length) : null;
}

/**
 * Runs a registry task through the requested route. It never rejects the promise: every failure comes back as a
 * TaskResult. It never accepts a response that came through another route, nor one whose shape is not the task's
 * schema. A cloud or prefer-the-device call without a model (missing or blank) is `missing_cloud_model` and does not
 * reach the client.
 *
 * `opts.route` admits, by type, only the task's routes (`TaskRoutes`): an `individual` task cannot be requested
 * through the cloud. It is still checked when running (`assertRouteAllowed`), for whoever arrives with a forced type.
 *
 * `prefer_on_device` (spec §6.7): the SDK uses the local model if it is available in this browser and, if not, the
 * requested cloud model; both sources are accepted and the result carries the one that answered (`model`: the cloud
 * one or `gemini-nano`). Since the call may reach the cloud, `forbiddenTexts` applies just as in the cloud.
 *
 * `forbiddenTexts` (spec §8): on a route that is not `on_device`, if any text of the input contains one of those
 * texts of 3 or more characters as a whole word, ignoring case (in NFC), the call does not go out and comes back as
 * `privacy_violation`, with the input field that matched in `detail` (`privacyViolationField` reads it). The text
 * tasks pass the full names of the class's open roster, as they are stored.
 */
export async function runTask<K extends TaskId>(
  client: ModelClient,
  taskId: K,
  input: TaskIO[K][0],
  opts: RouteOptions<TaskRoutes[K]> & { image?: Blob; forbiddenTexts?: readonly string[] },
): Promise<TaskResult<TaskIO[K][1]>> {
  const task: TaskDef<TaskIO[K][0], TaskIO[K][1]> = TASKS[taskId];
  // The type of `opts` already depends on the task; inside, it is seen as any route, and checked.
  const via = opts as RouteOptions & { image?: Blob; forbiddenTexts?: readonly string[] };
  try {
    assertRouteAllowed(task, via.route);
  } catch (e) {
    return { ok: false, failure: 'route_not_allowed', detail: describe(e), ms: 0 };
  }
  if (via.route !== 'on_device' && !(typeof via.cloudModel === 'string' && via.cloudModel.trim() !== '')) {
    const given = via.cloudModel === undefined ? 'missing' : JSON.stringify(via.cloudModel);
    return { ok: false, failure: 'missing_cloud_model', detail: `route ${via.route} without a model (${given})`, ms: 0 };
  }

  let call: ModelCall;
  let leak: string | null = null;
  try {
    call = {
      route: via.route,
      system: task.system,
      userText: task.userText(input),
      image: via.image,
      schema: task.schema(input),
      inputLanguages: task.inputLanguages(input),
    };
    if (via.route !== 'on_device') {
      call.cloudModel = via.cloudModel;
      leak = forbiddenField(input, via.forbiddenTexts ?? []);
    }
  } catch (e) {
    return { ok: false, failure: 'model_error', detail: `could not build the call: ${describe(e)}`, ms: 0 };
  }
  if (leak !== null) return { ok: false, failure: 'privacy_violation', detail: `${PRIVACY_DETAIL}${leak}`, ms: 0 };

  const start = performance.now();
  let response: ModelResponse;
  try {
    response = await client.generate(call);
    if (typeof response !== 'object' || response === null) throw new Error('the client did not return a response');
  } catch (e) {
    return { ok: false, failure: 'model_error', detail: describe(e), ms: performance.now() - start };
  }
  const ms = performance.now() - start;

  const accepted = ACCEPTED_SOURCES[via.route];
  if (!accepted.includes(response.source)) {
    return {
      ok: false,
      failure: 'route_violation',
      detail: `route ${via.route}: expected source ${accepted.join(' or ')} and got ${String(response.source)}`,
      ms,
    };
  }

  // The response of an individual task carries the student's name: the detail, which is logged, does not quote it. Nor
  // does it quote the JSON.parse error, which quotes the text.
  const individual = task.privacy === 'individual';
  const raw = individual ? '(response omitted: individual task)' : JSON.stringify(String(response.text).slice(0, 200));
  let json: unknown;
  try {
    json = JSON.parse(response.text);
  } catch (e) {
    return { ok: false, failure: 'bad_json', detail: `${individual ? 'not JSON' : describe(e)}: ${raw}`, ms };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, failure: 'bad_json', detail: `not a JSON object: ${raw}`, ms };
  }
  const output = task.parseOutput(json);
  if (output === null) {
    return { ok: false, failure: 'bad_json', detail: `the shape does not match the schema of ${taskId}: ${raw}`, ms };
  }

  // The source is one of the route's: if the cloud answered, `model` is the requested cloud model.
  const model = response.source === 'IN_CLOUD' && via.route !== 'on_device' ? via.cloudModel : 'gemini-nano';
  return { ok: true, json: output, source: response.source, model, ms };
}
