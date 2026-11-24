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

/** Everything that a ticket's results show. */
export interface TicketData {
  ticket: TicketDoc & { id: string };
  classDoc: ClassDoc & { id: string };
  slips: TicketSlip[]; // by seat number, with the readings of their current capture and their states
  batches: ReadingBatchDoc[]; // the ticket's batches, from all the captures
  states: Map<string, BoxState[]>; // by slip id
  diagnosis: Diagnosis;
  images: Map<string, SlipImagesDoc>; // by slip id; they arrive after the rest, and may be missing
  suggestions: Entry<SuggestionDoc>[]; // with their id, to change their state
}

/** The documents already loaded for a ticket. */
export interface TicketDocs {
  ticketId: string;
  ticket: TicketDoc;
  classDoc: ClassDoc;
  slips: readonly Entry<SlipDoc>[];
  batches: ReadingBatchDoc[];
  suggestions: Entry<SuggestionDoc>[];
}

/** The suggestions in `status` that point to a ticket error; those of a new error do not have an id yet. */
function classifications(suggestions: readonly Entry<SuggestionDoc>[], status: 'confirmed' | 'suggested'): Classification[] {
  return suggestions.flatMap(({ doc: { status: s, question, answer, misconceptionId } }) =>
    s === status && misconceptionId !== null ? [{ question, answer, misconceptionId }] : [],
  );
}

/**
 * The results from the documents, without reading anything. The states come from `ticketSlips` (displayStates with the
 * stored `exhaustedBoxes`: they do not depend on the viewer's recipe) and the diagnosis from `diagnose`, with the seat
 * numbers from 1 to `seatCount`, the ticket's moves, the confirmed suggestions as confirmed and the suggested ones with
 * an error id as suggested. The rejected ones and those of a new unconfirmed error do not go in.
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

/** A ticket's results without the slips' images. */
export type TicketResults = Omit<TicketData, 'images'>;

/**
 * The ticket's results, live, from Firestore or its cache: the subscriptions of the ticket pages (`useTicketFeeds`)
 * plus the suggestions, without the images. null while loading (also if the ticket does not exist: TicketLayout already
 * says so); 'failed' if something could not be read without which the diagnosis would come out wrong (the ticket, the
 * slips, the readings, the class or the suggestions). "Act" and the results use it.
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
    if (feeds.classDoc === null) return 'failed'; // without the class there is no number of students
    const { ticket, classDoc, slips, batches } = feeds;
    return buildTicketData({ ticketId, ticket, classDoc, slips, batches, suggestions: found }, { arbiterAutoAccept });
  }, [feeds, found, ticketId, arbiterAutoAccept]);
}

/** `useTicketResults` plus the slips' images, which are not awaited: what the results show. */
export function useTicketData(ticketId: string): TicketData | 'failed' | null {
  const { user } = useSession();
  const base = useTicketResults(ticketId);
  const images = useSlipImages(user?.uid ?? '', base === null || base === 'failed' ? [] : base.slips.map((s) => s.id));
  return useMemo(() => (base === null || base === 'failed' ? base : { ...base, images }), [base, images]);
}
