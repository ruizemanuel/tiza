import { useEffect, useMemo, useState } from 'react';
import type { AnswerType, BoxState, Reading } from '@tiza/shared';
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

type Feed<T> = { key: string; value: T | 'failed' } | null;

/** Lo leído vale solo para la clave con que se pidió: al cambiar de ticket o de usuario, se espera la primera lectura. */
function current<T>(feed: Feed<T>, key: string): T | 'failed' | undefined {
  return feed && feed.key === key ? feed.value : undefined;
}

/**
 * El ticket, sus tiras y sus lotes de lecturas, de Firestore o, sin conexión, de su caché. Los estados salen de
 * `displayStates` con el `exhaustedBoxes` guardado, así todos los equipos ven lo mismo. El curso trae la lista
 * cifrada de nombres; si no está o no se puede leer, la página sigue, solo con números.
 */
export function useTicketSlips(uid: string, ticketId: string): TicketSlips {
  const { config } = useSession();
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
  const { arbiterAutoAccept } = config;

  return useMemo((): TicketSlips => {
    if (t === 'failed' || s === 'failed' || b === 'failed') return { status: 'failed' };
    if (t === undefined || s === undefined || b === undefined) return { status: 'loading' };
    if (t === null) return { status: 'missing' };
    const classDoc = (c && c !== 'failed' && c.find((entry) => entry.id === t.classId)?.doc) || null;
    const list = s.map((entry): TicketSlip => {
      const q = queueSlip(entry.id, entry.doc, t, b);
      return { id: entry.id, doc: entry.doc, types: q.types, readings: q.readings, states: displayStates(entry.doc, q.readings, q.types, { arbiterAutoAccept }) };
    });
    return { status: 'ready', ticket: t, classDoc, slips: list };
  }, [t, s, b, c, arbiterAutoAccept]);
}
