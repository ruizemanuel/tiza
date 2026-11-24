import { MODEL_MIN_INTERVAL_MS } from '@tiza/shared';
import type { EngineDeps } from './engine';

/**
 * Spaces out the calls to the same model (R4: 15 per minute and per model). The function it returns is fulfilled when
 * the call to `model` can start: at least `minIntervalMs` after the previous one to the same model. The turn is
 * reserved when asked for, so two requests at once end up separated. Each model has its own turn.
 */
export function createPacer(clock: EngineDeps['clock'], minIntervalMs: number = MODEL_MIN_INTERVAL_MS): (model: string) => Promise<void> {
  const nextStart = new Map<string, number>(); // from when the next call to each model can start
  return async (model) => {
    const now = clock.now();
    const start = Math.max(now, nextStart.get(model) ?? now);
    nextStart.set(model, start + minIntervalMs);
    if (start > now) await clock.sleep(start - now);
  };
}
