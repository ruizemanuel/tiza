import { LAYOUT_T1, renderPageSvg, type QrMatrixFn, type SlipContent } from '@tiza/shared';

/** Lo que /lab/print usa de `eval/sets/B/protocol.json` (lo escribe `scripts/make-set-b.mjs`). */
export interface SetBProtocol {
  ticketId: string;
  slips: { seat: number; instrument: string; style: string; boxes: { type: string; expected: string }[] }[];
}

const INSTRUMENTS: Record<string, string> = { lapiz: 'lápiz', lapicera: 'lapicera', marcador: 'marcador' };
const STYLES: Record<string, string> = { imprenta: 'imprenta', cursiva: 'cursiva', apurada: 'apurada', mano_no_dominante: 'mano no dominante' };
const TYPES: Record<string, string> =
  { integer: 'entero', fraction: 'fracción', decimal: 'decimal', percent: 'porcentaje', choice: 'opción', word: 'palabra' };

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
