import type { JsonSchema, Route } from '@tiza/shared';

/** Una llamada de un solo turno a un modelo, ya armada por runTask. */
export interface ModelCall {
  route: Route;
  /** Modelo de nube: solo en las rutas 'cloud' y 'prefer_on_device', donde runTask siempre lo pone. */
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
 * El `detail` de una llamada que no salió porque la demo llegó a su tope diario: la falla es `model_error`. Lo usan
 * el motor de lectura (su almacén cuenta las lecturas) y runWithAppClient (las demás tareas). `isDailyQuotaError` lo
 * reconoce como una cuota diaria agotada.
 */
export const DEMO_LIMIT_DETAIL = 'tiza demo daily limit (429 PerDay)';

/** El comienzo del error de una llamada local que no terminó en su plazo (firebaseModelClient, ON_DEVICE_TIMEOUT_MS). */
export const DEVICE_TIMEOUT_DETAIL = 'on-device call timed out';

/** Si una falla es un plazo vencido de Gemini Nano: el `detail` empieza con DEVICE_TIMEOUT_DETAIL. */
export function isDeviceTimeout(detail: string): boolean {
  return detail.startsWith(DEVICE_TIMEOUT_DETAIL);
}

/** Si una falla es la cuota diaria: el error de la nube (o DEMO_LIMIT_DETAIL) contiene "429" y "PerDay". */
export function isDailyQuotaError(detail: string): boolean {
  return detail.includes('429') && detail.includes('PerDay');
}
