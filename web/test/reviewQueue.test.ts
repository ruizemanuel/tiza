import { TEACHER_MODEL, parseReading } from '@tiza/shared';
import type { AnswerType, BoxState, BoxStatus } from '@tiza/shared';
import { describe, expect, it } from 'vitest';
import { checkOther, reviewQueue, teacherReading } from '../src/app/review/reviewQueue';
import type { SlipImagesDoc } from '../src/data/schema';

function state(status: BoxStatus, candidates: string[] = []): BoxState {
  return { status, value: null, blank: false, illegible: false, candidates, resolvedBy: null, reason: null };
}

function slip(seat: number, states: BoxState[], types: AnswerType[] = states.map(() => 'integer'), captureId = `cap-${seat}`) {
  return { id: `T-${seat}`, seat, captureId, types, states };
}

function images(seat: number, captureId: string, count: number): SlipImagesDoc {
  return {
    ticketId: 'T',
    seat,
    captureId,
    boxesView: Uint8Array.of(0),
    boxesViewReversed: Uint8Array.of(0),
    boxes: Array.from({ length: count }, (_, i) => Uint8Array.of(seat, i + 1)),
    deleteAfter: null,
  };
}

/** What goes in from each question, as `seat:question`. */
function seats(queue: ReturnType<typeof reviewQueue>): Record<number, string[]> {
  return Object.fromEntries([...queue].map(([question, items]) => [question, items.map((i) => `${i.seat}:${i.question}`)]));
}

describe('reviewQueue', () => {
  it('disputed and needs_review go in; nothing of accepted, blank, arbitrated or reviewed', () => {
    const queue = reviewQueue(
      [
        slip(1, [state('disputed', ['3', '8']), state('accepted'), state('needs_review', ['tres']), state('blank')]),
        slip(2, [state('arbitrated'), state('reviewed'), state('accepted'), state('disputed')]),
      ],
      new Map(),
    );
    expect(seats(queue)).toEqual({ 1: ['1:1'], 3: ['1:3'], 4: ['2:4'] });
  });

  it('pending goes in only with includePending', () => {
    const slips = [slip(1, [state('pending'), state('disputed')])];
    expect(seats(reviewQueue(slips, new Map()))).toEqual({ 2: ['1:2'] });
    expect(seats(reviewQueue(slips, new Map(), { includePending: false }))).toEqual({ 2: ['1:2'] });
    expect(seats(reviewQueue(slips, new Map(), { includePending: true }))).toEqual({ 1: ['1:1'], 2: ['1:2'] });
  });

  it('grouped by question, in number order, and within each question by seat number', () => {
    const queue = reviewQueue(
      [
        slip(7, [state('accepted'), state('needs_review'), state('disputed')]),
        slip(2, [state('disputed'), state('accepted'), state('disputed')]),
        slip(4, [state('accepted'), state('disputed'), state('accepted')]),
      ],
      new Map(),
    );
    expect([...queue.keys()]).toEqual([1, 2, 3]);
    expect(seats(queue)).toEqual({ 1: ['2:1'], 2: ['4:2', '7:2'], 3: ['2:3', '7:3'] });
  });

  it('each box carries its type, its state, the current capture and its crop, if the images are from that capture', () => {
    const disputed = state('disputed', ['3/4', '3/5']);
    const queue = reviewQueue(
      [slip(1, [state('accepted'), disputed], ['integer', 'fraction']), slip(2, [state('disputed')], ['integer'], 'cap-new')],
      new Map([
        ['T-1', images(1, 'cap-1', 2)],
        ['T-2', images(2, 'cap-old', 1)],
      ]),
    );
    expect(queue.get(2)).toEqual([{ slipId: 'T-1', seat: 1, captureId: 'cap-1', question: 2, type: 'fraction', state: disputed, crop: Uint8Array.of(1, 2) }]);
    expect(queue.get(1)?.[0]).toMatchObject({ slipId: 'T-2', captureId: 'cap-new', crop: null });
  });

  it('with nothing to review: an empty map', () => {
    expect(reviewQueue([slip(1, [state('accepted'), state('blank')])], new Map()).size).toBe(0);
  });
});

describe('teacherReading', () => {
  it('role, model and source of the teacher, and the text as is; it passes parseReading', () => {
    const r = teacherReading('3 cm', null, 1234);
    expect(r).toEqual({ readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: TEACHER_MODEL, raw: '3 cm', at: 1234 });
    expect(parseReading(r)).toEqual(r);
  });

  it('illegible carries the mark; blank, the empty text and no mark', () => {
    expect(teacherReading('', 'illegible', 5)).toEqual({ readerId: 'teacher', kind: 'teacher', source: 'TEACHER', model: TEACHER_MODEL, raw: '', mark: 'illegible', at: 5 });
    expect(parseReading(teacherReading('', 'illegible', 5))).not.toBeNull();
    expect(teacherReading('', null, 5)).not.toHaveProperty('mark');
  });
});

describe('checkOther', () => {
  it('a text that is not of the type is not valid; one that is, is valid with its canonical form', () => {
    expect(checkOther('integer', '3 cm')).toEqual({ valid: false, normalized: { kind: 'invalid', raw: '3 cm' } });
    expect(checkOther('integer', ' 03 ')).toEqual({ valid: true, normalized: { kind: 'value', canonical: '3' } });
    expect(checkOther('fraction', '3/4')).toEqual({ valid: true, normalized: { kind: 'value', canonical: '3/4' } });
    expect(checkOther('word', 'Tres')).toEqual({ valid: true, normalized: { kind: 'value', canonical: 'tres' } });
  });
});
