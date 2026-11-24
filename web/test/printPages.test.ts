import { expect, it } from 'vitest';
import { LAYOUT_T1 } from '@tiza/shared';
import protocol from '../../eval/sets/B/protocol.json';
import { setBSlips, slipPages } from '../src/lab/printPages';
import { qrMatrix } from '../src/imaging/qrMatrix';

it('set B gives 40 slips of ticket SETB0001 with instrument and style in the header', () => {
  const slips = setBSlips(protocol);
  expect(slips.map((s) => s.seat)).toEqual(protocol.slips.map((s) => s.seat));
  expect(slips.every((s) => s.ticketId === 'SETB0001' && s.studentLabel === null && s.language === 'es')).toBe(true);
  expect(slips[0].className).toBe('Instrument: pencil · Style: print');
  expect(slips[3].className).toBe('Instrument: pencil · Style: non-dominant hand');
  expect(slips[5].className).toBe('Instrument: marker · Style: cursive');
});

it('each line of the slip says the type and what to write in its box, and the blank is requested', () => {
  const label: Record<string, string> =
    { integer: 'integer', fraction: 'fraction', decimal: 'decimal', percent: 'percent', choice: 'choice', word: 'word' };
  const slips = setBSlips(protocol);
  for (const [i, s] of protocol.slips.entries()) {
    expect(slips[i].questions).toHaveLength(LAYOUT_T1.maxBoxes);
    expect(slips[i].questions).toEqual(s.boxes.map((b) => `${label[b.type]}: ${b.expected === '' ? '(leave blank)' : b.expected}`));
  }
});

it('the 40 slips fit on 14 sheets of 3', () => {
  const pages = slipPages(setBSlips(protocol), qrMatrix);
  expect(pages).toHaveLength(14);
  expect(pages[0]).toContain('Instrument: pencil · Style: print');
  expect(pages[0]).toContain('N.º 1');
  expect(pages[13]).toContain('N.º 40');
  expect(pages[13]).not.toContain('N.º 39');
});
