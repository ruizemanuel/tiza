import type { AttemptLog, ConsensusPolicy, ModelLists } from '@tiza/shared';
import type { CloudRearm, SlipDoc } from '../data/schema';
import { readingOpen, slipStates, storedAttempts } from './boxStates';
import type { QueueSlip } from './store';

/*
 * "Leer ahora en la nube" es un pedido nuevo (revisión final, M3): vuelve a armar, una vez por pedido, las claves de
 * nube agotadas de las tiras abiertas del ticket, para su captura vigente. Las reglas de reintentos compartidas
 * (`recordAttempt`, `planSlip`) no cambian: el motor les pasa un registro con la marca aplicada.
 *
 * - La página escribe en cada tira con alguna clave de nube agotada su marca (`cloudRearm`): qué claves y cómo
 *   estaban al pedirlo (cuenta y `nextAt`, la hora del intento que la agotó). Queda guardada, así que una recarga no la
 *   deshace, y la ve el motor de cualquier equipo.
 * - El motor, antes de planear, aplica la marca: una clave que sigue agotada tal como la marca la describe empieza de
 *   nuevo (cuenta 0, sin agotar). Sus fallas y modelos quedan: las llamadas fallidas siguen contadas. Al guardar el
 *   registro, esa clave ya no coincide con la marca, y si se vuelve a agotar lo hace con otra hora: la marca no la vuelve
 *   a armar. Una ronda por pedido.
 */

const isCloudKey = (key: string) => key.startsWith('cloud:');

/** La marca de un pedido para la tira: sus claves de nube agotadas en la captura vigente, o null si no tiene ninguna. */
export function cloudRearmFor(slip: SlipDoc): CloudRearm | null {
  const keys: CloudRearm['keys'] = {};
  for (const [key, a] of Object.entries(storedAttempts(slip).log)) {
    if (isCloudKey(key) && a.exhausted) keys[key] = { count: a.count, nextAt: a.nextAt };
  }
  return Object.keys(keys).length > 0 ? { captureId: slip.captureId, keys } : null;
}

/**
 * `log` (de la captura `captureId`) con la marca aplicada: cada clave que la marca nombra y sigue agotada con la misma
 * cuenta y el mismo `nextAt` vuelve a cuenta 0, sin agotar. El mismo objeto si no cambia nada.
 */
export function applyCloudRearm(log: AttemptLog, rearm: CloudRearm | null | undefined, captureId: string): AttemptLog {
  if (!rearm || rearm.captureId !== captureId) return log;
  let out: AttemptLog | null = null;
  for (const [key, mark] of Object.entries(rearm.keys)) {
    const a = log[key];
    if (!a?.exhausted || a.count !== mark.count || a.nextAt !== mark.nextAt) continue;
    out ??= { ...log };
    out[key] = { ...a, count: 0, exhausted: false };
  }
  return out ?? log;
}

/**
 * Para la página de lectura: si la receta de nube tiene algo que leer en la tira, ahora o tras una espera, con la marca
 * guardada y la que la página acaba de pedir (`pending`, que todavía puede no haber llegado). Una tira resuelta, o con
 * la lectura grabada de la demo, no tiene: el motor tampoco la lleva a la nube. No depende de la hora: una llamada
 * planeada y una que espera cuentan igual, y una clave agotada lo está a cualquier hora.
 */
export function cloudWorkLeft(
  q: Pick<QueueSlip, 'slip' | 'readings' | 'types'>,
  pending: CloudRearm | undefined,
  lists: ModelLists,
  policy: ConsensusPolicy,
): boolean {
  if (!readingOpen(q) || q.readings.some((r) => r.source === 'RECORDED')) return false;
  const { captureId } = q.slip;
  const { log, exhaustedBoxes } = storedAttempts(q.slip);
  const armed = applyCloudRearm(applyCloudRearm(log, q.slip.cloudRearm, captureId), pending, captureId);
  const slip = { ...q.slip, attempts: { captureId, log: armed, exhaustedBoxes } };
  const { plan } = slipStates({ ...q, slip }, { recipe: 'cloud' }, lists, policy, true, 0);
  return plan.calls.length > 0 || plan.wakeAt !== null;
}
