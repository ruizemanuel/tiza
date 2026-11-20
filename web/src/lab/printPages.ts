import { LAYOUT_T1, renderPageSvg, type QrMatrixFn, type SlipContent } from '@tiza/shared';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../demo/demoTicket';

/** Lo que /lab/print usa de `eval/sets/B/protocol.json` (lo escribe `scripts/make-set-b.mjs`). */
export interface SetBProtocol {
  ticketId: string;
  slips: { seat: number; instrument: string; style: string; boxes: { type: string; expected: string }[] }[];
}

/** Lo que /lab/print usa de `eval/sets/D/protocol.json`, el de la clase demo. */
export interface DemoProtocol {
  slips: { seat: number; instrument: string; expectedGroup: string; boxes: { expected: string }[] }[];
}

/** Una fila de la hoja de llenado de la clase demo, con los textos en español. */
export interface DemoFillRow { seat: number; name: string; cells: string[]; instrument: string; group: string }

const INSTRUMENTS: Record<string, string> = { lapiz: 'lápiz', lapicera: 'lapicera', marcador: 'marcador' };
const STYLES: Record<string, string> = { imprenta: 'imprenta', cursiva: 'cursiva', apurada: 'apurada', mano_no_dominante: 'mano no dominante' };
const TYPES: Record<string, string> =
  { integer: 'entero', fraction: 'fracción', decimal: 'decimal', percent: 'porcentaje', choice: 'opción', word: 'palabra' };
const GROUPS: Record<string, string> =
  { ready: 'listo', close_look: 'mirar de cerca', to_review: 'a revisar', not_submitted: 'no entrega' };

/**
 * Las tiras del conjunto B. El encabezado lleva, en la línea chica del curso, el instrumento y el estilo; cada línea
 * de enunciados dice el tipo y qué escribir en ese casillero. Los enunciados no entran en ninguna imagen que lee un
 * modelo: la vista de casilleros y los recortes los dejan afuera.
 */
export function setBSlips(protocol: SetBProtocol): SlipContent[] {
  return protocol.slips.map((s) => ({
    ticketId: protocol.ticketId,
    seat: s.seat,
    title: 'Conjunto B',
    className: `Instrumento: ${INSTRUMENTS[s.instrument] ?? s.instrument} · Estilo: ${STYLES[s.style] ?? s.style}`,
    studentLabel: null,
    questions: s.boxes.map((b) => `${TYPES[b.type] ?? b.type}: ${b.expected === '' ? '(dejar en blanco)' : b.expected}`),
    language: 'es',
  }));
}

/**
 * Las tiras de la clase demo, una por alumno del protocolo: como las imprimiría el producto, con el tema del ticket,
 * el curso, el nombre y los enunciados, en inglés. Qué escribir en cada una lo dice la hoja de llenado.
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

/** La hoja de llenado: qué escribir en cada casillero de cada tira, con qué, y en qué grupo tiene que quedar. */
export function demoFillRows(protocol: DemoProtocol): DemoFillRow[] {
  return protocol.slips.map((s) => ({
    seat: s.seat,
    name: DEMO_CLASS.names[s.seat] ?? '',
    cells: s.boxes.map((b) => (b.expected === '' ? '(en blanco)' : b.expected)),
    instrument: INSTRUMENTS[s.instrument] ?? s.instrument,
    group: GROUPS[s.expectedGroup] ?? s.expectedGroup.replace(/^m:/, ''),
  }));
}

/** Una hoja por cada `slipsPerPage` tiras, en orden; lanza si una carga de QR sale fuera de formato. */
export function slipPages(slips: SlipContent[], qr: QrMatrixFn): string[] {
  const pages: string[] = [];
  for (let i = 0; i < slips.length; i += LAYOUT_T1.slipsPerPage) {
    pages.push(renderPageSvg(LAYOUT_T1, slips.slice(i, i + LAYOUT_T1.slipsPerPage), qr));
  }
  return pages;
}
