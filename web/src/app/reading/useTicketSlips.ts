import { useEffect, useMemo, useState } from 'react';
import type { AnswerType, BoxState, ConsensusPolicy, Reading } from '@tiza/shared';
import { subscribeClasses, subscribeReadings, subscribeSlips, subscribeTicket } from '../../data/repo';
import type { Entry, SlipEntry } from '../../data/repo';
import type { ClassDoc, ReadingBatchDoc, SlipDoc, TicketDoc } from '../../data/schema';
import { displayStates } from '../../reading/boxStates';
import { queueSlip } from '../../reading/store';
import { useSession } from '../session';

/** Una tira del ticket con las lecturas de su captura vigente y el estado de cada casillero. */
export interface TicketSlip {
  id: string;
  doc: SlipDoc;
  types: AnswerType[]; // el casillero i es la pregunta i + 1
  readings: (Reading & { box: number })[];
  states: BoxState[];
}

export type TicketSlips =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'missing' } // el ticket no existe: TicketLayout ya lo dice
  | { status: 'ready'; ticket: TicketDoc; classDoc: ClassDoc | null; slips: TicketSlip[] };

/**
 * Los documentos de un ticket tal como llegan. `batches` trae los lotes de todas las capturas. `classDoc` es
 * `undefined` mientras se lee la lista de cursos, y null si no se pudo leer o el curso no está.
 */
export type TicketFeeds =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'missing' }
  | { status: 'ready'; ticket: TicketDoc; classDoc: ClassDoc | null | undefined; slips: SlipEntry[]; batches: ReadingBatchDoc[] };

/** Una suscripción, con la clave con que se pidió. */
export type Feed<T> = { key: string; value: T | 'failed' } | null;

/** Lo leído vale solo para la clave con que se pidió: al cambiar de ticket o de usuario, se espera la primera lectura. */
export function current<T>(feed: Feed<T>, key: string): T | 'failed' | undefined {
  return feed && feed.key === key ? feed.value : undefined;
}

/**
 * Los estados de las tiras para las pantallas: las lecturas de la captura vigente de cada una y `displayStates` con el
 * `exhaustedBoxes` guardado, así todos los equipos ven lo mismo, tengan o no una receta.
 */
export function ticketSlips(ticket: TicketDoc, slips: readonly Entry<SlipDoc>[], batches: readonly ReadingBatchDoc[], policy: ConsensusPolicy): TicketSlip[] {
  return slips.map((entry): TicketSlip => {
    const q = queueSlip(entry.id, entry.doc, ticket, batches);
    return { id: entry.id, doc: entry.doc, types: q.types, readings: q.readings, states: displayStates(entry.doc, q.readings, q.types, policy) };
  });
}

/** El ticket, sus tiras, sus lotes de lecturas y el curso, de Firestore o, sin conexión, de su caché. */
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
 * El ticket, sus tiras y el estado de cada casillero (`ticketSlips`). El curso trae la lista cifrada de nombres; si no
 * está, no se puede leer o todavía no llegó, la página sigue, solo con números.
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
