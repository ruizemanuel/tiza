import { MODEL_MIN_INTERVAL_MS } from '@tiza/shared';
import type { EngineDeps } from './engine';

/**
 * Separa las llamadas a un mismo modelo (R4: 15 por minuto y por modelo). La función que devuelve se cumple cuando
 * la llamada a `model` ya puede empezar: como mínimo `minIntervalMs` después de la anterior al mismo modelo. El turno
 * se reserva al pedirlo, así dos pedidos a la vez quedan separados. Cada modelo lleva su propio turno.
 */
export function createPacer(clock: EngineDeps['clock'], minIntervalMs: number = MODEL_MIN_INTERVAL_MS): (model: string) => Promise<void> {
  const nextStart = new Map<string, number>(); // desde cuándo puede empezar la próxima llamada a cada modelo
  return async (model) => {
    const now = clock.now();
    const start = Math.max(now, nextStart.get(model) ?? now);
    nextStart.set(model, start + minIntervalMs);
    if (start > now) await clock.sleep(start - now);
  };
}
