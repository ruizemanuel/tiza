import { describe, expect, it } from 'vitest';
import { displayName, parseNamesText } from '../src/app/classes/roster';

describe('parseNamesText: one line per seat number', () => {
  it('line k is number k; spaces are trimmed; an empty line is a number with no name', () => {
    expect(parseNamesText('  Ava M. \n\nBruno T.\n', 3)).toEqual({ roster: { names: { '1': 'Ava M.', '3': 'Bruno T.' } }, problems: [] });
  });

  it('a line with only spaces or tabs counts as empty', () => {
    expect(parseNamesText('Ava\n \t  \nCami', 3)).toEqual({ roster: { names: { '1': 'Ava', '3': 'Cami' } }, problems: [] });
  });

  it('accepts CRLF', () => {
    expect(parseNamesText('Ava\r\nBruno\r\n', 2)).toEqual({ roster: { names: { '1': 'Ava', '2': 'Bruno' } }, problems: [] });
  });

  it('empty text: empty roster, no problems', () => {
    expect(parseNamesText('', 30)).toEqual({ roster: { names: {} }, problems: [] });
  });

  it('more non-empty lines than students: one problem for each extra line, with its line number', () => {
    expect(parseNamesText('A\nB\nC\n\nD\n', 2)).toEqual({ roster: { names: { '1': 'A', '2': 'B' } }, problems: ['extra_line:3', 'extra_line:5'] });
  });

  it('empty lines after the last number are not problems', () => {
    expect(parseNamesText('A\nB\n\n  \n\r\n', 2)).toEqual({ roster: { names: { '1': 'A', '2': 'B' } }, problems: [] });
  });

  it('with CRLF, the number of the extra line is still that of the pasted text', () => {
    expect(parseNamesText('A\r\n\r\nC\r\nD', 2).problems).toEqual(['extra_line:3', 'extra_line:4']);
  });

  // JSON.stringify writes a lone surrogate as an escape, and iOS rejects the whole roster when reading it.
  it('parseNamesText replaces a lone surrogate with U+FFFD and leaves an emoji, the accents, the ñ and an apostrophe unchanged', () => {
    const lone = 'Ana ' + String.fromCharCode(0xd83d);
    const emoji = 'Luz ' + String.fromCodePoint(0x1f600);
    const { roster, problems } = parseNamesText([lone, emoji, 'Ñandú Benítez', "O'Neill"].join('\n'), 4);
    expect(problems).toEqual([]);
    expect(roster.names).toEqual({ '1': 'Ana ' + String.fromCharCode(0xfffd), '2': emoji, '3': 'Ñandú Benítez', '4': "O'Neill" });
    const backslash = String.fromCharCode(0x5c);
    expect(JSON.stringify(roster)).not.toContain(backslash);
  });
});

describe('displayName', () => {
  const names = { 17: 'Ava M.', 3: 'Bruno T.' };

  it('with a name', () => {
    expect(displayName(17, names, 'en')).toBe('No. 17 · Ava M.');
    expect(displayName(17, names, 'es')).toBe('N.º 17 · Ava M.');
  });

  it('a number with no name in the roster', () => {
    expect(displayName(5, names, 'en')).toBe('No. 5');
    expect(displayName(5, names, 'es')).toBe('N.º 5');
  });

  it('without a roster', () => {
    expect(displayName(17, null, 'en')).toBe('No. 17');
    expect(displayName(17, null, 'es')).toBe('N.º 17');
  });
});
