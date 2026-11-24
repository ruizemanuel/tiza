import { appendReadings, claimSlip, getSlipImages, incrementUsage, localDay, releaseClaim, renewClaim, saveAttempts } from '../data/repo';
import { subscribeClasses, subscribeReadings, subscribeSlipImages, subscribeSlips, subscribeTickets } from '../data/repo';
import type { SlipEntry } from '../data/repo';
import type { ReadingBatchDoc, SlipImagesDoc, TicketDoc } from '../data/schema';
import { readingOpen } from './boxStates';
import { CLAIM_TIMEOUT_MS, LEASE_MS, LEASE_RETRY_RESERVE_MS, queueSlip } from './store';
import type { QueueSlip, ReadingStore } from './store';

/*
 * The reading queue over the Firestore repository. A thin adapter: the rules are in the engine and in the pure
 * functions (queueSlip, readingOpen); here only the repository's subscriptions are put together.
 *
 * - The queue: the user's classes → each class's approved tickets → each ticket's slips and reading batches. Each
 *   change in any of them rebuilds the whole queue. A ticket enters only when its two listeners (slips and readings)
 *   have reported once: otherwise, a slip read long ago would appear without its readings and be read again.
 * - While a slip may still lack a reading (readingOpen), a listener stays on `slipImages/{id}`: that way the offline
 *   cache has the images of the slips to read (spec §6.4), and `loadImages` takes them from there.
 * - With `demo`, each cloud call counts in `meta/usage` of the device's local day, up to `limit`.
 */

export interface FirestoreStoreOptions {
  demo?: { limit: number };
}

interface ImageWatch {
  stop: () => void;
  images: SlipImagesDoc | null | undefined; // undefined: has not arrived yet
}

export function createFirestoreStore(uid: string, deviceId: string, opts: FirestoreStoreOptions = {}): ReadingStore {
  const claimedCapture = new Map<string, string>(); // slip → capture of the last claim taken
  const watches = new Map<string, ImageWatch>();

  function watchImages(queue: QueueSlip[]): void {
    const open = new Set(queue.filter((q) => readingOpen(q)).map((q) => q.id));
    for (const [id, watch] of watches) {
      if (open.has(id)) continue;
      watch.stop();
      watches.delete(id);
    }
    for (const id of open) {
      if (watches.has(id)) continue;
      const watch: ImageWatch = { stop: () => {}, images: undefined };
      watch.stop = subscribeSlipImages(uid, id, (images) => {
        watch.images = images;
      });
      watches.set(id, watch);
    }
  }

  return {
    subscribeQueue(cb) {
      let active = true;
      const classFeeds = new Map<string, { stop: () => void; approved: Map<string, TicketDoc> }>();
      // null: the listener has not reported yet.
      const ticketFeeds = new Map<string, { stop: () => void; slips: SlipEntry[] | null; batches: ReadingBatchDoc[] | null }>();

      const emit = () => {
        if (!active) return;
        const queue: QueueSlip[] = [];
        for (const { approved } of classFeeds.values()) {
          for (const [ticketId, ticket] of approved) {
            const feed = ticketFeeds.get(ticketId);
            if (!feed?.slips || !feed.batches) continue;
            for (const s of feed.slips) queue.push(queueSlip(s.id, s.doc, ticket, feed.batches));
          }
        }
        watchImages(queue);
        cb(queue);
      };

      const syncTickets = () => {
        const wanted = new Set<string>();
        for (const { approved } of classFeeds.values()) for (const id of approved.keys()) wanted.add(id);
        for (const [id, feed] of ticketFeeds) {
          if (wanted.has(id)) continue;
          feed.stop();
          ticketFeeds.delete(id);
        }
        for (const id of wanted) {
          if (ticketFeeds.has(id)) continue;
          const feed = { stop: () => {}, slips: null as SlipEntry[] | null, batches: null as ReadingBatchDoc[] | null };
          const stopSlips = subscribeSlips(uid, id, (slips) => {
            feed.slips = slips;
            emit();
          });
          const stopReadings = subscribeReadings(uid, id, (batches) => {
            feed.batches = batches;
            emit();
          });
          feed.stop = () => {
            stopSlips();
            stopReadings();
          };
          ticketFeeds.set(id, feed);
        }
      };

      const stopClasses = subscribeClasses(uid, (classes) => {
        const ids = new Set(classes.map((c) => c.id));
        for (const [id, feed] of classFeeds) {
          if (ids.has(id)) continue;
          feed.stop();
          classFeeds.delete(id);
        }
        for (const id of ids) {
          if (classFeeds.has(id)) continue;
          const feed = { stop: () => {}, approved: new Map<string, TicketDoc>() };
          feed.stop = subscribeTickets(uid, id, (tickets) => {
            feed.approved = new Map(tickets.filter((t) => t.doc.status === 'approved').map((t) => [t.id, t.doc]));
            syncTickets();
            emit();
          });
          classFeeds.set(id, feed);
        }
        syncTickets();
        emit();
      });

      return () => {
        active = false;
        stopClasses();
        for (const feed of classFeeds.values()) feed.stop();
        for (const feed of ticketFeeds.values()) feed.stop();
        for (const watch of watches.values()) watch.stop();
        classFeeds.clear();
        ticketFeeds.clear();
        watches.clear();
      };
    },

    async loadImages(slipId, captureId) {
      const watched = watches.get(slipId)?.images;
      if (watched && watched.captureId === captureId) return watched;
      const images = await getSlipImages(uid, slipId);
      return images && images.captureId === captureId ? images : null;
    },

    async claim(slipId, captureId, now) {
      // Waits for its own capture within the engine's deadline, with room for the second transaction; renewing does not wait.
      const result = await claimSlip(uid, slipId, captureId, deviceId, now, LEASE_MS, CLAIM_TIMEOUT_MS - LEASE_RETRY_RESERVE_MS);
      if (result === 'claimed') claimedCapture.set(slipId, captureId);
      return result;
    },

    async renew(slipId, now) {
      const captureId = claimedCapture.get(slipId);
      if (captureId !== undefined) await renewClaim(uid, slipId, captureId, deviceId, now, LEASE_MS);
    },

    async release(slipId) {
      claimedCapture.delete(slipId);
      await releaseClaim(uid, slipId, deviceId);
    },

    append: (batch) => appendReadings(uid, batch),

    saveAttempts: (slipId, captureId, log, exhaustedBoxes, touched) => saveAttempts(uid, slipId, captureId, log, exhaustedBoxes, touched),

    async countCloudCall() {
      if (!opts.demo) return true;
      return (await incrementUsage(uid, localDay(Date.now()))) <= opts.demo.limit;
    },
  };
}
