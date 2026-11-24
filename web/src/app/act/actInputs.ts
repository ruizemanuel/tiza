import type { ClassMessageInput, Diagnosis, GroupKey, MisconceptionText, NoteTemplateInput, PlanReteachInput, TicketContent } from '@tiza/shared';
import { translate } from '../../i18n/strings';
import { groupLabel } from '../results/groupLabel';

/*
 * The inputs of the "Act" tasks that can go to the cloud. They carry groups, counts and the text of the ticket: never
 * a seat number, a name or a student's history (spec §8). The names on the list still go to runTask as forbidden text.
 */

/** A group with a result: ready, that of a ticket error, or to look at closely. */
export type SettledKey = 'ready' | 'close_look' | `m:${string}`;

/** The groups with a result, in diagnosis order: without those still to read or review or those who did not submit. */
export function settledGroups(diagnosis: Diagnosis): { key: SettledKey; seats: number[] }[] {
  return diagnosis.groups.flatMap((g) => (g.key === 'to_review' || g.key === 'not_submitted' ? [] : [{ key: g.key, seats: g.seats }]));
}

/** The misconception of an `m:<id>` group, without its id; null in the others or if the ticket no longer has it. */
function misconceptionOf(ticket: TicketContent, key: GroupKey): MisconceptionText | null {
  const m = key.startsWith('m:') ? ticket.misconceptions.find((x) => `m:${x.id}` === key) : undefined;
  return m ? { name: m.name, explanation: m.explanation, hint: m.hint } : null;
}

/** The reteach plan: the prompts and, for each group with a result, its key, its size and its error. */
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

/** A group's note template: its kind, its error if it has one and how many questions the ticket has. */
export function noteTemplateInput(ticket: TicketContent, key: SettledKey): NoteTemplateInput {
  const groupKind = key === 'ready' || key === 'close_look' ? key : 'misconception';
  return { language: ticket.language, groupKind, misconception: misconceptionOf(ticket, key), total: ticket.questions.length };
}

/**
 * The message for the families: the topic, how many submitted out of the class's `seatCount` and each group with a
 * result, with its name in the class language (that of the message), its size and whether that name is that of a
 * mistake of its students (`mistake`, in the `m:<id>` groups): the model does not have to guess it from the name
 * (task 18, F1).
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
