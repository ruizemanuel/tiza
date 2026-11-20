import { activate, ensureInitialized, fetchAndActivate, getAll, onConfigUpdate } from 'firebase/remote-config';
import { ON_DEVICE_MODEL, TEACHER_MODEL } from '@tiza/shared';
import type { ModelLists } from '@tiza/shared';
import { getTizaRemoteConfig } from '../firebase';

/** Los interruptores y valores de todo el proyecto (spec §9). Las claves de Remote Config, en `parseConfig`. */
export interface TizaConfig {
  cloudImagesEnabled: boolean; // cloud_images_enabled: apagado, todos como "Solo mis dispositivos"
  arbiterAutoAccept: boolean; // arbiter_auto_accept: el desempate automático
  localReading2: 'nano' | 'cloud'; // local_reading2_source: de dónde sale la lectura 2 de la receta local
  models: ModelLists; // cloud_reader1_models, cloud_reader2_models, arbiter_models
  textModels: string[]; // text_models: generar tickets, clasificar, planificar
  retentionDays: number; // retention_days: de 1 a 90
  demoDailyCallLimit: number; // demo_daily_call_limit: de 0 a 1000 llamadas por día y usuario de la demo
}

export const CONFIG_DEFAULTS: TizaConfig = {
  cloudImagesEnabled: true,
  arbiterAutoAccept: false,
  localReading2: 'nano',
  models: {
    reader1: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
    reader2: ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'],
    arbiter: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  },
  textModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
  retentionDays: 7,
  demoDailyCallLimit: 80,
};

/** Cada cuánto se puede volver a descargar la configuración en producción. En desarrollo, siempre. */
const FETCH_INTERVAL_MS = 60 * 60 * 1000;

type Parsed<T> = { value: T } | { problem: string };

function parseBoolean(raw: string): Parsed<boolean> {
  if (raw === 'true') return { value: true };
  if (raw === 'false') return { value: false };
  return { problem: 'tiene que ser true o false' };
}

function parseLocalReading2(raw: string): Parsed<'nano' | 'cloud'> {
  return raw === 'nano' || raw === 'cloud' ? { value: raw } : { problem: 'tiene que ser nano o cloud' };
}

function integerBetween(min: number, max: number): (raw: string) => Parsed<number> {
  return (raw) => {
    const value = /^-?\d+$/.test(raw) ? Number(raw) : Number.NaN;
    return value >= min && value <= max ? { value } : { problem: `tiene que ser un entero de ${min} a ${max}` };
  };
}

/** El mismo criterio que `parseReading` para el modelo de una lectura de nube: si no, sus lecturas se descartarían. */
const CLOUD_MODEL_ID = /^[a-z0-9][a-z0-9._-]*$/;

function isCloudModelId(id: string): boolean {
  return CLOUD_MODEL_ID.test(id) && id !== ON_DEVICE_MODEL && id !== TEACHER_MODEL;
}

/** Un arreglo JSON de ids de modelo: se recortan y se quitan los repetidos; vacío no vale. */
function parseModelList(raw: string): Parsed<string[]> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { problem: 'no es JSON' };
  }
  if (!Array.isArray(json)) return { problem: 'tiene que ser un arreglo JSON de textos' };
  const list: string[] = [];
  for (const item of json) {
    if (typeof item !== 'string') return { problem: 'tiene que ser un arreglo JSON de textos' };
    const id = item.trim();
    if (id === '') return { problem: 'tiene un texto vacío' };
    if (!isCloudModelId(id)) return { problem: `"${id}" no es un id de modelo de nube` };
    if (!list.includes(id)) list.push(id);
  }
  return list.length > 0 ? { value: list } : { problem: 'la lista está vacía' };
}

/**
 * La configuración a partir de los valores de Remote Config, como texto. Cada clave se trata por separado: ausente,
 * vale su valor por defecto; mal formada, también, y agrega `clave: motivo` a `problems`. Las listas devueltas son
 * copias: modificarlas no toca `CONFIG_DEFAULTS`.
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

/** La inversa de `parseConfig`: los valores como texto, con las listas en JSON compacto. */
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
 * Avisa la configuración vigente y cada cambio. Fija los valores por defecto y el intervalo de descarga (1 h en
 * producción, 0 en desarrollo). Avisa primero los últimos valores activados (o los por defecto), después los que
 * activa `fetchAndActivate` si trajo algo nuevo, y después cada actualización en tiempo real, que activa antes de
 * avisar. Si la descarga falla, siguen los últimos activados. Los problemas de `parseConfig` van a la consola.
 * Devuelve la función para cancelar.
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
    for (const problem of problems) console.warn(`Remote Config: ${problem}; vale el valor por defecto`);
    cb(config);
  };

  void (async () => {
    try {
      await ensureInitialized(remoteConfig);
    } catch (error) {
      console.warn('Remote Config: no se pudieron cargar los últimos valores activados', error);
    }
    emit();
    try {
      if (await fetchAndActivate(remoteConfig)) emit();
    } catch (error) {
      console.warn('Remote Config: falló la descarga; siguen los últimos valores activados o los por defecto', error);
    }
  })();

  const stopUpdates = onConfigUpdate(remoteConfig, {
    next: () => {
      activate(remoteConfig).then(emit, (error: unknown) => console.warn('Remote Config: no se pudo activar la actualización', error));
    },
    error: (error) => console.warn('Remote Config: falló la escucha en tiempo real', error),
    complete: () => {},
  });

  return () => {
    active = false;
    stopUpdates();
  };
}
