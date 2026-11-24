import type { Diagnosis, NoteFacts, TicketContent } from '@tiza/shared';

/** A ticket with its diagnosis. */
export interface TicketDiagnosis {
  ticket: TicketContent;
  diagnosis: Diagnosis;
}

/** To compare error names across tickets: case-insensitive, with accents in a single form. */
function fold(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}

/**
 * The names of the errors that `seat` showed in the ticket, once each and in the ticket's order: those of the map or
 * confirmed and the suggested ones, as the diagnosis counts them to build the groups.
 */
function shownIn({ ticket, diagnosis }: TicketDiagnosis, seat: number): string[] {
  const ids = new Set(
    diagnosis.questions.flatMap((q) => q.misconceptions.filter((m) => m.seats.includes(seat) || m.suggestedSeats.includes(seat)).map((m) => m.id)),
  );
  return ticket.misconceptions.filter((m) => ids.has(m.id)).map((m) => m.name);
}

/**
 * What `seat`'s note says (spec §6.7): `correct` and `total` come from the current ticket; `shown`, the errors shown
 * now; `repeated`, those of `shown` that the same seat number showed in some earlier ticket of the class; `overcome`,
 * those shown before, that the current ticket also has and that were not shown now. The names are compared
 * case-insensitively, and come out as the current ticket writes them.
 */
export function noteFacts(current: TicketDiagnosis, previous: readonly TicketDiagnosis[], seat: number): NoteFacts {
  const correct = current.diagnosis.questions.filter((q) => q.correct.includes(seat)).length;
  const shown = shownIn(current, seat);
  const before = new Set(previous.flatMap((p) => shownIn(p, seat)).map(fold));
  const now = new Set(shown.map(fold));
  return {
    correct,
    total: current.ticket.questions.length,
    shown,
    repeated: shown.filter((name) => before.has(fold(name))),
    overcome: current.ticket.misconceptions.map((m) => m.name).filter((name) => before.has(fold(name)) && !now.has(fold(name))),
  };
}
