import { matchesKey, normalizeAnswer } from '@tiza/shared';
import type { ClassifyErrorsInput, ClassifyErrorsOutput, Diagnosis, Misconception, TicketContent } from '@tiza/shared';
import { forbiddenMatcher } from '../../ai/runTask';
import type { SuggestionDoc } from '../../data/schema';

/*
 * Lo que va a la nube para clasificar las respuestas que el ticket no previó (`classify_errors`), y lo que se guarda de
 * lo que vuelve. La entrada nunca lleva números de lista ni nombres; lo guardado nunca apunta a un id que no sea del
 * ticket.
 */

/**
 * Las respuestas sin clasificar de cada pregunta, en el orden de `diagnose`, sin las que no normalizan a un valor del
 * tipo (un texto del docente, como "3 cm": classifyAnswer nunca las clasificaría) y sin las que ya tienen una
 * sugerencia en cualquier estado. Una respuesta cuenta como la misma que otra si coinciden con la equivalencia de la
 * pregunta, como en classifyAnswer: lo que se sugiera para una vale para la otra. Solo van las preguntas con alguna
 * respuesta, y los errores del ticket sin su pista. Sin respuestas, null.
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
 * La entrada sin las respuestas que contienen un nombre de la lista, con la misma regla con la que runTask rechaza una
 * llamada (`forbiddenMatcher`): esas quedan sin clasificar, en vez de que no salga ninguna. Una pregunta que se queda
 * sin respuestas no va; sin ninguna, null.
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

/** El error nuevo con sus textos sin espacios de más, o null si alguno queda vacío (un ticket no lo admitiría). */
function cleanMisconception(m: Omit<Misconception, 'id'> | null): Omit<Misconception, 'id'> | null {
  if (m === null) return null;
  const [name, explanation, hint] = [m.name.trim(), m.explanation.trim(), m.hint.trim()];
  return name && explanation && hint ? { name, explanation, hint } : null;
}

/**
 * Las sugerencias que se guardan de la respuesta del modelo, en su orden. Se descarta un par (pregunta, respuesta) que
 * no estaba en `input`, exacto, o que ya tuvo su sugerencia antes en la lista. Un `misconceptionId` que no es del
 * ticket cuenta como null; con uno que sí es, el error nuevo no se guarda. Sin un id del ticket ni un error nuevo con
 * sus tres textos, se descarta.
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
