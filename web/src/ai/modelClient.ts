import type { JsonSchema, Route } from '@tiza/shared';

/** A single-turn call to a model, already assembled by runTask. */
export interface ModelCall {
  route: Route;
  /** Cloud model: only on the 'cloud' and 'prefer_on_device' routes, where runTask always sets it. */
  cloudModel?: string;
  system: string;
  userText: string;
  image?: Blob;
  schema: JsonSchema;
  inputLanguages: string[];
}

export interface ModelResponse {
  text: string;
  source: 'ON_DEVICE' | 'IN_CLOUD';
}

export interface ModelClient {
  initDeviceModel(onProgress?: (fraction: number) => void): Promise<void>;
  generate(call: ModelCall): Promise<ModelResponse>;
}

/**
 * The `detail` of a call that did not go out because the demo reached its daily cap: the failure is `model_error`. The
 * reading engine (its store counts the readings) and runWithAppClient (the other tasks) use it. `isDailyQuotaError`
 * recognises it as an exhausted daily quota.
 */
export const DEMO_LIMIT_DETAIL = 'tiza demo daily limit (429 PerDay)';

/** The start of the error of a local call that missed its deadline (firebaseModelClient, ON_DEVICE_TIMEOUT_MS). */
export const DEVICE_TIMEOUT_DETAIL = 'on-device call timed out';

/** Whether a failure is an expired Gemini Nano deadline: the `detail` starts with DEVICE_TIMEOUT_DETAIL. */
export function isDeviceTimeout(detail: string): boolean {
  return detail.startsWith(DEVICE_TIMEOUT_DETAIL);
}

/** Whether a failure is the daily quota: the cloud error (or DEMO_LIMIT_DETAIL) contains "429" and "PerDay". */
export function isDailyQuotaError(detail: string): boolean {
  return detail.includes('429') && detail.includes('PerDay');
}
