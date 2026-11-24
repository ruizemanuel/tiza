import { describe, expect, it } from 'vitest';
import type { TicketDoc } from '../src/data/schema';
import { qrMatrix } from '../src/imaging/qrMatrix';
import { pageSvgs, parseSeatList, seatProblem, slipsForTicket } from '../src/app/print/slips';
import type { PrintOptions } from '../src/app/print/slips';

const TICKET: TicketDoc & { id: string } = {
  id: 'K7M2Q9XA',
  topic: 'Fracciones equivalentes',
  grade: '5',
  language: 'es',
  questions: [
    { n: 1, prompt: '1/2 = ?/4', type: 'fraction', key: '2/4', acceptEquivalentFractions: false },
    { n: 2, prompt: '3 × 4 =', type: 'integer', key: '12', acceptEquivalentFractions: false },
    { n: 3, prompt: '0,5 = ?%', type: 'percent', key: '50%', acceptEquivalentFractions: false },
    { n: 4, prompt: 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5', type: 'choice', key: 'A', acceptEquivalentFractions: false },
  ],
  misconceptions: [{ id: 'm1', name: 'Suma todo', explanation: 'Suma numeradores y denominadores.', hint: 'Usá tiras.' }],
  errorMap: [],
  classId: 'c1',
  status: 'approved',
  layoutId: 'T1',
  createdAt: 1,
  approvedAt: 2,
  generatedBy: null,
  groupOverrides: {},
  demo: false,
};

const NAMES: Record<number, string> = { 1: 'Ava M.', 2: 'Bruno T.', 5: 'Sofía G.' };
const ALL: PrintOptions = { names: true, statements: true, seats: [1, 2, 3] };

describe('slipsForTicket', () => {
  it('carries the id, the topic as title, the class, the ticket language and its prompts', () => {
    const [slip] = slipsForTicket({ ...TICKET, language: 'en' }, '5B', NAMES, { ...ALL, seats: [1] });
    expect(slip).toEqual({
      ticketId: 'K7M2Q9XA',
      seat: 1,
      title: 'Fracciones equivalentes',
      className: '5B',
      studentLabel: 'Ava M.',
      questions: ['1/2 = ?/4', '3 × 4 =', '0,5 = ?%', 'Mayor: A) 1/2 B) 1/3 C) 1/4 D) 1/5'],
      language: 'en',
    });
  });

  it('with names, each slip carries the saved name of its seat; a seat with no name, none', () => {
    const slips = slipsForTicket(TICKET, '5B', NAMES, ALL);
    expect(slips.map((s) => s.studentLabel)).toEqual(['Ava M.', 'Bruno T.', null]);
  });

  it('with names but without the roster open, no slip carries a name', () => {
    const slips = slipsForTicket(TICKET, '5B', null, ALL);
    expect(slips.map((s) => s.studentLabel)).toEqual([null, null, null]);
  });

  it('without names, studentLabel is null even if the roster has the name', () => {
    const slips = slipsForTicket(TICKET, '5B', NAMES, { ...ALL, names: false });
    expect(slips.map((s) => s.studentLabel)).toEqual([null, null, null]);
  });

  it('a blank name is not printed', () => {
    const [slip] = slipsForTicket(TICKET, '5B', { 1: '   ' }, { ...ALL, seats: [1] });
    expect(slip.studentLabel).toBeNull();
  });

  it('without prompts, the questions are empty strings, one per ticket question', () => {
    const slips = slipsForTicket(TICKET, '5B', NAMES, { ...ALL, statements: false });
    for (const slip of slips) expect(slip.questions).toEqual(['', '', '', '']);
  });

  it('one slip per chosen seat, in the given order', () => {
    expect(slipsForTicket(TICKET, '5B', NAMES, { ...ALL, seats: [2, 5, 7] }).map((s) => s.seat)).toEqual([2, 5, 7]);
    expect(slipsForTicket(TICKET, '5B', NAMES, { ...ALL, seats: [7, 2] }).map((s) => s.seat)).toEqual([7, 2]);
    expect(slipsForTicket(TICKET, '5B', NAMES, { ...ALL, seats: [] })).toEqual([]);
  });
});

describe('parseSeatList', () => {
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('empty or only spaces: all the seats of the class', () => {
    expect(parseSeatList('', 28)).toEqual({ seats: range(1, 28), problems: [] });
    expect(parseSeatList('  \t\n ', 3)).toEqual({ seats: [1, 2, 3], problems: [] });
  });

  it('only separators, without any number: also all', () => {
    expect(parseSeatList(' , ;, ', 3)).toEqual({ seats: [1, 2, 3], problems: [] });
  });

  it('a range', () => {
    expect(parseSeatList('1-14', 28)).toEqual({ seats: range(1, 14), problems: [] });
  });

  it('a range with spaces or with an en or em dash', () => {
    expect(parseSeatList('1 - 3', 28).seats).toEqual([1, 2, 3]);
    expect(parseSeatList('4–6', 28).seats).toEqual([4, 5, 6]);
    expect(parseSeatList('7 — 8', 28).seats).toEqual([7, 8]);
  });

  it('a reversed range is the same range', () => {
    expect(parseSeatList('14-1', 28)).toEqual(parseSeatList('1-14', 28));
  });

  it('a list, separated by commas, semicolons or spaces, comes out in order', () => {
    expect(parseSeatList('3,5,8', 28)).toEqual({ seats: [3, 5, 8], problems: [] });
    expect(parseSeatList('8, 3;5 12', 28)).toEqual({ seats: [3, 5, 8, 12], problems: [] });
  });

  it('ranges and numbers together, without repeats', () => {
    expect(parseSeatList('3,3, 1-4, 2', 28)).toEqual({ seats: [1, 2, 3, 4], problems: [] });
    expect(parseSeatList('10-12, 1-3, 11', 28)).toEqual({ seats: [1, 2, 3, 10, 11, 12], problems: [] });
  });

  it('leading zeros do not change the number', () => {
    expect(parseSeatList('05, 007', 28).seats).toEqual([5, 7]);
  });

  it('a number outside the class is a problem and does not go in', () => {
    expect(parseSeatList('0, 3, 29', 28)).toEqual({ seats: [3], problems: ['out_of_range:0', 'out_of_range:29'] });
  });

  it('a range that goes past the class: the part inside goes in and the outer end is a problem', () => {
    expect(parseSeatList('25-30', 28)).toEqual({ seats: [25, 26, 27, 28], problems: ['out_of_range:30'] });
    expect(parseSeatList('0-2', 28)).toEqual({ seats: [1, 2], problems: ['out_of_range:0'] });
    expect(parseSeatList('30-40', 28)).toEqual({ seats: [], problems: ['out_of_range:30', 'out_of_range:40'] });
  });

  it('a huge range does not walk the numbers outside', () => {
    expect(parseSeatList('1-1000000000', 3)).toEqual({ seats: [1, 2, 3], problems: ['out_of_range:1000000000'] });
  });

  it('what is neither a number nor a range is a problem, with the text as written', () => {
    expect(parseSeatList('a, 3-, -5, 1-2-3, 2.5, 7', 28)).toEqual({
      seats: [7],
      problems: ['bad_token:a', 'bad_token:3-', 'bad_token:-5', 'bad_token:1-2-3', 'bad_token:2.5'],
    });
  });

  it('each problem appears once, in the order of the text', () => {
    expect(parseSeatList('40, x, 40, x, 1', 28)).toEqual({ seats: [1], problems: ['out_of_range:40', 'bad_token:x'] });
  });
});

describe('seatProblem', () => {
  it('reads the parseSeatList codes', () => {
    expect(seatProblem('out_of_range:29')).toEqual({ kind: 'out_of_range', seat: 29 });
    expect(seatProblem('bad_token:1-2-3')).toEqual({ kind: 'bad_token', text: '1-2-3' });
    expect(seatProblem('bad_token:a:b')).toEqual({ kind: 'bad_token', text: 'a:b' });
  });

  it('any other text is not a seat-number problem', () => {
    expect(seatProblem('extra_line:3')).toBeNull();
    expect(seatProblem('out_of_range:x')).toBeNull();
  });
});

describe('pageSvgs', () => {
  it('3 slips per A4 sheet, in order', () => {
    const slips = slipsForTicket(TICKET, '5B', NAMES, { ...ALL, seats: [1, 2, 3, 4, 5] });
    const pages = pageSvgs(slips, qrMatrix);
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain('viewBox="0 0 210 297"');
    expect(pages[0]).toContain('N.º 1');
    expect(pages[0]).toContain('N.º 3');
    expect(pages[0]).not.toContain('N.º 4');
    expect(pages[1]).toContain('N.º 4');
    expect(pages[1]).toContain('Sofía G.');
  });

  it('without slips, no sheet', () => {
    expect(pageSvgs([], qrMatrix)).toEqual([]);
  });

  it('without prompts and without names, the sheet does not carry them', () => {
    const slips = slipsForTicket(TICKET, '5B', NAMES, { names: false, statements: false, seats: [1] });
    const [page] = pageSvgs(slips, qrMatrix);
    expect(page).not.toContain('data-zone="question"');
    expect(page).not.toContain('data-zone="student"');
    expect(page).toContain('Fracciones equivalentes');
  });
});
