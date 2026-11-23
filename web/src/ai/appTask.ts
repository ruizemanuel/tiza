import type { TizaUser } from '../data/auth';
import { incrementUsage, localDay } from '../data/repo';
import type { TizaConfig } from '../data/remoteConfig';
import { confirmUnreachable, isNetworkError, isNetworkFailure, markReachable } from '../data/connectivity';
import { isOffline } from '../data/writes';
import { appModelClient } from './appClient';
import { DEMO_LIMIT_DETAIL } from './modelClient';
import type { ModelCall, ModelClient } from './modelClient';
import type { TaskResult } from './runTask';

/** Una falla de TaskResult. */
export type TaskFailed = Extract<TaskResult<never>, { ok: false }>;

/**
 * El tope diario de llamadas a la nube de un visitante de la demo: `count` cuenta una llamada más y devuelve las del
 * día. Pasado `limit`, la llamada no sale. `deviceReady`: el modelo local de este equipo está listo (la capacidad
 * `ready` de la lectura), así que una llamada `prefer_on_device` la responde el dispositivo y no se cuenta.
 */
export interface DemoBudget {
  limit: number;
  count(): Promise<number>;
  deviceReady?: boolean;
}

/**
 * El tope de la sesión: solo la cuenta anónima de la demo lo tiene, con `demoDailyCallLimit` de Remote Config, y cada
 * llamada se cuenta en `meta/usage` del día local con incrementUsage. Con Google, o sin usuario, null.
 */
export function demoBudget(user: TizaUser | null | undefined, config: Pick<TizaConfig, 'demoDailyCallLimit'>, deviceReady = false): DemoBudget | null {
  if (!user?.isAnonymous) return null;
  const { uid } = user;
  return { limit: config.demoDailyCallLimit, count: () => incrementUsage(uid, localDay(Date.now())), deviceReady };
}

/** El comienzo del `detail` de una llamada que no salió porque no se pudo contar (la cuenta necesita conexión). */
const UNCOUNTED_DETAIL = 'tiza demo: no se pudo contar la llamada';

/** Por qué la demo no dejó salir una llamada: pasó su tope diario, o no se pudo contarla. */
export type DemoFailure = 'demo_limit' | 'demo_offline';

/** La falla de la demo de una tarea, o null si la tarea falló por otra cosa. */
export function demoFailure(r: TaskFailed): DemoFailure | null {
  if (r.failure !== 'model_error') return null;
  if (r.detail === DEMO_LIMIT_DETAIL) return 'demo_limit';
  return r.detail.startsWith(UNCOUNTED_DETAIL) ? 'demo_offline' : null;
}

export function isDemoFailure(failure: string): failure is DemoFailure {
  return failure === 'demo_limit' || failure === 'demo_offline';
}

/**
 * El cliente, contando antes de hacerla cada llamada que puede llegar a la nube. Contar necesita el servidor.
 * - `cloud` se cuenta siempre. Sin conexión no se puede contar: falla enseguida, como "hace falta conexión".
 * - `prefer_on_device` con el modelo local listo en este equipo (`budget.deviceReady`) sale sin contar, como
 *   `on_device`: un visitante en el tope igual escribe el mensaje con Gemini Nano (tarea 18, F7). Si la disponibilidad
 *   cambia entre la capacidad que vio la página y la llamada, la llamada falla: no llega a la nube sin contar (D6).
 * - `prefer_on_device` sin el modelo local listo, con conexión, se cuenta, aunque después pueda responder el
 *   dispositivo: cuál responde se sabe recién después, y contarla igual es lo prudente. Sin conexión sale sin contar,
 *   también como `on_device`: ninguna llamada llega a la nube sin contar, ni siquiera si la conexión vuelve en medio
 *   (si el dispositivo no puede, la llamada falla).
 * Una llamada que no sale lanza, y runTask la devuelve como `model_error` con ese mensaje en `detail`. Pasado el tope,
 * o si no se pudo contar, el resto de la tarea tampoco sale a la nube y ya no vuelve a contar.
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
        if (isOffline()) throw new Error('sin conexión');
        calls = await budget.count();
      } catch (error) {
        // Firestore `unavailable`: si la sonda tampoco llega al origen, la sesión queda sin conexión.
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
 * La forma en que una página llama a una tarea de modelo: con el único cliente de la app (`appModelClient`). Si el
 * cliente no se pudo cargar, vuelve `model_error` sin llamar a nada. Con `budget` (la demo: `demoBudget`), cada
 * llamada que puede llegar a la nube se cuenta antes de salir, y pasado el tope no sale (`demoFailure` lo reconoce).
 * El motor de lectura no pasa por acá: cuenta sus lecturas con su almacén. Una falla se registra con console.warn
 * bajo `what`, con su `detail` y, si los hay, los modelos probados; el detalle nunca trae un nombre (en
 * `privacy_violation` es solo el campo, y runTask no cita la respuesta de una tarea individual). Qué texto mostrar
 * para cada falla lo decide la página. Una falla de red que la sonda confirma deja la sesión sin conexión
 * (connectivity.ts), y una respuesta de la nube la vuelve a encender.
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
    console.error('No se pudo cargar el cliente de AI Logic', error);
    return { ok: false, failure: 'model_error', detail: 'no se pudo cargar el cliente de AI Logic', ms: 0 };
  }
  const r = await run(budget ? countedClient(client, budget) : client);
  if (!r.ok) console.warn(what, { failure: r.failure, detail: r.detail, ...('tried' in r ? { tried: r.tried } : {}) });
  // La conexión de la sesión: una falla que parece de red la apaga si la sonda tampoco llega al origen; una respuesta de
  // la nube la enciende.
  if (!r.ok && isNetworkFailure(r.detail)) await confirmUnreachable();
  if (r.ok && r.source === 'IN_CLOUD') markReachable();
  return r;
}
