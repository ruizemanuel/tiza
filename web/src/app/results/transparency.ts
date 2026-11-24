import type { AttemptLog, BoxState } from '@tiza/shared';
import type { ReadingBatchDoc } from '../../data/schema';

/*
 * A ticket's transparency panel (spec §9): how each box was resolved and how many reading calls went to each route.
 * It only counts: it claims nothing that was not measured. A call that did not go out (offline, or stopped by the
 * demo's cap) is not in the attempts log, so it does not count as failed.
 */

export interface TransparencyCounts {
  consensus: number; // accepted and blank: two readings agreed
  arbitrated: number;
  reviewed: number; // resolved by the teacher
  pending: number;
  toReview: number; // disputed and needs_review
  calls: { ON_DEVICE: number; IN_CLOUD: number; RECORDED: number; failed: number };
}

const CALL_SOURCES = ['ON_DEVICE', 'IN_CLOUD', 'RECORDED'] as const;
type CallSource = (typeof CALL_SOURCES)[number];

function isCallSource(source: string | undefined): source is CallSource {
  return (CALL_SOURCES as readonly (string | undefined)[]).includes(source);
}

/**
 * The panel's counts. `states`, the boxes of the current slips. Each batch of `batches` is a call that answered,
 * counted by the source of its readings (the engine saves one batch per call, all of the same source); the teacher's
 * batches are not calls: their boxes count in `reviewed`. `failed` adds up the failures of the attempts logs (`logs`),
 * local and cloud.
 */
export function transparencyCounts(states: BoxState[], batches: ReadingBatchDoc[], logs: AttemptLog[]): TransparencyCounts {
  const count = (...statuses: BoxState['status'][]) => states.filter((s) => statuses.includes(s.status)).length;
  const calls = { ON_DEVICE: 0, IN_CLOUD: 0, RECORDED: 0, failed: 0 };
  for (const batch of batches) {
    const source = batch.readings[0]?.source;
    if (isCallSource(source)) calls[source]++;
  }
  for (const log of logs) for (const attempts of Object.values(log)) calls.failed += attempts.failures;
  return {
    consensus: count('accepted', 'blank'),
    arbitrated: count('arbitrated'),
    reviewed: count('reviewed'),
    pending: count('pending'),
    toReview: count('disputed', 'needs_review'),
    calls,
  };
}
