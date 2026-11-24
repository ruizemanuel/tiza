import { expect, it } from 'vitest';
import {
  LAYOUT_T1,
  diagnose,
  normalizeAnswer,
  parseTicketContent,
  type AnswerType,
  type BoxState,
  type GroupKey,
  type SlipResult,
} from '@tiza/shared';
import protocol from '../../eval/sets/D/protocol.json';
import { DEMO_CLASS, DEMO_TICKET, DEMO_TICKET_ID } from '../src/demo/demoTicket';
import { demoFillRows, demoSlips, slipPages } from '../src/lab/printPages';
import { qrMatrix } from '../src/imaging/qrMatrix';

const SEATS = Object.keys(DEMO_CLASS.names).map(Number);

/** What is expected of a box as if both readings had accepted it: the canonical one, or blank. */
function acceptedBox(type: string, expected: string): BoxState {
  const n = normalizeAnswer(type as AnswerType, expected);
  if (n.kind === 'invalid') throw new Error(`"${expected}" is not a ${type}`);
  return n.kind === 'blank'
    ? { status: 'blank', value: null, blank: true, illegible: false, candidates: [], resolvedBy: 'consensus', reason: null }
    : { status: 'accepted', value: n.canonical, blank: false, illegible: false, candidates: [n.canonical], resolvedBy: 'consensus', reason: null };
}

it('the demo ticket passes parseTicketContent and is already in canonical form', () => {
  const parsed = parseTicketContent(DEMO_TICKET);
  expect(parsed).toEqual({ ok: true, ticket: DEMO_TICKET });
  expect(DEMO_TICKET_ID).toBe('DEM00001');
  expect(DEMO_TICKET.language).toBe('en');
  expect(DEMO_TICKET.misconceptions.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
  expect(DEMO_TICKET.questions.map((q) => [q.type, q.key, q.acceptEquivalentFractions])).toEqual([
    ['fraction', '5/6', false],
    ['choice', 'A', false],
    ['fraction', '1/2', true],
    ['integer', '15', false],
    ['fraction', '1/2', true],
  ]);
});

it('the demo class has 14 students numbered 1 to 14, in English', () => {
  expect(SEATS).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
  expect(DEMO_CLASS.name).toBe('Grade 5 · Room 12');
  expect(DEMO_CLASS.language).toBe('en');
  expect(DEMO_CLASS.names[1]).toBe('Ava M.');
  expect(DEMO_CLASS.names[14]).toBe('Nora F.');
});

it('the protocol has 12 slips of 5 boxes with the ticket types', () => {
  expect(protocol.ticketId).toBe(DEMO_TICKET_ID);
  expect(protocol.layoutId).toBe(LAYOUT_T1.id);
  expect(protocol.slips.map((s) => s.seat)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  const types = DEMO_TICKET.questions.map((q) => q.type);
  for (const s of protocol.slips) {
    expect(s.boxes.map((b) => b.n)).toEqual([1, 2, 3, 4, 5]);
    expect(s.boxes.map((b) => b.id)).toEqual(s.boxes.map((b) => `N${s.seat}-C${b.n}`));
    expect(s.boxes.map((b) => b.type)).toEqual(types);
    expect(['lapiz', 'lapicera', 'marcador']).toContain(s.instrument);
  }
});

it('the protocol says what the table of task 9a says: what to write in each box and with what', () => {
  const table = protocol.slips.map((s) => [s.seat, ...s.boxes.map((b) => b.expected || '-'), s.instrument, s.expectedGroup].join(' '));
  expect(table).toEqual([
    '1 5/6 A 1/2 15 1/2 lapiz ready',
    '2 5/6 A 5/10 15 3/6 lapicera ready',
    '3 5/6 A 1/2 15 1/2 lapicera ready',
    '4 5/6 A 1/2 15 1/2 marcador ready',
    '5 2/5 A 1/2 15 4/3 lapiz m:m1',
    '6 2/5 B 1/2 15 4/3 lapicera m:m1',
    '7 2/5 A 1/2 15 1/2 lapiz m:m1',
    '8 2/5 A 1/5 15 4/3 lapicera m:m1',
    '9 5/6 B 1/2 15 1/2 lapiz m:m2',
    '10 10/12 A 1/2 15 1/2 lapicera m:m3',
    '11 5/6 A 1/2 5 1/2 lapiz m:m5',
    '12 3/5 A - 12 - lapicera close_look',
  ]);
});

it('diagnose with the expected as accepted boxes puts each student in their expected group; 13 and 14 do not submit', () => {
  const slips: SlipResult[] = protocol.slips.map((s) => ({ seat: s.seat, boxes: s.boxes.map((b) => acceptedBox(b.type, b.expected)) }));
  const d = diagnose(DEMO_TICKET, SEATS, slips, [], [], {});
  const expected: Record<number, GroupKey> = Object.fromEntries(protocol.slips.map((s) => [s.seat, s.expectedGroup as GroupKey]));
  expect(d.groupOf).toEqual({ ...expected, 13: 'not_submitted', 14: 'not_submitted' });
  // The groups the demo shows: ready, m1, m2, m3, m5, close look and those that did not submit.
  expect(d.groups.map((g) => [g.key, g.seats])).toEqual([
    ['ready', [1, 2, 3, 4]],
    ['m:m1', [5, 6, 7, 8]],
    ['m:m2', [9]],
    ['m:m3', [10]],
    ['m:m5', [11]],
    ['close_look', [12]],
    ['not_submitted', [13, 14]],
  ]);
});

it('the demo class prints on 4 sheets: 12 slips in English with name and prompts', () => {
  const slips = demoSlips(protocol);
  expect(slips.map((s) => s.seat)).toEqual(protocol.slips.map((s) => s.seat));
  for (const s of slips) {
    expect(s).toEqual({
      ticketId: DEMO_TICKET_ID,
      seat: s.seat,
      title: 'Adding and comparing fractions',
      className: 'Grade 5 · Room 12',
      studentLabel: DEMO_CLASS.names[s.seat],
      questions: DEMO_TICKET.questions.map((q) => q.prompt),
      language: 'en',
    });
  }
  const pages = slipPages(slips, qrMatrix);
  expect(pages).toHaveLength(4);
  expect(pages[0]).toContain('No. 1<');
  expect(pages[0]).toContain('>Ava M.<');
  expect(pages[0]).toContain('1) 1/2 + 1/3 =');
  expect(pages[3]).toContain('No. 12<');
  expect(pages[3]).toContain('>Lily C.<');
  expect(pages.join('')).not.toContain('N.º');
});

it('the fill sheet has one row per slip, with seat, name, the cells ("(blank)" for an empty one), the instrument and the group', () => {
  const rows = demoFillRows(protocol);
  expect(rows).toHaveLength(12);
  expect(rows[0]).toEqual({ seat: 1, name: 'Ava M.', cells: ['5/6', 'A', '1/2', '15', '1/2'], instrument: 'pencil', group: 'ready' });
  expect(rows[4]).toEqual({ seat: 5, name: 'Emma L.', cells: ['2/5', 'A', '1/2', '15', '4/3'], instrument: 'pencil', group: 'm1' });
  expect(rows[11]).toEqual({
    seat: 12, name: 'Lily C.', cells: ['3/5', 'A', '(blank)', '12', '(blank)'], instrument: 'pen', group: 'close look',
  });
  expect(rows.map((r) => r.instrument)).toContain('marker');
});
