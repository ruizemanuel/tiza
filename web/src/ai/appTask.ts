import { appModelClient } from './appClient';
import type { ModelClient } from './modelClient';
import type { TaskResult } from './runTask';

/** Una falla de TaskResult. */
export type TaskFailed = Extract<TaskResult<never>, { ok: false }>;

/**
 * La forma en que una página llama a una tarea de modelo: con el único cliente de la app (`appModelClient`). Si el
 * cliente no se pudo cargar, vuelve `model_error` sin llamar a nada. Una falla se registra con console.warn bajo `what`,
 * con su `detail` y, si los hay, los modelos probados; el detalle nunca trae un nombre (en `privacy_violation` es solo
 * el campo, y runTask no cita la respuesta de una tarea individual). Qué texto mostrar para cada falla lo decide la
 * página.
 */
export async function runWithAppClient<R extends TaskResult<unknown>>(what: string, run: (client: ModelClient) => Promise<R>): Promise<R | TaskFailed> {
  let client: ModelClient;
  try {
    client = await appModelClient();
  } catch (error) {
    console.error('No se pudo cargar el cliente de AI Logic', error);
    return { ok: false, failure: 'model_error', detail: 'no se pudo cargar el cliente de AI Logic', ms: 0 };
  }
  const r = await run(client);
  if (!r.ok) console.warn(what, { failure: r.failure, detail: r.detail, ...('tried' in r ? { tried: r.tried } : {}) });
  return r;
}
