import { TEACHER_MODEL, normalizeAnswer } from '@tiza/shared';
import type { AnswerType, BoxState, Normalized, Reading } from '@tiza/shared';
import type { SlipImagesDoc } from '../../data/schema';
import type { TicketSlip } from '../reading/useTicketSlips';

/*
 * La revisión de un toque (spec §6.5): qué casilleros le llegan al docente y la lectura que guarda cada respuesta.
 */

/** Un casillero por revisar: la pregunta es el número del casillero (desde 1). */
export interface ReviewItem {
  slipId: string;
  seat: number;
  captureId: string; // la captura vigente: la lectura del docente va atada a ella
  question: number;
  type: AnswerType;
  state: BoxState;
  crop: Uint8Array | null; // el recorte del casillero; null si las imágenes no están o son de otra captura
}

/** La clave de un casillero por revisar: la tira, su captura y la pregunta. */
export function reviewItemKey(item: Pick<ReviewItem, 'slipId' | 'captureId' | 'question'>): string {
  return `${item.slipId}/${item.captureId}/${item.question}`;
}

/** La tira, con los tipos y los estados de sus casilleros en orden (el casillero i es la pregunta i + 1). */
export interface ReviewSlip {
  id: string;
  seat: number;
  captureId: string;
  types: AnswerType[];
  states: BoxState[];
}

/** La tira de una página de ticket, vista para revisar. */
export function toReviewSlip(slip: TicketSlip): ReviewSlip {
  return { id: slip.id, seat: slip.doc.seat, captureId: slip.doc.captureId, types: slip.types, states: slip.states };
}

/** El casillero de la pregunta `question` (desde 1), con su recorte solo si las imágenes son de la captura vigente. */
export function reviewItem(slip: ReviewSlip, question: number, images: Map<string, SlipImagesDoc>): ReviewItem {
  const i = question - 1;
  const doc = images.get(slip.id);
  const crop = doc && doc.captureId === slip.captureId ? (doc.boxes[i] ?? null) : null;
  return { slipId: slip.id, seat: slip.seat, captureId: slip.captureId, question, type: slip.types[i], state: slip.states[i], crop };
}

/**
 * Los casilleros por revisar, por pregunta, en orden de número; dentro de cada pregunta, por número de lista. Entran
 * los `disputed` y los `needs_review`. Un `pending` (también el par del mismo modelo que todavía tiene reintentos)
 * entra solo con `includePending`, la carga a mano: si no, espera sus lecturas, y al agotar los reintentos resolveBox
 * ya lo manda a `needs_review`. Una pregunta sin nada por revisar no aparece.
 */
export function reviewQueue(slips: ReviewSlip[], images: Map<string, SlipImagesDoc>, opts: { includePending: boolean } = { includePending: false }): Map<number, ReviewItem[]> {
  const items: ReviewItem[] = [];
  for (const slip of slips) {
    slip.states.forEach((state, i) => {
      const open = state.status === 'disputed' || state.status === 'needs_review' || (opts.includePending && state.status === 'pending');
      if (open) items.push(reviewItem(slip, i + 1, images));
    });
  }
  items.sort((a, b) => a.question - b.question || a.seat - b.seat);
  const byQuestion = new Map<number, ReviewItem[]>();
  for (const item of items) {
    const list = byQuestion.get(item.question);
    if (list) list.push(item);
    else byQuestion.set(item.question, [item]);
  }
  return byQuestion;
}

/**
 * La lectura del docente: rol, modelo y fuente del docente y el texto tal cual (resolveBox lo normaliza, y si no es
 * del tipo lo guarda literal). "Ilegible" lleva la marca; "En blanco" es el texto vacío.
 */
export function teacherReading(raw: string, mark: 'illegible' | null, now: number): Reading {
  return { readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: TEACHER_MODEL, raw, ...(mark ? { mark } : {}), at: now };
}

/** Si el texto de "Otra…" es una respuesta del tipo (o en blanco), con lo que queda después de normalizar. */
export function checkOther(type: AnswerType, text: string): { valid: boolean; normalized: Normalized } {
  const normalized = normalizeAnswer(type, text);
  return { valid: normalized.kind !== 'invalid', normalized };
}
