import { TEACHER_MODEL, normalizeAnswer } from '@tiza/shared';
import type { AnswerType, BoxState, Normalized, Reading } from '@tiza/shared';
import type { SlipImagesDoc } from '../../data/schema';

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

/** La tira, con los tipos y los estados de sus casilleros en orden (el casillero i es la pregunta i + 1). */
export interface ReviewSlip {
  id: string;
  seat: number;
  captureId: string;
  types: AnswerType[];
  states: BoxState[];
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
    const doc = images.get(slip.id);
    const boxes = doc && doc.captureId === slip.captureId ? doc.boxes : null;
    slip.states.forEach((state, i) => {
      const open = state.status === 'disputed' || state.status === 'needs_review' || (opts.includePending && state.status === 'pending');
      if (!open) return;
      items.push({ slipId: slip.id, seat: slip.seat, captureId: slip.captureId, question: i + 1, type: slip.types[i], state, crop: boxes?.[i] ?? null });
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
