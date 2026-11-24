import { LAYOUT_T1, renderPageSvg, type QrMatrixFn, type SlipContent } from '@tiza/shared';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../demo/demoTicket';

/** What /lab/print uses from `eval/sets/B/protocol.json` (written by `scripts/make-set-b.mjs`). */
export interface SetBProtocol {
  ticketId: string;
  slips: { seat: number; instrument: string; style: string; boxes: { type: string; expected: string }[] }[];
}

/** What /lab/print uses from `eval/sets/D/protocol.json`, the one of the demo class. */
export interface DemoProtocol {
  slips: { seat: number; instrument: string; expectedGroup: string; boxes: { expected: string }[] }[];
}

/** A row of the demo class fill sheet. */
export interface DemoFillRow { seat: number; name: string; cells: string[]; instrument: string; group: string }

const INSTRUMENTS: Record<string, string> = { lapiz: 'pencil', lapicera: 'pen', marcador: 'marker' };
const STYLES: Record<string, string> = { imprenta: 'print', cursiva: 'cursive', apurada: 'hurried', mano_no_dominante: 'non-dominant hand' };
const TYPES: Record<string, string> =
  { integer: 'integer', fraction: 'fraction', decimal: 'decimal', percent: 'percent', choice: 'choice', word: 'word' };
const GROUPS: Record<string, string> =
  { ready: 'ready', close_look: 'close look', to_review: 'to review', not_submitted: 'not submitted' };

/**
 * The set B slips. The header carries, in the small class line, the instrument and the style; each line of prompts
 * says the type and what to write in that box. The prompts do not enter any image a model reads: the boxes view and
 * the crops leave them out.
 */
export function setBSlips(protocol: SetBProtocol): SlipContent[] {
  return protocol.slips.map((s) => ({
    ticketId: protocol.ticketId,
    seat: s.seat,
    title: 'Set B',
    className: `Instrument: ${INSTRUMENTS[s.instrument] ?? s.instrument} · Style: ${STYLES[s.style] ?? s.style}`,
    studentLabel: null,
    questions: s.boxes.map((b) => `${TYPES[b.type] ?? b.type}: ${b.expected === '' ? '(leave blank)' : b.expected}`),
    language: 'es',
  }));
}

/**
 * The demo class slips, one per student of the protocol: as the product would print them, with the ticket topic,
 * the class, the name and the prompts, in English. What to write in each one is said by the fill sheet.
 */
export function demoSlips(protocol: DemoProtocol): SlipContent[] {
  return protocol.slips.map((s) => ({
    ticketId: DEMO_TICKET_ID,
    seat: s.seat,
    title: DEMO_TICKET.topic,
    className: DEMO_CLASS.name,
    studentLabel: DEMO_CLASS.names[s.seat] ?? null,
    questions: DEMO_TICKET.questions.map((q) => q.prompt),
    language: DEMO_CLASS.language,
  }));
}

/** The fill sheet: what to write in each box of each slip, with what, and in which group it has to end up. */
export function demoFillRows(protocol: DemoProtocol): DemoFillRow[] {
  return protocol.slips.map((s) => ({
    seat: s.seat,
    name: DEMO_CLASS.names[s.seat] ?? '',
    cells: s.boxes.map((b) => (b.expected === '' ? '(blank)' : b.expected)),
    instrument: INSTRUMENTS[s.instrument] ?? s.instrument,
    group: GROUPS[s.expectedGroup] ?? s.expectedGroup.replace(/^m:/, ''),
  }));
}

/** One sheet per `slipsPerPage` slips, in order; throws if a QR payload comes out malformed. */
export function slipPages(slips: SlipContent[], qr: QrMatrixFn): string[] {
  const pages: string[] = [];
  for (let i = 0; i < slips.length; i += LAYOUT_T1.slipsPerPage) {
    pages.push(renderPageSvg(LAYOUT_T1, slips.slice(i, i + LAYOUT_T1.slipsPerPage), qr));
  }
  return pages;
}
