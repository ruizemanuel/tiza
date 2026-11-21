import type { AnswerType, BoxState, ConsensusPolicy, Reading } from '@tiza/shared';
import type { Entry } from '../data/repo';
import type { ReadingBatchDoc, SlipDoc, TicketDoc } from '../data/schema';
import { displayStates } from './boxStates';
import { queueSlip } from './store';

/** Una tira del ticket con las lecturas de su captura vigente y el estado de cada casillero. */
export interface TicketSlip {
  id: string;
  doc: SlipDoc;
  types: AnswerType[]; // el casillero i es la pregunta i + 1
  readings: (Reading & { box: number })[];
  states: BoxState[];
}

/**
 * Los estados de las tiras, a partir de los documentos solos: las lecturas de la captura vigente de cada una y
 * `displayStates` con el `exhaustedBoxes` guardado, así todos los equipos ven lo mismo, tengan o no una receta. Los usan
 * las pantallas (useTicketSlips, useTicketData) y la retención de imágenes: una tira se programa para borrar solo con
 * los mismos estados que muestran las pantallas.
 */
export function ticketSlips(ticket: TicketDoc, slips: readonly Entry<SlipDoc>[], batches: readonly ReadingBatchDoc[], policy: ConsensusPolicy): TicketSlip[] {
  return slips.map((entry): TicketSlip => {
    const q = queueSlip(entry.id, entry.doc, ticket, batches);
    return { id: entry.id, doc: entry.doc, types: q.types, readings: q.readings, states: displayStates(entry.doc, q.readings, q.types, policy) };
  });
}
