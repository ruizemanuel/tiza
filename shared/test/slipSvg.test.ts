// shared/test/slipSvg.test.ts
import { expect, it } from 'vitest';
import { LAYOUT_T1, boxesViewRect, renderPageSvg, renderSlipSvg, type QrMatrixFn } from '../src/index';

const seen: string[] = [];
const qr: QrMatrixFn = (text) => { seen.push(text); return { size: 3, get: (r, c) => r === c }; };
const base = { ticketId: 'TEST0001', seat: 17, title: 'Fracciones', className: '5.º B',
  studentLabel: 'Sofía G.', questions: ['1/2 + 1/3 =', '¿Cuál es mayor, 3/4 o 5/8?', '0,5 como fracción'] };

// Zonas de texto recortadas: columna izquierda y derecha del encabezado, y enunciados.
const LEFT = '<svg x="32" y="8" width="100" height="14"';
const RIGHT = '<svg x="132" y="8" width="70" height="14"';
const QUESTIONS = '<svg x="8" y="30" width="194" height="30"';

interface TextNode { tag: string; text: string; zone: string | undefined; y: number; size: number; viewport: string | null }

/** Cada <text> con su y absoluta en la tira y el <svg> anidado que lo recorta (null si no hay). */
function textNodes(svg: string): TextNode[] {
  const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]+)"`).exec(tag)?.[1];
  const stack: { tag: string; y: number }[] = [];
  const nodes: TextNode[] = [];
  for (const [el] of svg.matchAll(/<svg\b[^>]*>|<\/svg>|<text\b[^>]*>[^<]*<\/text>/g)) {
    if (el === '</svg>') stack.pop();
    else if (el.startsWith('<svg')) stack.push({ tag: el, y: Number(attr(el, 'y') ?? 0) });
    else {
      const tag = el.slice(0, el.indexOf('>') + 1);
      nodes.push({
        tag,
        text: el.slice(tag.length, -'</text>'.length),
        zone: attr(tag, 'data-zone'),
        y: stack.reduce((sum, s) => sum + s.y, 0) + Number(attr(tag, 'y')),
        size: Number(attr(tag, 'font-size')),
        viewport: stack.length > 1 ? stack[stack.length - 1].tag : null,
      });
    }
  }
  return nodes;
}

it('dibuja dos QR con la carga correcta y un casillero por pregunta', () => {
  seen.length = 0;
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  expect(seen).toEqual(['T1:TEST0001:17:A', 'T1:TEST0001:17:B']);
  expect(svg).toContain('viewBox="0 0 210 99"');
  expect(svg.match(/data-zone="box"/g)).toHaveLength(3);
  expect(svg).toContain('translate(8 8)');
  expect(svg).toContain('translate(184 73)');
  expect(svg).toContain('N.º 17');
  expect(svg).toMatch(/<text data-zone="student"[^>]*>Sofía G\.<\/text>/);
});
it('escapa el texto del docente', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: '"><script>x</script>', title: 'a < b & c',
    className: "5.º 'B'", questions: ['<i>1</i> & "2"', 'b', 'c'] }, qr);
  expect(svg).not.toContain('<script>');
  expect(svg).not.toContain('<i>');
  expect(svg).toContain('a &lt; b &amp; c');
  expect(svg).toContain('&quot;&gt;&lt;script&gt;x&lt;/script&gt;');
  expect(svg).toContain('5.º &#39;B&#39;');
  expect(svg).toContain('1) &lt;i&gt;1&lt;/i&gt; &amp; &quot;2&quot;');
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
  expect(svg).not.toContain('>2) ');
});
it('en la banda que va a los modelos solo caen los rótulos de casillero', () => {
  const band = boxesViewRect(LAYOUT_T1, LAYOUT_T1.maxBoxes);
  const full = { ...base, studentLabel: 'Sofía G.', questions: ['q1', 'q2', 'q3', 'q4', 'q5'] };
  const nodes = textNodes(renderSlipSvg(LAYOUT_T1, full, qr));
  expect(nodes.length).toBeGreaterThan(5);
  for (const { tag, zone, y, size } of nodes) {
    // Alto aproximado del texto: de y - size (acentos) a y + 0,3 size (descendentes).
    const overlaps = y + 0.3 * size > band.y && y - size < band.y + band.h;
    expect(overlaps, tag).toBe(zone === 'box-label');
  }
});

it('recorta cada zona de texto a su rectángulo del diseño', () => {
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  for (const zone of [LEFT, RIGHT, QUESTIONS]) expect(svg).toContain(zone);
  expect(svg).toMatch(/<g data-zone="header"><svg x="32" [^>]*>.*<\/svg><svg x="132" [^>]*>.*<\/svg><\/g>/);
});
it('con textos de 300 caracteres, todo texto del docente queda dentro de su zona', () => {
  const content = { ...base, title: 'T'.repeat(300), className: 'C'.repeat(300), studentLabel: 'S'.repeat(300),
    questions: ['Q'.repeat(300), 'Q'.repeat(300), 'Q'.repeat(300)] };
  const nodes = textNodes(renderSlipSvg(LAYOUT_T1, content, qr));
  const viewportOf = (prefix: string) => nodes.find((n) => n.text.startsWith(prefix))?.viewport ?? 'sin zona';
  expect(viewportOf('TTT')).toContain(LEFT);
  expect(viewportOf('CCC')).toContain(LEFT);
  expect(viewportOf('N.º 17')).toContain(RIGHT);
  expect(viewportOf('SSS')).toContain(RIGHT);
  expect(viewportOf('1) QQQ')).toContain(QUESTIONS);
  for (const n of nodes) {
    if (n.zone === 'box-label') expect(n.viewport, n.tag).toBeNull();
    else expect([LEFT, RIGHT, QUESTIONS].some((z) => n.viewport?.startsWith(z)), n.tag).toBe(true);
  }
});
