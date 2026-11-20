import { LAYOUT_T1, renderPageSvg } from '@tiza/shared';
import type { QrMatrixFn, SlipContent } from '@tiza/shared';
import type { TicketDoc } from '../../data/schema';

/*
 * Las tiras de un ticket aprobado para imprimir (spec §6.2): una por número de lista elegido, con el nombre guardado
 * de ese número o solo el número, con los enunciados o sin ellos (cuando el docente los dicta o los escribe en el
 * pizarrón). Los nombres se imprimen en este equipo: no salen de acá.
 */

export interface PrintOptions {
  names: boolean;
  statements: boolean;
  /** Los números de lista, en el orden en que se imprimen. */
  seats: number[];
}

/** Los guiones que separan un rango: el del teclado y los tipográficos que ponen los correctores (‐ ‑ ‒ – — −). */
const DASHES = new Set(['-', ...[0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2212].map((cp) => String.fromCodePoint(cp))]);
const NUMBER = /^[0-9]+$/;
const RANGE = /^([0-9]+)-([0-9]+)$/;
const OUT_OF_RANGE = /^out_of_range:(0|[1-9][0-9]*)$/;
const BAD_TOKEN = 'bad_token:';

/** Los dígitos sin ceros a la izquierda: así se escribe el número en un problema. */
function canonical(digits: string): string {
  return digits.replace(/^0+(?=[0-9])/, '');
}

/**
 * Qué números imprimir, de un texto como `1-14` o `3,5,8`. Los números y los rangos se separan con comas, punto y
 * coma o espacios; un rango va con guion (con espacios alrededor o no) y al revés es el mismo rango (`14-1` = `1-14`).
 * El resultado no repite números y va de menor a mayor, que es el orden de impresión. Un texto sin ningún número
 * (vacío, solo espacios o separadores) es todo el curso, de 1 a `seatCount`.
 *
 * Problemas, en el orden del texto y sin repetir; la página los traduce:
 * - `out_of_range:<n>`: el número no está en el curso. De un rango que se pasa, entra la parte de adentro y el
 *   problema es el extremo de afuera.
 * - `bad_token:<texto>`: no es un número ni un rango; lleva el texto como se escribió.
 */
export function parseSeatList(text: string, seatCount: number): { seats: number[]; problems: string[] } {
  const dashed = Array.from(text, (ch) => (DASHES.has(ch) ? '-' : ch)).join('').replace(/\s*-\s*/g, '-');
  const tokens = dashed.split(/[\s,;]+/).filter((token) => token !== '');
  if (tokens.length === 0) return { seats: Array.from({ length: seatCount }, (_, i) => i + 1), problems: [] };

  const seats = new Set<number>();
  const problems = new Set<string>();
  const inside = (n: number) => n >= 1 && n <= seatCount;
  for (const token of tokens) {
    const range = RANGE.exec(token);
    if (NUMBER.test(token)) {
      const n = Number(token);
      if (inside(n)) seats.add(n);
      else problems.add(`out_of_range:${canonical(token)}`);
    } else if (range) {
      const [a, b] = [Number(range[1]), Number(range[2])];
      if (!inside(a)) problems.add(`out_of_range:${canonical(range[1])}`);
      if (!inside(b)) problems.add(`out_of_range:${canonical(range[2])}`);
      // Solo la parte de adentro del curso: un rango enorme no recorre los números de afuera.
      for (let seat = Math.max(Math.min(a, b), 1); seat <= Math.min(Math.max(a, b), seatCount); seat++) seats.add(seat);
    } else {
      problems.add(`${BAD_TOKEN}${token}`);
    }
  }
  return { seats: [...seats].sort((x, y) => x - y), problems: [...problems] };
}

export type SeatProblem = { kind: 'out_of_range'; seat: number } | { kind: 'bad_token'; text: string };

/** Un problema de parseSeatList, para mostrarlo; null si el texto no es uno. */
export function seatProblem(problem: string): SeatProblem | null {
  const out = OUT_OF_RANGE.exec(problem);
  if (out) return { kind: 'out_of_range', seat: Number(out[1]) };
  if (problem.startsWith(BAD_TOKEN) && problem.length > BAD_TOKEN.length) return { kind: 'bad_token', text: problem.slice(BAD_TOKEN.length) };
  return null;
}

/** El nombre guardado del número, o null: sin lista, sin nombre o con un nombre en blanco. */
function storedName(names: Record<number, string> | null, seat: number): string | null {
  const name = names?.[seat];
  return name !== undefined && name.trim() !== '' ? name : null;
}

/**
 * Una tira por número de `opts.seats`, en ese orden. El título es el tema del ticket y el idioma, el del ticket (el de
 * la etiqueta "N.º" o "No."). Con nombres, cada tira lleva el nombre guardado de su número (la tira ya imprime el
 * número aparte), o ninguno si ese número no tiene; sin nombres, ninguna. Sin enunciados, cada pregunta es una cadena
 * vacía: la tira conserva sus casilleros numerados.
 */
export function slipsForTicket(
  ticket: TicketDoc & { id: string },
  className: string,
  names: Record<number, string> | null,
  opts: PrintOptions,
): SlipContent[] {
  const questions = ticket.questions.map((q) => (opts.statements ? q.prompt : ''));
  return opts.seats.map((seat) => ({
    ticketId: ticket.id,
    seat,
    title: ticket.topic,
    className,
    studentLabel: opts.names ? storedName(names, seat) : null,
    questions: [...questions],
    language: ticket.language,
  }));
}

/** Una hoja A4 por cada `slipsPerPage` tiras de T1, en orden. Lanza si una tira no se puede dibujar. */
export function pageSvgs(slips: SlipContent[], qr: QrMatrixFn): string[] {
  const pages: string[] = [];
  for (let i = 0; i < slips.length; i += LAYOUT_T1.slipsPerPage) {
    pages.push(renderPageSvg(LAYOUT_T1, slips.slice(i, i + LAYOUT_T1.slipsPerPage), qr));
  }
  return pages;
}
