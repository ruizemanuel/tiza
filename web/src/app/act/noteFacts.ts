import type { Diagnosis, NoteFacts, TicketContent } from '@tiza/shared';

/** Un ticket con su diagnóstico. */
export interface TicketDiagnosis {
  ticket: TicketContent;
  diagnosis: Diagnosis;
}

/** Para comparar nombres de errores entre tickets: sin mayúsculas, con los acentos de una sola forma. */
function fold(name: string): string {
  return name.trim().normalize('NFC').toLowerCase();
}

/**
 * Los nombres de los errores que `seat` mostró en el ticket, una vez cada uno y en el orden del ticket: los del mapa o
 * confirmados y los sugeridos, como los cuenta el diagnóstico para armar los grupos.
 */
function shownIn({ ticket, diagnosis }: TicketDiagnosis, seat: number): string[] {
  const ids = new Set(
    diagnosis.questions.flatMap((q) => q.misconceptions.filter((m) => m.seats.includes(seat) || m.suggestedSeats.includes(seat)).map((m) => m.id)),
  );
  return ticket.misconceptions.filter((m) => ids.has(m.id)).map((m) => m.name);
}

/**
 * Lo que dice la nota de `seat` (spec §6.7): `correct` y `total` salen del ticket actual; `shown`, los errores que
 * mostró ahora; `repeated`, los de `shown` que el mismo número de lista mostró en algún ticket anterior del curso;
 * `overcome`, los que mostró antes, que el ticket actual también tiene y que ahora no mostró. Los nombres se comparan
 * sin distinguir mayúsculas, y salen como los escribe el ticket actual.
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
