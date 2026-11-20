import { describe, expect, it } from 'vitest';
import { displayName, parseNamesText } from '../src/app/classes/roster';

describe('parseNamesText: una línea por número de lista', () => {
  it('la línea k es el número k; se recortan los espacios; una línea vacía es un número sin nombre', () => {
    expect(parseNamesText('  Ava M. \n\nBruno T.\n', 3)).toEqual({ roster: { names: { '1': 'Ava M.', '3': 'Bruno T.' } }, problems: [] });
  });

  it('una línea con solo espacios o tabulaciones cuenta como vacía', () => {
    expect(parseNamesText('Ava\n \t  \nCami', 3)).toEqual({ roster: { names: { '1': 'Ava', '3': 'Cami' } }, problems: [] });
  });

  it('acepta CRLF', () => {
    expect(parseNamesText('Ava\r\nBruno\r\n', 2)).toEqual({ roster: { names: { '1': 'Ava', '2': 'Bruno' } }, problems: [] });
  });

  it('texto vacío: lista vacía, sin problemas', () => {
    expect(parseNamesText('', 30)).toEqual({ roster: { names: {} }, problems: [] });
  });

  it('más líneas no vacías que alumnos: un problema por cada línea de más, con su número de línea', () => {
    expect(parseNamesText('A\nB\nC\n\nD\n', 2)).toEqual({ roster: { names: { '1': 'A', '2': 'B' } }, problems: ['extra_line:3', 'extra_line:5'] });
  });

  it('las líneas vacías después del último número no son problemas', () => {
    expect(parseNamesText('A\nB\n\n  \n\r\n', 2)).toEqual({ roster: { names: { '1': 'A', '2': 'B' } }, problems: [] });
  });

  it('con CRLF, el número de la línea de más sigue siendo el del texto pegado', () => {
    expect(parseNamesText('A\r\n\r\nC\r\nD', 2).problems).toEqual(['extra_line:3', 'extra_line:4']);
  });
});

describe('displayName', () => {
  const names = { 17: 'Ava M.', 3: 'Bruno T.' };

  it('con nombre', () => {
    expect(displayName(17, names, 'en')).toBe('No. 17 · Ava M.');
    expect(displayName(17, names, 'es')).toBe('N.º 17 · Ava M.');
  });

  it('un número sin nombre en la lista', () => {
    expect(displayName(5, names, 'en')).toBe('No. 5');
    expect(displayName(5, names, 'es')).toBe('N.º 5');
  });

  it('sin lista', () => {
    expect(displayName(17, null, 'en')).toBe('No. 17');
    expect(displayName(17, null, 'es')).toBe('N.º 17');
  });
});
