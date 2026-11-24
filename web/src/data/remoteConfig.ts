import { activate, ensureInitialized, fetchAndActivate, getAll, onConfigUpdate } from 'firebase/remote-config';
import { ON_DEVICE_MODEL, TEACHER_MODEL } from '@tiza/shared';
import type { ModelLists } from '@tiza/shared';
import { getTizaRemoteConfig } from '../firebase';

/** The project-wide switches and values (spec §9). The Remote Config keys, in `parseConfig`. */
export interface TizaConfig {
  cloudImagesEnabled: boolean; // cloud_images_enabled: off, everyone as "Only my devices"
  arbiterAutoAccept: boolean; // arbiter_auto_accept: the automatic tie-break
  localReading2: 'nano' | 'cloud'; // local_reading2_source: where reading 2 of the local recipe comes from
  models: ModelLists; // cloud_reader1_models, cloud_reader2_models, arbiter_models
  textModels: string[]; // text_models: generate tickets, classify, plan
  retentionDays: number; // retention_days: from 1 to 90
  demoDailyCallLimit: number; // demo_daily_call_limit: from 0 to 1000 calls per day and demo user
}

export const CONFIG_DEFAULTS: TizaConfig = {
  cloudImagesEnabled: true,
  arbiterAutoAccept: false,
  localReading2: 'nano',
  models: {
    reader1: ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'],
    reader2: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    arbiter: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  },
  textModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  retentionDays: 7,
  demoDailyCallLimit: 80,
};

/** How often the configuration can be downloaded again in production. In development, always. */
const FETCH_INTERVAL_MS = 60 * 60 * 1000;

type Parsed<T> = { value: T } | { problem: string };

function parseBoolean(raw: string): Parsed<boolean> {
  if (raw === 'true') return { value: true };
  if (raw === 'false') return { value: false };
  return { problem: 'must be true or false' };
}

function parseLocalReading2(raw: string): Parsed<'nano' | 'cloud'> {
  return raw === 'nano' || raw === 'cloud' ? { value: raw } : { problem: 'must be nano or cloud' };
}

function integerBetween(min: number, max: number): (raw: string) => Parsed<number> {
  return (raw) => {
    const value = /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
    return value >= min && value <= max ? { value } : { problem: `must be an integer from ${min} to ${max}` };
  };
}

/** The same criterion as `parseReading` for a cloud reading's model: otherwise its readings would be discarded. */
const CLOUD_MODEL_ID = /^[a-z0-9][a-z0-9._-]*$/;

function isCloudModelId(id: string): boolean {
  return CLOUD_MODEL_ID.test(id) && id !== ON_DEVICE_MODEL && id !== TEACHER_MODEL;
}

/** A JSON array of model ids: they are trimmed and duplicates removed; empty is not valid. */
function parseModelList(raw: string): Parsed<string[]> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { problem: 'not JSON' };
  }
  if (!Array.isArray(json)) return { problem: 'must be a JSON array of strings' };
  const list: string[] = [];
  for (const item of json) {
    if (typeof item !== 'string') return { problem: 'must be a JSON array of strings' };
    const id = item.trim();
    if (id === '') return { problem: 'has an empty string' };
    if (!isCloudModelId(id)) return { problem: `"${id}" is not a cloud model id` };
    if (!list.includes(id)) list.push(id);
  }
  return list.length > 0 ? { value: list } : { problem: 'the list is empty' };
}

/**
 * The configuration from the Remote Config values, as text. Each key is handled separately: missing, it takes its
 * default value; malformed, too, and it adds `key: reason` to `problems`. The lists returned are copies: modifying
 * them does not touch `CONFIG_DEFAULTS`.
 */
export function parseConfig(values: Record<string, string | undefined>): { config: TizaConfig; problems: string[] } {
  const problems: string[] = [];
  function read<T>(key: string, parse: (raw: string) => Parsed<T>, fallback: T): T {
    const raw = values[key];
    if (raw === undefined) return fallback;
    const parsed = parse(raw);
    if ('value' in parsed) return parsed.value;
    problems.push(`${key}: ${parsed.problem}`);
    return fallback;
  }
  const d = CONFIG_DEFAULTS;
  const config: TizaConfig = {
    cloudImagesEnabled: read('cloud_images_enabled', parseBoolean, d.cloudImagesEnabled),
    arbiterAutoAccept: read('arbiter_auto_accept', parseBoolean, d.arbiterAutoAccept),
    localReading2: read('local_reading2_source', parseLocalReading2, d.localReading2),
    models: {
      reader1: read('cloud_reader1_models', parseModelList, [...d.models.reader1]),
      reader2: read('cloud_reader2_models', parseModelList, [...d.models.reader2]),
      arbiter: read('arbiter_models', parseModelList, [...d.models.arbiter]),
    },
    textModels: read('text_models', parseModelList, [...d.textModels]),
    retentionDays: read('retention_days', integerBetween(1, 90), d.retentionDays),
    demoDailyCallLimit: read('demo_daily_call_limit', integerBetween(0, 1000), d.demoDailyCallLimit),
  };
  return { config, problems };
}

/** The inverse of `parseConfig`: the values as text, with the lists in compact JSON. */
export function configValues(config: TizaConfig): Record<string, string> {
  return {
    cloud_images_enabled: String(config.cloudImagesEnabled),
    arbiter_auto_accept: String(config.arbiterAutoAccept),
    local_reading2_source: config.localReading2,
    cloud_reader1_models: JSON.stringify(config.models.reader1),
    cloud_reader2_models: JSON.stringify(config.models.reader2),
    arbiter_models: JSON.stringify(config.models.arbiter),
    text_models: JSON.stringify(config.textModels),
    retention_days: String(config.retentionDays),
    demo_daily_call_limit: String(config.demoDailyCallLimit),
  };
}

/**
 * Reports the current configuration and each change. It sets the default values and the download interval (1 h in
 * production, 0 in development). It reports first the last activated values (or the defaults), then those that
 * `fetchAndActivate` activates if it brought something new, and then each real-time update, which activates before
 * reporting. If the download fails, the last activated ones stay. The `parseConfig` problems go to the console.
 * Returns the function to cancel.
 */
export function subscribeConfig(cb: (c: TizaConfig) => void): () => void {
  const remoteConfig = getTizaRemoteConfig();
  remoteConfig.defaultConfig = configValues(CONFIG_DEFAULTS);
  remoteConfig.settings.minimumFetchIntervalMillis = import.meta.env.DEV ? 0 : FETCH_INTERVAL_MS;

  let active = true;
  const emit = () => {
    if (!active) return;
    const values = Object.fromEntries(Object.entries(getAll(remoteConfig)).map(([key, value]) => [key, value.asString()]));
    const { config, problems } = parseConfig(values);
    for (const problem of problems) console.warn(`Remote Config: ${problem}; the default value applies`);
    cb(config);
  };

  void (async () => {
    try {
      await ensureInitialized(remoteConfig);
    } catch (error) {
      console.warn('Remote Config: could not load the last activated values', error);
    }
    emit();
    try {
      if (await fetchAndActivate(remoteConfig)) emit();
    } catch (error) {
      console.warn('Remote Config: the download failed; the last activated values or the defaults stay', error);
    }
  })();

  const stopUpdates = onConfigUpdate(remoteConfig, {
    next: () => {
      activate(remoteConfig).then(emit, (error: unknown) => console.warn('Remote Config: could not activate the update', error));
    },
    error: (error) => console.warn('Remote Config: the real-time listener failed', error),
    complete: () => {},
  });

  return () => {
    active = false;
    stopUpdates();
  };
}
