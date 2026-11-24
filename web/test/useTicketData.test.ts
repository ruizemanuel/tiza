import { describe, expect, it } from 'vitest';
import type { Reading } from '@tiza/shared';
import { buildTicketData } from '../src/app/results/useTicketData';
import type { TicketDocs } from '../src/app/results/useTicketData';
import type { Entry } from '../src/data/repo';
import type { ClassDoc, ReadingBatchDoc, SlipDoc, SuggestionDoc, TicketDoc } from '../src/data/schema';

/*
 * The pure part of the results: the states come from displayStates with the saved attempt log (not from the recipe of
 * whoever is looking) and the diagnosis, from diagnose with the suggestions that count.
 */

const TICKET_ID = 'TCKT0001';
const CLASS_ID = 'c1';
const policy = { arbiterAutoAccept: false };

type BoxReading = Reading & { box: number };

function ticket(over: Partial<TicketDoc> = {}): TicketDoc {
  return {
    topic: 'Fracciones',
    grade: '5',
    language: 'es',
    questions: [
      { n: 1, prompt: '1/2 + 1/3', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
      { n: 2, prompt: '3 × 4', type: 'integer', key: '12', acceptEquivalentFractions: false },
      { n: 3, prompt: 'Mayor: A) 1/2 B) 1/3', type: 'choice', key: 'A', acceptEquivalentFractions: false },
      { n: 4, prompt: '10 − 4', type: 'integer', key: '6', acceptEquivalentFractions: false },
    ],
    misconceptions: [
      { id: 'm1', name: 'Suma numeradores y denominadores', explanation: 'e1', hint: 'h1' },
      { id: 'm2', name: 'Busca un denominador común sin convertir', explanation: 'e2', hint: 'h2' },
    ],
    errorMap: [{ question: 1, answer: '2/5', misconceptionId: 'm1' }],
    classId: CLASS_ID,
    status: 'approved',
    layoutId: 'T1',
    createdAt: 1,
    approvedAt: 2,
    generatedBy: null,
    groupOverrides: {},
    demo: false,
    ...over,
  };
}

const classDoc: ClassDoc = { name: '5.º B', grade: '5', language: 'es', seatCount: 3, roster: null, createdAt: 1, demo: false };

function slip(seat: number, exhaustedBoxes: number[] = []): { id: string; doc: SlipDoc } {
  const captureId = `cap-${seat}`;
  return {
    id: `${TICKET_ID}-${seat}`,
    doc: {
      ticketId: TICKET_ID,
      seat,
      captureId,
      capturedAt: seat,
      capturedBy: 'dev-a',
      boxCount: 4,
      refined: true,
      cropFlags: [false, false, false, false],
      boxFit: ['box', 'box', 'box', 'box'],
      sample: false,
      claim: null,
      attempts: { captureId, log: {}, exhaustedBoxes },
    },
  };
}

const view = (box: number, raw: string): BoxReading => ({ box, readerId: 'cloud:boxes_view', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.5-flash-lite', raw, at: 10 + box });
const reversed = (box: number, raw: string): BoxReading => ({ box, readerId: 'cloud:boxes_view_reversed', kind: 'boxes_view', source: 'IN_CLOUD', model: 'gemini-3.1-flash-lite', raw, at: 20 + box });

/** The two cloud readings of each box; null leaves the box with the first reading alone. */
function batches(seat: number, raws: (string | [string, null])[]): ReadingBatchDoc[] {
  const first = raws.map((raw, i) => view(i + 1, typeof raw === 'string' ? raw : raw[0]));
  const second = raws.flatMap((raw, i) => (typeof raw === 'string' ? [reversed(i + 1, raw)] : []));
  return [
    { ticketId: TICKET_ID, seat, captureId: `cap-${seat}`, deviceId: 'dev-a', readings: first },
    { ticketId: TICKET_ID, seat, captureId: `cap-${seat}`, deviceId: 'dev-a', readings: second },
  ];
}

function suggestion(answer: string, misconceptionId: string | null, status: SuggestionDoc['status']): Entry<SuggestionDoc> {
  return {
    id: `s-${answer}`,
    doc: {
      ticketId: TICKET_ID,
      question: 1,
      answer,
      misconceptionId,
      newMisconception: misconceptionId ? null : { name: 'Otro error', explanation: 'e', hint: 'h' },
      status,
      source: 'IN_CLOUD',
      model: 'gemini-3.5-flash-lite',
    },
  };
}

/**
 * Seat 1: Q1 with the map misconception and Q2 with a single reading; seat 2: Q1 with an answer the map does not
 * foresee.
 */
function docs(over: Partial<TicketDocs> = {}): TicketDocs {
  return {
    ticketId: TICKET_ID,
    ticket: ticket(),
    classDoc,
    slips: [slip(1, [2]), slip(2)],
    batches: [...batches(1, ['2/5', ['12', null], 'A', '6']), ...batches(2, ['7/12', '12', 'A', '6'])],
    suggestions: [],
    ...over,
  };
}

describe('buildTicketData', () => {
  it('a box exhausted according to the saved log counts in "Still to review", without the recipe of the viewer', () => {
    const data = buildTicketData(docs(), policy);
    // The saved log says the second reading of Q2 no longer arrives: it needs review, it is not pending.
    expect(data.states.get(`${TICKET_ID}-1`)?.[1]).toMatchObject({ status: 'needs_review', reason: 'retries_exhausted' });
    expect(data.diagnosis.questions[1].unresolved).toEqual([1]);
    expect(data.diagnosis.groupOf[1]).toBe('to_review');
  });

  it('without the box in the saved log, the same box stays pending', () => {
    const data = buildTicketData(docs({ slips: [slip(1), slip(2)] }), policy);
    expect(data.states.get(`${TICKET_ID}-1`)?.[1]).toMatchObject({ status: 'pending' });
  });

  it('a rejected suggestion does not change the diagnosis, nor does one of a new unconfirmed misconception', () => {
    const before = buildTicketData(docs(), policy).diagnosis;
    expect(before.questions[0].unclassified).toEqual([{ answer: '7/12', seats: [2] }]);
    const rejected = buildTicketData(docs({ suggestions: [suggestion('7/12', 'm2', 'rejected')] }), policy).diagnosis;
    expect(rejected).toEqual(before);
    const newOne = buildTicketData(docs({ suggestions: [suggestion('7/12', null, 'suggested')] }), policy).diagnosis;
    expect(newOne).toEqual(before);
  });

  it('a confirmed one counts as of the misconception; a suggested one with a misconception id, as suggested', () => {
    const confirmed = buildTicketData(docs({ suggestions: [suggestion('7/12', 'm2', 'confirmed')] }), policy).diagnosis;
    expect(confirmed.questions[0].misconceptions).toEqual([
      { id: 'm1', seats: [1], suggestedSeats: [] },
      { id: 'm2', seats: [2], suggestedSeats: [] },
    ]);
    expect(confirmed.questions[0].unclassified).toEqual([]);
    const suggested = buildTicketData(docs({ suggestions: [suggestion('7/12', 'm2', 'suggested')] }), policy).diagnosis;
    expect(suggested.questions[0].misconceptions[1]).toEqual({ id: 'm2', seats: [], suggestedSeats: [2] });
    expect(suggested.groupOf[2]).toBe('m:m2');
  });

  it("the seat numbers go from 1 to seatCount, the ticket's group overrides apply, and it carries the ticket, the class and the slips", () => {
    const data = buildTicketData(docs({ ticket: ticket({ groupOverrides: { '2': 'ready' } }) }), policy);
    expect(data.diagnosis.submitted).toEqual([1, 2]);
    expect(data.diagnosis.missing).toEqual([3]);
    expect(data.diagnosis.groupOf).toEqual({ 1: 'to_review', 2: 'ready', 3: 'not_submitted' });
    expect(data.ticket).toMatchObject({ id: TICKET_ID, topic: 'Fracciones' });
    expect(data.classDoc).toMatchObject({ id: CLASS_ID, seatCount: 3 });
    expect(data.slips.map((s) => [s.id, s.doc.seat, s.readings.length])).toEqual([
      [`${TICKET_ID}-1`, 1, 7],
      [`${TICKET_ID}-2`, 2, 8],
    ]);
    expect([...data.states.keys()]).toEqual([`${TICKET_ID}-1`, `${TICKET_ID}-2`]);
    expect(data.batches).toHaveLength(4);
  });
});
