import { expect, it } from 'vitest';
import { LAYOUT_T1 } from '@tiza/shared';
import protocol from '../../eval/sets/B/protocol.json';
import { setBSlips, slipPages } from '../src/lab/printPages';
import { qrMatrix } from '../src/imaging/qrMatrix';

it('el conjunto B da 40 tiras del ticket SETB0001 con instrumento y estilo en el encabezado', () => {
  const slips = setBSlips(protocol);
  expect(slips.map((s) => s.seat)).toEqual(protocol.slips.map((s) => s.seat));
  expect(slips.every((s) => s.ticketId === 'SETB0001' && s.studentLabel === null && s.language === 'es')).toBe(true);
  expect(slips[0].className).toBe('Instrumento: lápiz · Estilo: imprenta');
  expect(slips[3].className).toBe('Instrumento: lápiz · Estilo: mano no dominante');
  expect(slips[5].className).toBe('Instrumento: marcador · Estilo: cursiva');
});

it('cada línea de la tira dice el tipo y qué escribir en su casillero, y el blanco se pide', () => {
  const label: Record<string, string> =
    { integer: 'entero', fraction: 'fracción', decimal: 'decimal', percent: 'porcentaje', choice: 'opción', word: 'palabra' };
  const slips = setBSlips(protocol);
  for (const [i, s] of protocol.slips.entries()) {
    expect(slips[i].questions).toHaveLength(LAYOUT_T1.maxBoxes);
    expect(slips[i].questions).toEqual(s.boxes.map((b) => `${label[b.type]}: ${b.expected === '' ? '(dejar en blanco)' : b.expected}`));
  }
});

it('las 40 tiras entran en 14 hojas de a 3', () => {
  const pages = slipPages(setBSlips(protocol), qrMatrix);
  expect(pages).toHaveLength(14);
  expect(pages[0]).toContain('Instrumento: lápiz · Estilo: imprenta');
  expect(pages[0]).toContain('N.º 1');
  expect(pages[13]).toContain('N.º 40');
  expect(pages[13]).not.toContain('N.º 39');
});
