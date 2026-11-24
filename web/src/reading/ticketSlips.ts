import type { AnswerType, BoxState, ConsensusPolicy, Reading } from '@tiza/shared';
import type { Entry } from '../data/repo';
import type { ReadingBatchDoc, SlipDoc, TicketDoc } from '../data/schema';
import { displayStates } from './boxStates';
import { queueSlip } from './store';

/** A slip of the ticket with the readings of its current capture and the state of each box. */
export interface TicketSlip {
  id: string;
  doc: SlipDoc;
  types: AnswerType[]; // box i is question i + 1
  readings: (Reading & { box: number })[];
  states: BoxState[];
}

/**
 * The states of the slips, from the documents alone: the readings of each one's current capture and `displayStates`
 * with the saved `exhaustedBoxes`, so all devices see the same, whether or not they have a recipe. The screens
 * (useTicketSlips, useTicketData) and image retention use them: a slip is scheduled for deletion only with the
 * same states the screens show.
 */
export function ticketSlips(ticket: TicketDoc, slips: readonly Entry<SlipDoc>[], batches: readonly ReadingBatchDoc[], policy: ConsensusPolicy): TicketSlip[] {
  return slips.map((entry): TicketSlip => {
    const q = queueSlip(entry.id, entry.doc, ticket, batches);
    return { id: entry.id, doc: entry.doc, types: q.types, readings: q.readings, states: displayStates(entry.doc, q.readings, q.types, policy) };
  });
}
