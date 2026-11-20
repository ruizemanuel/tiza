import { appendReadings, claimSlip, getSlipImages, incrementUsage, releaseClaim, renewClaim, saveAttempts } from '../data/repo';
import { subscribeClasses, subscribeReadings, subscribeSlipImages, subscribeSlips, subscribeTickets } from '../data/repo';
import type { SlipEntry } from '../data/repo';
import type { ReadingBatchDoc, SlipImagesDoc, TicketDoc } from '../data/schema';
import { readingOpen } from './boxStates';
import { LEASE_MS, queueSlip } from './store';
import type { QueueSlip, ReadingStore } from './store';

/*
 * La cola de lectura sobre el repositorio de Firestore. Un adaptador delgado: las reglas están en el motor y en las
 * funciones puras (queueSlip, readingOpen); acá solo se juntan las suscripciones del repositorio.
 *
 * - La cola: los cursos del usuario → los tickets aprobados de cada curso → las tiras y los lotes de lecturas de cada
 *   ticket. Cada cambio de cualquiera vuelve a armar la cola entera. Un ticket entra recién cuando sus dos oyentes (tiras
 *   y lecturas) avisaron una vez: si no, una tira leída hace tiempo aparecería sin sus lecturas y se volvería a leer.
 * - Mientras a una tira le puede faltar una lectura (readingOpen), queda un oyente sobre `slipImages/{id}`: así la
 *   caché sin conexión tiene las imágenes de las tiras por leer (spec §6.4), y `loadImages` las toma de ahí.
 * - Con `demo`, cada llamada de nube cuenta en `meta/usage` del día local del equipo, hasta `limit`.
 */

export interface FirestoreStoreOptions {
  demo?: { limit: number };
}

/** El día local del equipo, como `YYYY-MM-DD`. */
export function localDay(now: number): string {
  const d = new Date(now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

interface ImageWatch {
  stop: () => void;
  images: SlipImagesDoc | null | undefined; // undefined: todavía no llegó
}

export function createFirestoreStore(uid: string, deviceId: string, opts: FirestoreStoreOptions = {}): ReadingStore {
  const claimedCapture = new Map<string, string>(); // tira → captura del último reclamo tomado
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
      // null: el oyente todavía no avisó.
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
      const result = await claimSlip(uid, slipId, captureId, deviceId, now, LEASE_MS);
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

    saveAttempts: (slipId, captureId, log, exhaustedBoxes) => saveAttempts(uid, slipId, captureId, log, exhaustedBoxes),

    async countCloudCall() {
      if (!opts.demo) return true;
      return (await incrementUsage(uid, localDay(Date.now()))) <= opts.demo.limit;
    },
  };
}
