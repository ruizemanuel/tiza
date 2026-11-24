import type { TicketContent } from '@tiza/shared';

/*
 * The demo's fixed ticket and its class. They were written by hand for the demo, so the ticket is saved with
 * `generatedBy: null`. Emanuel prints the 12 slips from /lab/print → "Demo class", fills them in according to
 * `eval/sets/D/protocol.json` and photographs them; demo mode (task 16) reads those photos against this ticket.
 * Changing a question, a key or the map means printing, filling in and photographing again.
 */

/** The 8-character id that goes in the QRs of the demo slips. */
export const DEMO_TICKET_ID = 'DEM00001';

/** In canonical form: `parseTicketContent(DEMO_TICKET)` returns the same object. */
export const DEMO_TICKET: TicketContent = {
  topic: 'Adding and comparing fractions',
  grade: '5th grade',
  language: 'en',
  questions: [
    { n: 1, prompt: '1/2 + 1/3 =', type: 'fraction', key: '5/6', acceptEquivalentFractions: false },
    { n: 2, prompt: 'Which is greater? A) 3/4  B) 5/8', type: 'choice', key: 'A', acceptEquivalentFractions: false },
    { n: 3, prompt: 'Write 0.5 as a fraction', type: 'fraction', key: '1/2', acceptEquivalentFractions: true },
    { n: 4, prompt: '3/4 of 20 =', type: 'integer', key: '15', acceptEquivalentFractions: false },
    { n: 5, prompt: '5/6 - 1/3 =', type: 'fraction', key: '1/2', acceptEquivalentFractions: true },
  ],
  // In priority order.
  misconceptions: [
    {
      id: 'm1',
      name: 'Adds or subtracts numerators and denominators separately',
      explanation: 'Treats the top and bottom numbers as two separate whole-number problems, so 1/2 + 1/3 becomes 2/5.',
      hint: 'Shade 1/2 and 1/3 of two equal bars: the pieces are different sizes, so rename both as sixths before adding.',
    },
    {
      id: 'm2',
      name: 'Thinks a bigger denominator means a bigger fraction',
      explanation: 'Compares the denominators as whole numbers, so 5/8 looks greater than 3/4 because 8 is greater than 4.',
      hint: 'Cut equal bars into fourths and into eighths: more pieces means smaller pieces. Then compare 6/8 with 5/8.',
    },
    {
      id: 'm3',
      name: 'Does not simplify the result',
      explanation: 'Finds a correct equivalent fraction such as 10/12 but stops before writing it in simplest form.',
      hint: 'Ask for the largest number that divides both parts, and check on a fraction strip that 10/12 lines up with 5/6.',
    },
    {
      id: 'm4',
      name: 'Reads the decimal digit as the denominator',
      explanation: 'Writes 0.5 as 1/5, using the digit after the point as the denominator instead of reading five tenths.',
      hint: 'Read 0.5 aloud as "five tenths", write it as 5/10, and then simplify it to 1/2.',
    },
    {
      id: 'm5',
      name: 'Finds one part but does not multiply',
      explanation: 'Divides 20 by 4 to find one fourth (5) but does not go on to take three of those parts.',
      hint: 'Draw 20 dots in 4 equal groups and circle 3 of the groups: 3/4 of 20 is 3 × 5 = 15.',
    },
  ],
  errorMap: [
    { question: 1, answer: '2/5', misconceptionId: 'm1' }, // (1 + 1) / (2 + 3)
    { question: 1, answer: '10/12', misconceptionId: 'm3' },
    { question: 2, answer: 'B', misconceptionId: 'm2' },
    { question: 3, answer: '1/5', misconceptionId: 'm4' },
    { question: 4, answer: '5', misconceptionId: 'm5' },
    { question: 5, answer: '4/3', misconceptionId: 'm1' }, // (5 − 1) / (6 − 3)
  ],
};

/** The demo class: 14 fictional students. The slips of 13 and 14 are not handed in. */
export const DEMO_CLASS: { name: string; grade: string; language: 'en'; names: Record<number, string> } = {
  name: 'Grade 5 · Room 12',
  grade: '5th grade',
  language: 'en',
  names: {
    1: 'Ava M.',
    2: 'Ben K.',
    3: 'Chloe R.',
    4: 'Diego S.',
    5: 'Emma L.',
    6: 'Finn O.',
    7: 'Grace P.',
    8: 'Hugo T.',
    9: 'Isla W.',
    10: 'Jack N.',
    11: 'Kai B.',
    12: 'Lily C.',
    13: 'Mason D.',
    14: 'Nora F.',
  },
};
