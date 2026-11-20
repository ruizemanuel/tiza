import { QUESTIONS_PER_TICKET } from '@tiza/shared';
import type { AnswerType, GenerateTicketInput, GenerateTicketOutput, Misconception, Question, TicketContent } from '@tiza/shared';

/*
 * El borrador de un ticket mientras el docente lo edita. Tiene la forma de TicketContent, pero sus valores pueden no
 * validar todavía: parseTicketContent dice qué falta, y al aprobar se guarda lo que devuelve (lo canónico).
 */

/** Misma forma que TicketContent; los valores pueden no validar todavía. */
export type TicketDraft = TicketContent;

/**
 * Las acciones del editor. Una pregunta se nombra por su número `n` (su lugar, desde 1); un error conceptual, por su id.
 * En `move_question` y `move_misconception`, `from` y `to` son lugares desde 1: mover la pregunta 1 al lugar 3, o el
 * error del lugar 2 al 1. Un mapa se nombra por pregunta y respuesta.
 */
export type DraftAction =
  | { type: 'edit_question'; n: number; patch: Partial<Omit<Question, 'n'>> }
  | { type: 'move_question'; from: number; to: number }
  | { type: 'add_question' }
  | { type: 'remove_question'; n: number }
  | { type: 'edit_misconception'; id: string; patch: Partial<Omit<Misconception, 'id'>> }
  | { type: 'add_misconception' }
  | { type: 'remove_misconception'; id: string }
  | { type: 'move_misconception'; from: number; to: number }
  | { type: 'set_map_entry'; question: number; answer: string; misconceptionId: string }
  | { type: 'remove_map_entry'; question: number; answer: string };

function blankQuestion(n: number): Question {
  return { n, prompt: '', type: 'integer', key: '', acceptEquivalentFractions: false };
}

function blankMisconception(id: string): Misconception {
  return { id, name: '', explanation: '', hint: '' };
}

/** La equivalencia de fracciones vale solo en una pregunta de tipo `fraction`. */
function withEquivalence(q: Question): Question {
  const accept = q.type === 'fraction' && q.acceptEquivalentFractions === true;
  return accept === q.acceptEquivalentFractions ? q : { ...q, acceptEquivalentFractions: accept };
}

/** El primer `m1`, `m2`… que ningún error usa. */
function freeMisconceptionId(misconceptions: readonly Misconception[]): string {
  const used = new Set(misconceptions.map((m) => m.id));
  let i = 1;
  while (used.has(`m${i}`)) i++;
  return `m${i}`;
}

/** Si `place` es un lugar desde 1 de una lista de `length`. */
function isPlace(place: number, length: number): boolean {
  return Number.isInteger(place) && place >= 1 && place <= length;
}

/** La lista con el elemento del lugar `from` llevado al lugar `to` (desde 1). */
function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from - 1, 1);
  next.splice(to - 1, 0, item);
  return next;
}

/** Las preguntas numeradas de 1 a k, en su orden. Una pregunta que ya tenía su número queda igual. */
function renumbered(questions: readonly Question[]): Question[] {
  return questions.map((q, i) => (q.n === i + 1 ? q : { ...q, n: i + 1 }));
}

/** El borrador de lo que escribió el modelo: las preguntas numeradas desde 1 y la respuesta como clave. */
export function draftFromOutput(out: GenerateTicketOutput, input: GenerateTicketInput): TicketDraft {
  return {
    topic: input.topic,
    grade: input.grade,
    language: input.language,
    // El tipo llega restringido por el esquema; si no fuera uno de los seis, parseTicketContent lo marca.
    questions: out.questions.map((q, i) =>
      withEquivalence({ n: i + 1, prompt: q.prompt, type: q.type as AnswerType, key: q.answer, acceptEquivalentFractions: q.acceptEquivalentFractions }),
    ),
    misconceptions: out.misconceptions.map(({ id, name, explanation, hint }) => ({ id, name, explanation, hint })),
    errorMap: out.errorMap.map(({ question, answer, misconceptionId }) => ({ question, answer, misconceptionId })),
  };
}

/** Un borrador en blanco: `questionCount` preguntas vacías, un error conceptual vacío y el mapa vacío. */
export function blankDraft(input: GenerateTicketInput): TicketDraft {
  return {
    topic: input.topic,
    grade: input.grade,
    language: input.language,
    questions: Array.from({ length: input.questionCount }, (_, i) => blankQuestion(i + 1)),
    misconceptions: [blankMisconception('m1')],
    errorMap: [],
  };
}

