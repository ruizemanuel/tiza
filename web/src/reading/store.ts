import type { AnswerType, AttemptKey, AttemptLog, Reading } from '@tiza/shared';
import type { ReadingBatchDoc, SlipDoc, SlipImagesDoc, TicketDoc } from '../data/schema';

/** A slip of the reading queue: the document, the types of its boxes (1..n) and the readings of its current capture. */
export interface QueueSlip {
  id: string;
  slip: SlipDoc;
  types: AnswerType[];
  language: 'es' | 'en';
  readings: (Reading & { box: number })[]; // only the current capture
}

/**
 * What the engine needs from the data. `firestoreStore` implements it over the repository; tests, in memory.
 *
 * - `subscribeQueue` reports at once and on each change the slips of the user's approved tickets, also the changes this
 *   device makes (Firestore's local cache shows them before the server's acknowledgement).
 * - The writes (`append`, `saveAttempts`) are fulfilled when they land in the local cache: offline they do not wait for
 *   the server. `saveAttempts` receives the whole log and, in `touched`, the keys noted by the reading that saves it:
 *   the ones it writes when it can write per key (see the repository's `saveAttempts`).
 * - `claim` returns the same as `claimSlip`; `renew` extends the claim taken with `claim` and `release` releases it.
 */
export interface ReadingStore {
  subscribeQueue(cb: (slips: QueueSlip[]) => void): () => void; // slips of the user's approved tickets
  loadImages(slipId: string, captureId: string): Promise<SlipImagesDoc | null>;
  claim(slipId: string, captureId: string, now: number): Promise<'claimed' | 'taken' | 'stale' | 'offline'>;
  renew(slipId: string, now: number): Promise<void>;
  release(slipId: string): Promise<void>;
  append(batch: ReadingBatchDoc): Promise<void>;
  saveAttempts(slipId: string, captureId: string, log: AttemptLog, exhaustedBoxes: number[], touched: readonly AttemptKey[]): Promise<void>;
  countCloudCall(): Promise<boolean>; // false: the demo's daily limit was exceeded; outside the demo, always true
}

/** How long a claim lasts. */
export const LEASE_MS = 120_000;
/** How often the engine renews the claim of the slip it is reading. */
export const RENEW_MS = 30_000;
/** How long the engine waits for a claim transaction: if it does not finish, it counts as `offline` (see engine, attempt). */
export const CLAIM_TIMEOUT_MS = 20_000;
/**
 * What the claim leaves of the engine's deadline for its second transaction: it waits for the own capture that the
 * server does not have yet for at most CLAIM_TIMEOUT_MS − LEASE_RETRY_RESERVE_MS (claimSlip), and so it answers within
 * the deadline.
 */
export const LEASE_RETRY_RESERVE_MS = 3_000;
/**
 * When the engine claims again a slip with cloud calls whose claim gave `offline` with a connection (and the probe
 * reached the origin): soon, so that a capture whose batch arrives just after the wait is read within seconds; and since
 * each claim has its deadline, it is never a tight spin.
 */
export const UNCLAIMED_RETRY_MS = 5_000;

/**
 * The slip as the queue sees it: the types in the order of the ticket's questions, the ticket's language and the
 * readings of the batches of its current capture (same ticket, seat number and capture), with their box, in the
 * order of the batches.
 */
export function queueSlip(
  id: string,
  slip: SlipDoc,
  ticket: Pick<TicketDoc, 'questions' | 'language'>,
  batches: readonly ReadingBatchDoc[],
): QueueSlip {
  const types = [...ticket.questions].sort((a, b) => a.n - b.n).map((q) => q.type);
  const readings = batches
    .filter((b) => b.ticketId === slip.ticketId && b.seat === slip.seat && b.captureId === slip.captureId)
    .flatMap((b) => b.readings);
  return { id, slip, types, language: ticket.language, readings };
}
