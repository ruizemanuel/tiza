import { newTicketId } from '@tiza/shared';
import { saveTicket } from '../../data/repo';
import type { TicketDoc } from '../../data/schema';
import type { TicketDraft } from './draft';

/** A number in [0, 1) from `crypto.getRandomValues`, for the ticket id. */
function cryptoRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

/**
 * Saves a new ticket of the class `c`: the draft, not yet approved, under a new 8-character id (the QR's), and returns
 * the id. "New ticket" and the reteach plan's "Open the next ticket in the editor" use it.
 */
export async function saveDraftTicket(uid: string, draft: TicketDraft, c: { id: string; demo: boolean }, generatedBy: TicketDoc['generatedBy']): Promise<string> {
  const ticketId = newTicketId(cryptoRandom);
  await saveTicket(uid, ticketId, {
    ...draft,
    classId: c.id,
    status: 'draft',
    layoutId: 'T1',
    createdAt: Date.now(),
    approvedAt: null,
    generatedBy,
    groupOverrides: {},
    demo: c.demo,
  });
  return ticketId;
}
