import { LAYOUT_T1, renderPageSvg } from '@tiza/shared';
import type { QrMatrixFn, SlipContent } from '@tiza/shared';
import type { TicketDoc } from '../../data/schema';

/*
 * The slips of an approved ticket to print (spec §6.2): one per chosen seat number, with the stored name of that number
 * or only the number, with the questions or without them (when the teacher dictates them or writes them on the
 * board). The names are printed on this device: they do not leave from here.
 */

export interface PrintOptions {
  names: boolean;
  statements: boolean;
  /** The seat numbers, in the order they are printed. */
  seats: number[];
}

/** The dashes that separate a range: the keyboard's and the typographic ones that autocorrect adds (‐ ‑ ‒ – — −). */
const DASHES = new Set(['-', ...[0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2212].map((cp) => String.fromCodePoint(cp))]);
const NUMBER = /^[0-9]+$/;
const RANGE = /^([0-9]+)-([0-9]+)$/;
const OUT_OF_RANGE = /^out_of_range:(0|[1-9][0-9]*)$/;
const BAD_TOKEN = 'bad_token:';

/** The digits without leading zeros: this is how the number is written in a problem. */
function canonical(digits: string): string {
  return digits.replace(/^0+(?=[0-9])/, '');
}

/**
 * Which numbers to print, from a text such as `1-14` or `3,5,8`. Numbers and ranges are separated by commas,
 * semicolons or spaces; a range goes with a hyphen (with spaces around it or not) and reversed it is the same range
 * (`14-1` = `1-14`). The result has no repeated numbers and goes from lowest to highest, which is the printing order. A
 * text without any number (empty, only spaces or separators) is the whole class, from 1 to `seatCount`.
 *
 * Problems, in the order of the text and without repeating; the page translates them:
 * - `out_of_range:<n>`: the number is not in the class. For a range that overshoots, the inside part is included and
 *   the problem is the outside end.
 * - `bad_token:<text>`: it is neither a number nor a range; it carries the text as it was written.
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
      // Only the part inside the class: a huge range does not walk through the outside numbers.
      for (let seat = Math.max(Math.min(a, b), 1); seat <= Math.min(Math.max(a, b), seatCount); seat++) seats.add(seat);
    } else {
      problems.add(`${BAD_TOKEN}${token}`);
    }
  }
  return { seats: [...seats].sort((x, y) => x - y), problems: [...problems] };
}

export type SeatProblem = { kind: 'out_of_range'; seat: number } | { kind: 'bad_token'; text: string };

/** A parseSeatList problem, to show it; null if the text is not one. */
export function seatProblem(problem: string): SeatProblem | null {
  const out = OUT_OF_RANGE.exec(problem);
  if (out) return { kind: 'out_of_range', seat: Number(out[1]) };
  if (problem.startsWith(BAD_TOKEN) && problem.length > BAD_TOKEN.length) return { kind: 'bad_token', text: problem.slice(BAD_TOKEN.length) };
  return null;
}

/** The stored name of the number, or null: without a list, without a name or with a blank name. */
function storedName(names: Record<number, string> | null, seat: number): string | null {
  const name = names?.[seat];
  return name !== undefined && name.trim() !== '' ? name : null;
}

/**
 * One slip per number of `opts.seats`, in that order. The title is the ticket's topic and the language, the ticket's
 * (that of the "N.º" or "No." label). With names, each slip carries the stored name of its number (the slip already
 * prints the number separately), or none if that number has none; without names, none. Without statements, each
 * question is an empty string: the slip keeps its numbered boxes.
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

/** One A4 sheet for each `slipsPerPage` T1 slips, in order. Throws if a slip cannot be drawn. */
export function pageSvgs(slips: SlipContent[], qr: QrMatrixFn): string[] {
  const pages: string[] = [];
  for (let i = 0; i < slips.length; i += LAYOUT_T1.slipsPerPage) {
    pages.push(renderPageSvg(LAYOUT_T1, slips.slice(i, i + LAYOUT_T1.slipsPerPage), qr));
  }
  return pages;
}