/**
 * Aplica una acción del editor. Las preguntas quedan numeradas de 1 a k. Mover o borrar una pregunta mueve o borra sus
 * entradas del mapa; borrar un error conceptual borra las suyas. Agregar una pregunta no pasa de 5 y borrar no baja de
 * 4. La equivalencia de fracciones vale solo en `fraction`. Una acción que no aplica (un lugar fuera de rango, una
 * pregunta que no existe, una respuesta vacía en el mapa) devuelve el mismo borrador.
 */
export function draftReducer(d: TicketDraft, a: DraftAction): TicketDraft {
  const k = d.questions.length;
  switch (a.type) {
    case 'edit_question': {
      if (!isPlace(a.n, k)) return d;
      const questions = d.questions.map((q, i) => (i + 1 === a.n ? withEquivalence({ ...q, ...a.patch, n: q.n }) : q));
      return { ...d, questions: renumbered(questions) };
    }
    case 'move_question': {
      if (!isPlace(a.from, k) || !isPlace(a.to, k) || a.from === a.to) return d;
      // El lugar nuevo de cada pregunta, por su lugar viejo: las entradas del mapa siguen a su pregunta.
      const order = moved(
        d.questions.map((_, i) => i + 1),
        a.from,
        a.to,
      );
      const place = new Map(order.map((old, i) => [old, i + 1]));
      return {
        ...d,
        questions: renumbered(order.map((old) => d.questions[old - 1])),
        errorMap: d.errorMap.map((e) => {
          const next = place.get(e.question);
          return next === undefined || next === e.question ? e : { ...e, question: next };
        }),
      };
    }
    case 'add_question':
      if (k >= QUESTIONS_PER_TICKET.max) return d;
      return { ...d, questions: [...renumbered(d.questions), blankQuestion(k + 1)] };
    case 'remove_question': {
      if (k <= QUESTIONS_PER_TICKET.min || !isPlace(a.n, k)) return d;
      return {
        ...d,
        questions: renumbered(d.questions.filter((_, i) => i + 1 !== a.n)),
        errorMap: d.errorMap.filter((e) => e.question !== a.n).map((e) => (e.question > a.n ? { ...e, question: e.question - 1 } : e)),
      };
    }
    case 'edit_misconception': {
      if (!d.misconceptions.some((m) => m.id === a.id)) return d;
      return { ...d, questions: renumbered(d.questions), misconceptions: d.misconceptions.map((m) => (m.id === a.id ? { ...m, ...a.patch, id: m.id } : m)) };
    }
    case 'add_misconception':
      return { ...d, questions: renumbered(d.questions), misconceptions: [...d.misconceptions, blankMisconception(freeMisconceptionId(d.misconceptions))] };
    case 'remove_misconception': {
      if (!d.misconceptions.some((m) => m.id === a.id)) return d;
      return {
        ...d,
        questions: renumbered(d.questions),
        misconceptions: d.misconceptions.filter((m) => m.id !== a.id),
        errorMap: d.errorMap.filter((e) => e.misconceptionId !== a.id),
      };
    }
    case 'move_misconception': {
      const count = d.misconceptions.length;
      if (!isPlace(a.from, count) || !isPlace(a.to, count) || a.from === a.to) return d;
      return { ...d, questions: renumbered(d.questions), misconceptions: moved(d.misconceptions, a.from, a.to) };
    }
    case 'set_map_entry': {
      const answer = a.answer.trim();
      if (!isPlace(a.question, k) || answer === '') return d;
      const entry = { question: a.question, answer, misconceptionId: a.misconceptionId };
      const at = d.errorMap.findIndex((e) => e.question === a.question && e.answer.trim() === answer);
      const errorMap = at === -1 ? [...d.errorMap, entry] : d.errorMap.map((e, j) => (j === at ? entry : e));
      return { ...d, questions: renumbered(d.questions), errorMap };
    }
    case 'remove_map_entry': {
      const answer = a.answer.trim();
      const errorMap = d.errorMap.filter((e) => !(e.question === a.question && e.answer.trim() === answer));
      return errorMap.length === d.errorMap.length ? d : { ...d, questions: renumbered(d.questions), errorMap };
    }
  }
}
