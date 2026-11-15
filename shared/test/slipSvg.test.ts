// shared/test/slipSvg.test.ts
import { expect, it } from 'vitest';
import { LAYOUT_T1, boxesViewRect, renderPageSvg, renderSlipSvg, type QrMatrixFn } from '../src/index';

const seen: string[] = [];
const qr: QrMatrixFn = (text) => { seen.push(text); return { size: 3, get: (r, c) => r === c }; };
const base = { ticketId: 'TEST0001', seat: 17, title: 'Fracciones', className: '5.º B',
  studentLabel: 'Sofía G.', questions: ['1/2 + 1/3 =', '¿Cuál es mayor, 3/4 o 5/8?', '0,5 como fracción'] };

it('dibuja dos QR con la carga correcta y un casillero por pregunta', () => {
  seen.length = 0;
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  expect(seen).toEqual(['T1:TEST0001:17:A', 'T1:TEST0001:17:B']);
  expect(svg).toContain('viewBox="0 0 210 99"');
  expect(svg.match(/data-zone="box"/g)).toHaveLength(3);
  expect(svg).toContain('translate(8 8)');
  expect(svg).toContain('translate(184 73)');
  expect(svg).toContain('N.º 17');
});
it('escapa el texto del docente', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: '"><script>x</script>', title: 'a < b & c' }, qr);
  expect(svg).not.toContain('<script>');
  expect(svg).toContain('a &lt; b &amp; c');
});
it('sin nombre y sin enunciados no deja nodos de texto de esas zonas', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: null, questions: ['', '', ''] }, qr);
  expect(svg).not.toContain('data-zone="student"');
  expect(svg).not.toContain('data-zone="question"');
  expect(svg.match(/data-zone="box"/g)).toHaveLength(3);
});
it('rechaza menos de 3 o más de 5 preguntas', () => {
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b'] }, qr)).toThrow(RangeError);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd', 'e', 'f'] }, qr)).toThrow(RangeError);
});
it('arma una hoja A4 con hasta 3 tiras', () => {
  const page = renderPageSvg(LAYOUT_T1, [base, { ...base, seat: 18 }, { ...base, seat: 19 }], qr);
  expect(page).toContain('viewBox="0 0 210 297"');
  expect(page).toContain('translate(0 99)');
  expect(page).toContain('translate(0 198)');
  expect(() => renderPageSvg(LAYOUT_T1, [base, base, base, base], qr)).toThrow(RangeError);
  expect(() => renderPageSvg(LAYOUT_T1, [], qr)).toThrow(RangeError);
});

it('pinta casilleros, rótulos y QR con la geometría del diseño', () => {
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  expect(svg).toContain('<rect data-zone="box" x="42" y="69" width="32" height="22" fill="none" stroke="#8a98a8" stroke-width="0.4"/>');
  expect(svg.match(/<text data-zone="box-label" x="[\d.]+" y="67"[^>]*>\d<\/text>/g)).toHaveLength(3);
  // Zona de silencio de 3 mm y módulos de 18 / 3 = 6 mm; la diagonal son 3 módulos.
  expect(svg).toContain('<rect x="-3" y="-3" width="24" height="24" fill="#fff"/>');
  expect(svg).toContain('transform="scale(6)" d="M0 0h1v1h-1zM1 1h1v1h-1zM2 2h1v1h-1z"');
});
it('numera los enunciados según su casillero y salta los vacíos', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', '', 'c', ' '] }, qr);
  expect(svg.match(/data-zone="question"/g)).toHaveLength(2);
  expect(svg).toContain('>1) a</text>');
  expect(svg).toContain('>3) c</text>');
  expect(svg).not.toContain('2)');
});
it('en la banda que va a los modelos solo caen los rótulos de casillero', () => {
  const band = boxesViewRect(LAYOUT_T1, LAYOUT_T1.maxBoxes);
  const full = { ...base, studentLabel: 'Sofía G.', questions: ['q1', 'q2', 'q3', 'q4', 'q5'] };
  const tags = renderSlipSvg(LAYOUT_T1, full, qr).match(/<text [^>]*>/g) ?? [];
  expect(tags.length).toBeGreaterThan(5);
  for (const tag of tags) {
    const zone = /data-zone="([^"]+)"/.exec(tag)?.[1];
    const y = Number(/ y="([^"]+)"/.exec(tag)?.[1]);
    const size = Number(/font-size="([^"]+)"/.exec(tag)?.[1]);
    // Alto aproximado del texto: de y - size (acentos) a y + 0,3 size (descendentes).
    const overlaps = y + 0.3 * size > band.y && y - size < band.y + band.h;
    expect(overlaps, tag).toBe(zone === 'box-label');
  }
});
