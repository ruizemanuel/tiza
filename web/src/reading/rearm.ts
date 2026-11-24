import type { AttemptLog, ConsensusPolicy, ModelLists } from '@tiza/shared';
import type { CloudRearm, SlipDoc } from '../data/schema';
import { readingOpen, slipStates, storedAttempts } from './boxStates';
import type { QueueSlip } from './store';

/*
 * "Read now in the cloud" is a new request (final review, M3): it rebuilds, once per request, the exhausted cloud keys
 * of the ticket's open slips, for their current capture. The shared retry rules (`recordAttempt`, `planSlip`) do not
 * change: the engine passes them a log with the mark applied.
 *
 * - The page writes in each slip with some exhausted cloud key its mark (`cloudRearm`): which keys and how they were
 *   when requested (count and `nextAt`, the time of the attempt that exhausted it). It stays saved, so a reload does not
 *   undo it, and the engine of any device sees it.
 * - The engine, before planning, applies the mark: a key that is still exhausted just as the mark describes it starts
 *   over (count 0, not exhausted). Its failures and models stay: the failed calls remain counted. When the log is
 *   saved, that key no longer matches the mark, and if it is exhausted again it does so with another time: the mark
 *   does not rebuild it. One round per request.
 */

const isCloudKey = (key: string) => key.startsWith('cloud:');

/** A request's mark for the slip: its exhausted cloud keys in the current capture, or null if it has none. */
export function cloudRearmFor(slip: SlipDoc): CloudRearm | null {
  const keys: CloudRearm['keys'] = {};
  for (const [key, a] of Object.entries(storedAttempts(slip).log)) {
    if (isCloudKey(key) && a.exhausted) keys[key] = { count: a.count, nextAt: a.nextAt };
  }
  return Object.keys(keys).length > 0 ? { captureId: slip.captureId, keys } : null;
}

/**
 * `log` (of capture `captureId`) with the mark applied: each key the mark names that is still exhausted with the same
 * count and the same `nextAt` goes back to count 0, not exhausted. The same object if nothing changes.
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
 * For the reading page: whether the cloud recipe has anything to read on the slip, now or after a wait, with the saved
 * mark and the one the page has just requested (`pending`, which may not have arrived yet). A resolved slip, or one with
 * the demo's recorded reading, has none: the engine does not take it to the cloud either. It does not depend on the
 * time: a planned call and one that waits count the same, and an exhausted key is exhausted at any hour.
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
