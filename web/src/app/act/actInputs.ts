import type { ClassMessageInput, Diagnosis, GroupKey, MisconceptionText, NoteTemplateInput, PlanReteachInput, TicketContent } from '@tiza/shared';
import { translate } from '../../i18n/strings';
import { groupLabel } from '../results/groupLabel';

/*
 * Las entradas de las tareas de "Actuar" que pueden ir a la nube. Llevan grupos, conteos y el texto del ticket: nunca
 * un número de lista, un nombre ni el historial de un alumno (spec §8). Los nombres de la lista igual van a runTask
 * como texto prohibido.
 */

/** Un grupo con un resultado: listos, el de un error del ticket o para mirar de cerca. */
export type SettledKey = 'ready' | 'close_look' | `m:${string}`;

/** Los grupos con un resultado, en el orden del diagnóstico: sin los que falta leer o revisar ni los que no entregaron. */
export function settledGroups(diagnosis: Diagnosis): { key: SettledKey; seats: number[] }[] {
  return diagnosis.groups.flatMap((g) => (g.key === 'to_review' || g.key === 'not_submitted' ? [] : [{ key: g.key, seats: g.seats }]));
}

/** El error conceptual de un grupo `m:<id>`, sin su id; null en los demás o si el ticket ya no lo tiene. */
function misconceptionOf(ticket: TicketContent, key: GroupKey): MisconceptionText | null {
  const m = key.startsWith('m:') ? ticket.misconceptions.find((x) => `m:${x.id}` === key) : undefined;
  return m ? { name: m.name, explanation: m.explanation, hint: m.hint } : null;
}

/** El plan de refuerzo: los enunciados y, de cada grupo con resultado, su clave, su tamaño y su error. */
export function planReteachInput(ticket: TicketContent, diagnosis: Diagnosis, includeNextTicket: boolean): PlanReteachInput {
  return {
    language: ticket.language,
    topic: ticket.topic,
    grade: ticket.grade,
    questions: ticket.questions.map((q) => ({ n: q.n, prompt: q.prompt })),
    groups: settledGroups(diagnosis).map((g) => ({ key: g.key, size: g.seats.length, misconception: misconceptionOf(ticket, g.key) })),
    includeNextTicket,
  };
}

/** La plantilla de nota de un grupo: su clase, su error si tiene uno y cuántas preguntas tiene el ticket. */
export function noteTemplateInput(ticket: TicketContent, key: SettledKey): NoteTemplateInput {
  const groupKind = key === 'ready' || key === 'close_look' ? key : 'misconception';
  return { language: ticket.language, groupKind, misconception: misconceptionOf(ticket, key), total: ticket.questions.length };
}

/**
 * El mensaje para las familias: el tema, cuántos entregaron de los `seatCount` del curso y cada grupo con resultado,
 * con su nombre en el idioma del curso (el del mensaje), su tamaño y si ese nombre es el de un error de sus alumnos
 * (`mistake`, en los grupos `m:<id>`): el modelo no tiene que adivinarlo por el nombre (tarea 18, F1).
 */
export function classMessageInput(ticket: TicketContent, diagnosis: Diagnosis, seatCount: number): ClassMessageInput {
  const inClassLanguage = (key: Parameters<typeof translate>[1]) => translate(ticket.language, key);
  return {
    language: ticket.language,
    topic: ticket.topic,
    submitted: diagnosis.submitted.length,
    total: seatCount,
    groups: settledGroups(diagnosis).map((g) => ({ label: groupLabel(g.key, ticket, inClassLanguage), size: g.seats.length, mistake: g.key.startsWith('m:') })),
  };
}
