import { matchesKey, normalizeAnswer } from '@tiza/shared';
import type { ClassifyErrorsInput, ClassifyErrorsOutput, Diagnosis, Misconception, TicketContent } from '@tiza/shared';
import { forbiddenMatcher } from '../../ai/runTask';
import type { SuggestionDoc } from '../../data/schema';

/*
 * What goes to the cloud to classify the answers that the ticket did not foresee (`classify_errors`), and what is saved
 * of what comes back. The input never carries seat numbers or names; what is saved never points to an id that is not
 * the ticket's.
 */

/**
 * The unclassified answers of each question, in `diagnose` order, without those that do not normalize to a value of the
 * type (a teacher's text, like "3 cm": classifyAnswer would never classify them) and without those that already have a
 * suggestion in any state. An answer counts as the same as another if they match under the question's equivalence, as
 * in classifyAnswer: what is suggested for one holds for the other. Only the questions with some answer go, and the
 * ticket's errors without their hint. Without answers, null.
 */
export function buildClassifyInput(ticket: TicketContent, diagnosis: Diagnosis, existing: readonly SuggestionDoc[]): ClassifyErrorsInput | null {
  const questions = ticket.questions.flatMap((q) => {
    const options = { acceptEquivalentFractions: q.acceptEquivalentFractions };
    const taken = existing.filter((s) => s.question === q.n).map((s) => s.answer);
    const answers: string[] = [];
    for (const { answer } of diagnosis.questions.find((d) => d.n === q.n)?.unclassified ?? []) {
      if (normalizeAnswer(q.type, answer).kind !== 'value') continue;
      if ([...taken, ...answers].some((other) => matchesKey(q.type, answer, other, options))) continue;
      answers.push(answer);
    }
    return answers.length > 0 ? [{ n: q.n, prompt: q.prompt, type: q.type, key: q.key, answers }] : [];
  });
  if (questions.length === 0) return null;
  const misconceptions = ticket.misconceptions.map(({ id, name, explanation }) => ({ id, name, explanation }));
  return { language: ticket.language, questions, misconceptions };
}

/**
 * The input without the answers that contain a name from the list, with the same rule with which runTask rejects a
 * call (`forbiddenMatcher`): those stay unclassified, instead of none going out. A question left without answers does
 * not go; with none at all, null.
 */
export function withoutNames(input: ClassifyErrorsInput | null, names: readonly string[]): ClassifyErrorsInput | null {
  if (input === null) return null;
  const named = forbiddenMatcher(names);
  const questions = input.questions.flatMap((q) => {
    const answers = q.answers.filter((answer) => !named(answer));
    return answers.length > 0 ? [{ ...q, answers }] : [];
  });
  return questions.length > 0 ? { ...input, questions } : null;
}

/** The new error with its texts trimmed, or null if any is empty (a ticket would not accept it). */
function cleanMisconception(m: Omit<Misconception, 'id'> | null): Omit<Misconception, 'id'> | null {
  if (m === null) return null;
  const [name, explanation, hint] = [m.name.trim(), m.explanation.trim(), m.hint.trim()];
  return name && explanation && hint ? { name, explanation, hint } : null;
}

/**
 * The suggestions saved from the model's answer, in its order. A (question, answer) pair that was not in `input`,
 * exactly, or that already had its suggestion earlier in the list, is discarded. A `misconceptionId` that is not the
 * ticket's counts as null; with one that is, the new error is not saved. Without a ticket id or a new error with its
 * three texts, it is discarded.
 */
export function suggestionDocs(
  ticketId: string,
  ticket: TicketContent,
  input: ClassifyErrorsInput,
  output: ClassifyErrorsOutput,
  model: string,
): SuggestionDoc[] {
  const ids = new Set(ticket.misconceptions.map((m) => m.id));
  const pair = (question: number, answer: string) => JSON.stringify([question, answer]);
  const open = new Set(input.questions.flatMap((q) => q.answers.map((answer) => pair(q.n, answer))));
  const docs: SuggestionDoc[] = [];
  for (const { question, answer, misconceptionId: id, newMisconception } of output.items) {
    if (!open.has(pair(question, answer))) continue;
    const misconceptionId = id !== null && ids.has(id) ? id : null;
    const fresh = misconceptionId === null ? cleanMisconception(newMisconception) : null;
    if (misconceptionId === null && fresh === null) continue;
    open.delete(pair(question, answer));
    docs.push({ ticketId, question, answer, misconceptionId, newMisconception: fresh, status: 'suggested', source: 'IN_CLOUD', model });
  }
  return docs;
}
