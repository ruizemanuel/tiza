import { useEffect, useMemo, useState } from 'react';
import { subscribeClasses, subscribeReadings, subscribeSlips, subscribeTicket } from '../../data/repo';
import type { Entry, SlipEntry } from '../../data/repo';
import type { ClassDoc, ReadingBatchDoc, TicketDoc } from '../../data/schema';
import { ticketSlips } from '../../reading/ticketSlips';
import type { TicketSlip } from '../../reading/ticketSlips';
import { useSession } from '../session';

export type TicketSlips =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'missing' } // the ticket does not exist: TicketLayout already says so
  | { status: 'ready'; ticket: TicketDoc; classDoc: ClassDoc | null; slips: TicketSlip[] };

/**
 * A ticket's documents as they arrive. `batches` brings the batches of all the captures. `classDoc` is `undefined`
 * while the list of classes is read, and null if it could not be read or the class is not there.
 */
export type TicketFeeds =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'missing' }
  | { status: 'ready'; ticket: TicketDoc; classDoc: ClassDoc | null | undefined; slips: SlipEntry[]; batches: ReadingBatchDoc[] };

/** A subscription, with the key it was requested with. */
export type Feed<T> = { key: string; value: T | 'failed' } | null;

/** What was loaded is valid only for its requested key: on changing ticket or user, the first read is awaited. */
export function current<T>(feed: Feed<T>, key: string): T | 'failed' | undefined {
  return feed && feed.key === key ? feed.value : undefined;
}

/** The ticket, its slips, its reading batches and the class, from Firestore or, offline, from its cache. */
export function useTicketFeeds(uid: string, ticketId: string): TicketFeeds {
  const key = `${uid}/${ticketId}`;
  const [ticket, setTicket] = useState<Feed<TicketDoc | null>>(null);
  const [slips, setSlips] = useState<Feed<SlipEntry[]>>(null);
  const [batches, setBatches] = useState<Feed<ReadingBatchDoc[]>>(null);
  const [classes, setClasses] = useState<Feed<Entry<ClassDoc>[]>>(null);

  useEffect(() => {
    const k = `${uid}/${ticketId}`;
    const stops = [
      subscribeTicket(
        uid,
        ticketId,
        (doc) => setTicket({ key: k, value: doc }),
        () => setTicket({ key: k, value: 'failed' }),
      ),
      subscribeSlips(
        uid,
        ticketId,
        (list) => setSlips({ key: k, value: list }),
        () => setSlips({ key: k, value: 'failed' }),
      ),
      subscribeReadings(
        uid,
        ticketId,
        (list) => setBatches({ key: k, value: list }),
        () => setBatches({ key: k, value: 'failed' }),
      ),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [uid, ticketId]);

  useEffect(
    () =>
      subscribeClasses(
        uid,
        (list) => setClasses({ key: uid, value: list }),
        () => setClasses({ key: uid, value: 'failed' }),
      ),
    [uid],
  );

  const t = current(ticket, key);
  const s = current(slips, key);
  const b = current(batches, key);
  const c = current(classes, uid);

  return useMemo((): TicketFeeds => {
    if (t === 'failed' || s === 'failed' || b === 'failed') return { status: 'failed' };
    if (t === undefined || s === undefined || b === undefined) return { status: 'loading' };
    if (t === null) return { status: 'missing' };
    const classDoc = c === undefined ? undefined : c === 'failed' ? null : (c.find((entry) => entry.id === t.classId)?.doc ?? null);
    return { status: 'ready', ticket: t, classDoc, slips: s, batches: b };
  }, [t, s, b, c]);
}

/**
 * The ticket, its slips and the state of each box (`ticketSlips`). The class brings the encrypted names list; if it is
 * not there, cannot be read or has not arrived yet, the page goes on, with numbers only.
 */
export function useTicketSlips(uid: string, ticketId: string): TicketSlips {
  const { config } = useSession();
  const feeds = useTicketFeeds(uid, ticketId);
  const { arbiterAutoAccept } = config;

  return useMemo((): TicketSlips => {
    if (feeds.status !== 'ready') return feeds;
    const slips = ticketSlips(feeds.ticket, feeds.slips, feeds.batches, { arbiterAutoAccept });
    return { status: 'ready', ticket: feeds.ticket, classDoc: feeds.classDoc ?? null, slips };
  }, [feeds, arbiterAutoAccept]);
}
