import { TEACHER_MODEL, normalizeAnswer } from '@tiza/shared';
import type { AnswerType, BoxState, Normalized, Reading } from '@tiza/shared';
import type { SlipImagesDoc } from '../../data/schema';
import type { TicketSlip } from '../../reading/ticketSlips';

/*
 * The one-tap review (spec §6.5): which boxes reach the teacher and the reading that each answer saves.
 */

/** A box to review: the question is the box's number (from 1). */
export interface ReviewItem {
  slipId: string;
  seat: number;
  captureId: string; // the current capture: the teacher's reading is tied to it
  question: number;
  type: AnswerType;
  state: BoxState;
  crop: Uint8Array | null; // the box's crop; null if the images are not there or are from another capture
}

/** The key of a box to review: the slip, its capture and the question. */
export function reviewItemKey(item: Pick<ReviewItem, 'slipId' | 'captureId' | 'question'>): string {
  return `${item.slipId}/${item.captureId}/${item.question}`;
}

/** The slip, with the types and states of its boxes in order (box i is question i + 1). */
export interface ReviewSlip {
  id: string;
  seat: number;
  captureId: string;
  types: AnswerType[];
  states: BoxState[];
}

/** A ticket page's slip, seen for review. */
export function toReviewSlip(slip: TicketSlip): ReviewSlip {
  return { id: slip.id, seat: slip.doc.seat, captureId: slip.doc.captureId, types: slip.types, states: slip.states };
}

/** The box of question `question` (from 1), with its crop only if the images are from the current capture. */
export function reviewItem(slip: ReviewSlip, question: number, images: Map<string, SlipImagesDoc>): ReviewItem {
  const i = question - 1;
  const doc = images.get(slip.id);
  const crop = doc && doc.captureId === slip.captureId ? (doc.boxes[i] ?? null) : null;
  return { slipId: slip.id, seat: slip.seat, captureId: slip.captureId, question, type: slip.types[i], state: slip.states[i], crop };
}

/**
 * The boxes to review, by question in number order; within each question, by seat number. The `disputed` and the
 * `needs_review` ones come in. A `pending` (also the same-model pair that still has retries) comes in only with
 * `includePending`, manual entry: otherwise, it waits for its readings, and when the retries run out resolveBox already
 * sends it to `needs_review`. A question with nothing to review does not appear.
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
 * The teacher's reading: the teacher's role, model and source, and the text as is (resolveBox normalizes it, and if it
 * is not of the type it stores it literally). "Illegible" carries the mark; "Blank" is the empty text.
 */
export function teacherReading(raw: string, mark: 'illegible' | null, now: number): Reading {
  return { readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: TEACHER_MODEL, raw, ...(mark ? { mark } : {}), at: now };
}

/** Whether the text of "Other…" is an answer of the type (or blank), with what is left after normalizing. */
export function checkOther(type: AnswerType, text: string): { valid: boolean; normalized: Normalized } {
  const normalized = normalizeAnswer(type, text);
  return { valid: normalized.kind !== 'invalid', normalized };
}
