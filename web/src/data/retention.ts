import type { BoxState, ConsensusPolicy } from '@tiza/shared';
import { ticketSlips } from '../reading/ticketSlips';
import { deleteExpiredImages, getAllSlips, getReadings, getTicket, scheduleImagesDeletion } from './repo';
import type { Entry, ScheduleResult } from './repo';
import type { ReadingBatchDoc, SlipDoc, TicketDoc } from './schema';
import { isOffline } from './writes';

/*
 * Retention of the slips' images (spec §8). When all of a slip's boxes are resolved, its images can be deleted from
 * `retentionDays` days later: `deleteAfter` is set on the images document (if it does not yet have a date and it is
 * from the current capture). A new capture replaces that document, with `deleteAfter: null`. The apps do the deletion
 * when they open: a Firestore expiry policy would need a Timestamp field, and `deleteAfter` is a number.
 *
 * Setting the date is a transaction that downloads the whole images document (up to 1 MiB). That is why this device
 * remembers, per user, the captures already scheduled or that no longer have images (`slipId@captureId`), and the
 * next time it does not request them again. What is remembered about a slip that is no longer there, or about an
 * earlier capture, is forgotten.
 */

/** One day, in milliseconds. */
export const DAY_MS = 86_400_000;

/** Whether the slip is resolved for retention: all its boxes accepted, blank, arbitrated or reviewed. */
export function resolvedForRetention(states: BoxState[]): boolean {
  return states.length > 0 && states.every((s) => s.status === 'accepted' || s.status === 'blank' || s.status === 'arbitrated' || s.status === 'reviewed');
}

/** What retention needs from the data: `firestoreRetentionStore` over the repository; tests, a fake one. */
export interface RetentionStore {
  slips(): Promise<Entry<SlipDoc>[]>; // the user's slips, metadata only
  ticket(ticketId: string): Promise<TicketDoc | null>;
  readings(ticketId: string): Promise<ReadingBatchDoc[]>;
  schedule(slipId: string, captureId: string, when: number): Promise<ScheduleResult>;
  deleteExpired(now: number): Promise<number>;
}

/** The captures this device no longer has to look at, as `slipId@captureId`. */
export interface RetentionMemo {
  load(): string[];
  save(keys: string[]): void;
}

export interface RetentionOptions {
  retentionDays: number;
  policy: ConsensusPolicy;
}

const memoKey = (slipId: string, captureId: string) => `${slipId}@${captureId}`;

/** What is enough to remember: it already has a date (from this device or another) or no longer has images. */
const SETTLED: readonly ScheduleResult[] = ['scheduled', 'already_scheduled', 'missing'];

/**
 * The slips of a ticket whose current capture is resolved. The states are those of `ticketSlips`, the same function
 * the screens use: deletion is never scheduled for a slip that the screens show as unresolved.
 */
function resolvedSlips(ticket: TicketDoc, slips: readonly Entry<SlipDoc>[], batches: readonly ReadingBatchDoc[], policy: ConsensusPolicy): Entry<SlipDoc>[] {
  return ticketSlips(ticket, slips, batches, policy)
    .filter((s) => resolvedForRetention(s.states))
    .map(({ id, doc }) => ({ id, doc }));
}

/**
 * A retention pass: for each resolved slip that this device does not remember, it sets the deletion date `now +
 * retentionDays` days (only if missing), remembers what is resolved and then deletes the expired images. It returns
 * how many it deleted. Each ticket is read once, and only if it has slips to look at. A failure with a ticket or a slip
 * goes to the console and does not cut the rest.
 */
export async function applyRetention(store: RetentionStore, memo: RetentionMemo, now: number, opts: RetentionOptions): Promise<number> {
  const slips = await store.slips();
  const current = new Set(slips.map((s) => memoKey(s.id, s.doc.captureId)));
  const done = new Set(memo.load().filter((key) => current.has(key)));
  const when = now + opts.retentionDays * DAY_MS;

  const byTicket = new Map<string, Entry<SlipDoc>[]>();
  for (const s of slips) {
    if (done.has(memoKey(s.id, s.doc.captureId))) continue;
    const list = byTicket.get(s.doc.ticketId);
    if (list) list.push(s);
    else byTicket.set(s.doc.ticketId, [s]);
  }

  try {
    for (const [ticketId, list] of byTicket) {
      let resolved: Entry<SlipDoc>[];
      try {
        const ticket = await store.ticket(ticketId);
        if (!ticket) continue;
        resolved = resolvedSlips(ticket, list, await store.readings(ticketId), opts.policy);
      } catch (error) {
        console.error(`Retention: could not read ticket ${ticketId}`, error);
        continue;
      }
      for (const { id, doc } of resolved) {
        try {
          if (SETTLED.includes(await store.schedule(id, doc.captureId, when))) done.add(memoKey(id, doc.captureId));
        } catch (error) {
          console.error(`Retention: could not set the deletion date of ${id}`, error);
        }
      }
    }
  } finally {
    memo.save([...done]);
  }
  return store.deleteExpired(now);
}

/** What this device remembers for the user, in localStorage. Without localStorage, or if broken, it starts from zero. */
export function retentionMemo(uid: string): RetentionMemo {
  const key = `tiza.retention.${uid}`;
  return {
    load() {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
        return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      } catch {
        return [];
      }
    },
    save(keys) {
      try {
        localStorage.setItem(key, JSON.stringify(keys));
      } catch {
        // Without localStorage: next time it is looked at again, and the date already set does not move.
      }
    },
  };
}

function firestoreRetentionStore(uid: string): RetentionStore {
  return {
    slips: () => getAllSlips(uid),
    ticket: (ticketId) => getTicket(uid, ticketId),
    readings: (ticketId) => getReadings(uid, ticketId),
    schedule: (slipId, captureId, when) => scheduleImagesDeletion(uid, slipId, captureId, when),
    deleteExpired: (at) => deleteExpiredImages(uid, at),
  };
}

/**
 * The user's retention on sign-in, over Firestore, with what is remembered on this device. Whoever calls it passes the
 * days and the policy from the session's configuration. Offline it does nothing. It returns how many images it deleted.
 */
export async function runRetention(uid: string, now: number, opts: RetentionOptions): Promise<number> {
  if (isOffline()) return 0;
  return applyRetention(firestoreRetentionStore(uid), retentionMemo(uid), now, opts);
}
