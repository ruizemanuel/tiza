import { useEffect, useMemo, useState } from 'react';
import { diagnose } from '@tiza/shared';
import type { BoxState, Classification, ConsensusPolicy, Diagnosis } from '@tiza/shared';
import { subscribeSuggestions } from '../../data/repo';
import type { Entry } from '../../data/repo';
import type { ClassDoc, ReadingBatchDoc, SlipDoc, SlipImagesDoc, SuggestionDoc, TicketDoc } from '../../data/schema';
import { useSlipImages } from '../reading/useSlipImages';
import { ticketSlips } from '../../reading/ticketSlips';
import type { TicketSlip } from '../../reading/ticketSlips';
import { current, useTicketFeeds } from '../reading/useTicketSlips';
import type { Feed } from '../reading/useTicketSlips';
import { useSession } from '../session';

/** Todo lo que muestran los resultados de un ticket. */
export interface TicketData {
  ticket: TicketDoc & { id: string };
  classDoc: ClassDoc & { id: string };
  slips: TicketSlip[]; // por número de lista, con las lecturas de su captura vigente y sus estados
  batches: ReadingBatchDoc[]; // los lotes del ticket, de todas las capturas
  states: Map<string, BoxState[]>; // por id de tira
  diagnosis: Diagnosis;
  images: Map<string, SlipImagesDoc>; // por id de tira; llegan después del resto, y pueden faltar
  suggestions: Entry<SuggestionDoc>[]; // con su id, para cambiarles el estado
}

/** Los documentos ya leídos de un ticket. */
export interface TicketDocs {
  ticketId: string;
  ticket: TicketDoc;
  classDoc: ClassDoc;
  slips: readonly Entry<SlipDoc>[];
  batches: ReadingBatchDoc[];
  suggestions: Entry<SuggestionDoc>[];
}

/** Las sugerencias en `status` que apuntan a un error del ticket; las de un error nuevo todavía no tienen id. */
function classifications(suggestions: readonly Entry<SuggestionDoc>[], status: 'confirmed' | 'suggested'): Classification[] {
  return suggestions.flatMap(({ doc: { status: s, question, answer, misconceptionId } }) =>
    s === status && misconceptionId !== null ? [{ question, answer, misconceptionId }] : [],
  );
}

/**
 * Los resultados a partir de los documentos, sin leer nada. Los estados salen de `ticketSlips` (displayStates con el
 * `exhaustedBoxes` guardado: no dependen de la receta de quien mira) y el diagnóstico, de `diagnose`, con los números
 * de lista de 1 a `seatCount`, los traslados del ticket, las sugerencias confirmadas como confirmadas y las sugeridas
 * con id de error como sugeridas. Las rechazadas y las de un error nuevo sin confirmar no entran.
 */
export function buildTicketData(docs: TicketDocs, policy: ConsensusPolicy): Omit<TicketData, 'images'> {
  const { ticketId, ticket, classDoc, batches, suggestions } = docs;
  const slips = ticketSlips(ticket, docs.slips, batches, policy);
  const seats = Array.from({ length: classDoc.seatCount }, (_, i) => i + 1);
  const diagnosis = diagnose(
    ticket,
    seats,
    slips.map((s) => ({ seat: s.doc.seat, boxes: s.states })),
    classifications(suggestions, 'confirmed'),
    classifications(suggestions, 'suggested'),
    ticket.groupOverrides,
  );
  return {
    ticket: { ...ticket, id: ticketId },
    classDoc: { ...classDoc, id: ticket.classId },
    slips,
    batches,
    states: new Map(slips.map((s) => [s.id, s.states])),
    diagnosis,
    suggestions,
  };
}

/** Los resultados de un ticket sin las imágenes de las tiras. */
export type TicketResults = Omit<TicketData, 'images'>;

/**
 * Los resultados del ticket, en vivo, de Firestore o de su caché: las suscripciones de las páginas de ticket
 * (`useTicketFeeds`) más las sugerencias, sin las imágenes. null mientras carga (también si el ticket no existe:
 * TicketLayout ya lo dice); 'failed' si no se pudo leer algo sin lo cual el diagnóstico saldría mal (el ticket, las
 * tiras, las lecturas, el curso o las sugerencias). Lo usan "Actuar" y los resultados.
 */
export function useTicketResults(ticketId: string): TicketResults | 'failed' | null {
  const { user, config } = useSession();
  const uid = user?.uid ?? '';
  const key = `${uid}/${ticketId}`;
  const feeds = useTicketFeeds(uid, ticketId);
  const [suggestions, setSuggestions] = useState<Feed<Entry<SuggestionDoc>[]>>(null);

  useEffect(() => {
    const k = `${uid}/${ticketId}`;
    return subscribeSuggestions(
      uid,
      ticketId,
      (list) => setSuggestions({ key: k, value: list }),
      () => setSuggestions({ key: k, value: 'failed' }),
    );
  }, [uid, ticketId]);

  const found = current(suggestions, key);
  const { arbiterAutoAccept } = config;

  return useMemo(() => {
    if (feeds.status === 'failed' || found === 'failed') return 'failed';
    if (feeds.status !== 'ready' || found === undefined || feeds.classDoc === undefined) return null;
    if (feeds.classDoc === null) return 'failed'; // sin el curso no hay número de alumnos
    const { ticket, classDoc, slips, batches } = feeds;
    return buildTicketData({ ticketId, ticket, classDoc, slips, batches, suggestions: found }, { arbiterAutoAccept });
  }, [feeds, found, ticketId, arbiterAutoAccept]);
}

/** `useTicketResults` más las imágenes de las tiras, que no se esperan: lo que muestran los resultados. */
export function useTicketData(ticketId: string): TicketData | 'failed' | null {
  const { user } = useSession();
  const base = useTicketResults(ticketId);
  const images = useSlipImages(user?.uid ?? '', base === null || base === 'failed' ? [] : base.slips.map((s) => s.id));
  return useMemo(() => (base === null || base === 'failed' ? base : { ...base, images }), [base, images]);
}
