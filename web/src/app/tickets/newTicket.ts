import { newTicketId } from '@tiza/shared';
import { saveTicket } from '../../data/repo';
import type { TicketDoc } from '../../data/schema';
import type { TicketDraft } from './draft';

/** Un número en [0, 1) de `crypto.getRandomValues`, para el id del ticket. */
function cryptoRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

/**
 * Guarda un ticket nuevo del curso `c`: el borrador, todavía sin aprobar, bajo un id nuevo de 8 caracteres (el del
 * QR), y devuelve el id. Lo usan "Nuevo ticket" y "Abrir el próximo ticket en el editor" del plan de refuerzo.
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
