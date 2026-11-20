// shared/test/slipSvg.test.ts
import { expect, it } from 'vitest';
import {
  LAYOUT_T1,
  QUESTIONS_PER_TICKET,
  boxesViewRect,
  renderPageSvg,
  renderSlipSvg,
  type QrMatrixFn,
  type Rect,
  type SlipContent,
} from '../src/index';

const seen: string[] = [];
const qr: QrMatrixFn = (text) => { seen.push(text); return { size: 3, get: (r, c) => r === c }; };
const base: SlipContent = { ticketId: 'TEST0001', seat: 17, title: 'Fracciones', className: '5.º B',
  studentLabel: 'Sofía G.', questions: ['1/2 + 1/3 =', '¿Cuál es mayor, 3/4 o 5/8?', '0,5 como fracción', '3/4 de 20 ='],
  language: 'es' };

// Zonas de texto recortadas: columna izquierda y derecha del encabezado, y enunciados.
const LEFT = '<svg x="32" y="8" width="100" height="14"';
const RIGHT = '<svg x="132" y="8" width="70" height="14"';
const QUESTIONS = '<svg x="8" y="30" width="194" height="30"';

interface TextNode { tag: string; text: string; zone: string | undefined; y: number; size: number; viewport: string | null }

const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]+)"`).exec(tag)?.[1];
/** Cuenta en puntos de código, como el recorte. */
const chars = (s: string) => Array.from(s).length;

/** Cada <text> con su y absoluta en la tira y el <svg> anidado que lo recorta (null si no hay). */
function textNodes(svg: string): TextNode[] {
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

const textsOf = (svg: string, zone: string) => textNodes(svg).filter((n) => n.zone === zone);

/** Avances de Arial (los de Helvetica) en milésimas de em, de A a Z y de a a z, normal y negrita. */
const AFM = {
  regular: {
    upper: [667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611],
    lower: [556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500],
  },
  bold: {
    upper: [722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611],
    lower: [556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500],
  },
};

/** Ancho en mm en Arial: letras por su base sin acento, dígitos 0,556 em, espacio, punto y coma 0,278 em, otro 1 em. */
function arialMm(s: string, size: number, bold = false): number {
  const t = bold ? AFM.bold : AFM.regular;
  let em = 0;
  for (const ch of s) {
    const c = ch.normalize('NFD')[0];
    if (c >= 'A' && c <= 'Z') em += t.upper[c.charCodeAt(0) - 65];
    else if (c >= 'a' && c <= 'z') em += t.lower[c.charCodeAt(0) - 97];
    else if (c >= '0' && c <= '9') em += 556;
    else if (c === ' ' || c === '.' || c === ',') em += 278;
    else em += 1000;
  }
  return (em / 1000) * size;
}

interface Drawn { tag: string; zone: string | undefined; box: Rect }

function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x;
  const h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** Caja de un trazo de módulos con M absoluto y h, v relativos, en las unidades del trazo. */
function pathBox(d: string): Rect {
  let x = 0;
  let y = 0;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [, cmd, args] of d.matchAll(/([MhvHVz])([^MhvHVz]*)/g)) {
    const n = args.trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (cmd === 'M') [x, y] = n;
    else if (cmd === 'h') x += n[0];
    else if (cmd === 'v') y += n[0];
    else if (cmd === 'H') x = n[0];
    else if (cmd === 'V') y = n[0];
    if (cmd !== 'z') { xs.push(x); ys.push(y); }
  }
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/**
 * Todo lo que se dibuja, en mm de la tira: rectángulos, trazos, líneas y cajas de texto, cada uno recortado por los
 * <svg> anidados que lo contienen. La caja de un texto va de y - size a y + 0,3 size, y a lo ancho le da 1 em por
 * carácter desde su ancla: más que cualquier letra de Arial.
 */
function drawn(svg: string): Drawn[] {
  const frames: { dx: number; dy: number; clip: Rect | null }[] = [];
  const out: Drawn[] = [];
  const offset = () => frames.reduce((o, f) => ({ dx: o.dx + f.dx, dy: o.dy + f.dy }), { dx: 0, dy: 0 });
  const clipped = (tag: string, box: Rect) => {
    let r: Rect | null = box;
    for (const f of frames) if (r && f.clip) r = intersect(r, f.clip);
    if (r) out.push({ tag, zone: attr(tag, 'data-zone'), box: r });
  };
  const elements = /<svg\b[^>]*>|<\/svg>|<g\b[^>]*>|<\/g>|<rect\b[^>]*\/>|<path\b[^>]*\/>|<line\b[^>]*\/>|<text\b[^>]*>[^<]*<\/text>/g;
  for (const [el] of svg.matchAll(elements)) {
    const tag = el.slice(0, el.indexOf('>') + 1);
    const num = (name: string) => Number(attr(tag, name) ?? 0);
    const { dx, dy } = offset();
    if (el === '</svg>' || el === '</g>') frames.pop();
    else if (el.startsWith('<svg')) {
      const nested = frames.length > 0;
      const x = nested ? num('x') : 0;
      const y = nested ? num('y') : 0;
      frames.push({ dx: x, dy: y, clip: nested ? { x: dx + x, y: dy + y, w: num('width'), h: num('height') } : null });
    } else if (el.startsWith('<g')) {
      const t = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(attr(tag, 'transform') ?? '');
      frames.push({ dx: t ? Number(t[1]) : 0, dy: t ? Number(t[2]) : 0, clip: null });
    } else if (el.startsWith('<rect')) {
      clipped(tag, { x: dx + num('x'), y: dy + num('y'), w: num('width'), h: num('height') });
    } else if (el.startsWith('<path')) {
      const k = Number(/scale\(([-\d.]+)\)/.exec(attr(tag, 'transform') ?? '')?.[1] ?? 1);
      const b = pathBox(attr(tag, 'd') ?? '');
      clipped(tag, { x: dx + k * b.x, y: dy + k * b.y, w: k * b.w, h: k * b.h });
    } else if (el.startsWith('<line')) {
      const [x1, x2, y1, y2] = ['x1', 'x2', 'y1', 'y2'].map(num);
      clipped(tag, { x: dx + Math.min(x1, x2), y: dy + Math.min(y1, y2), w: Math.abs(x2 - x1) || 0.01, h: Math.abs(y2 - y1) || 0.01 });
    } else {
      const size = num('font-size');
      const width = chars(el.slice(tag.length, -'</text>'.length)) * size;
      const anchor = attr(tag, 'text-anchor');
      const left = anchor === 'end' ? num('x') - width : anchor === 'middle' ? num('x') - width / 2 : num('x');
      clipped(tag, { x: dx + left, y: dy + num('y') - size, w: width, h: 1.3 * size });
    }
  }
  return out;
}

it('dibuja dos QR con la carga correcta y un casillero por pregunta', () => {
  seen.length = 0;
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  expect(seen).toEqual(['T1:TEST0001:17:A', 'T1:TEST0001:17:B']);
  expect(svg).toContain('viewBox="0 0 210 99"');
  expect(svg.match(/data-zone="box"/g)).toHaveLength(4);
  expect(svg).toContain('translate(8 8)');
  expect(svg).toContain('translate(184 73)');
  expect(svg).toContain('N.º 17');
  expect(svg).toMatch(/<text data-zone="student"[^>]*>Sofía G\.<\/text>/);
});
it('escapa el texto del docente', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: '"><script>x</script>', title: 'a < b & c',
    className: "5.º 'B'", questions: ['<i>1</i> & "2"', 'b', 'c', 'd'] }, qr);
  expect(svg).not.toContain('<script>');
  expect(svg).not.toContain('<i>');
  expect(svg).toContain('a &lt; b &amp; c');
  expect(svg).toContain('&quot;&gt;&lt;script&gt;x&lt;/script&gt;');
  expect(svg).toContain('5.º &#39;B&#39;');
  expect(svg).toContain('1) &lt;i&gt;1&lt;/i&gt; &amp; &quot;2&quot;');
});
it('sin nombre y sin enunciados no deja nodos de texto de esas zonas', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: null, questions: ['', '', '', ''] }, qr);
  expect(svg).not.toContain('data-zone="student"');
  expect(svg).not.toContain('data-zone="question"');
  expect(svg.match(/data-zone="box"/g)).toHaveLength(4);
});
it('rechaza menos de QUESTIONS_PER_TICKET.min (4) o más de 5 preguntas', () => {
  expect(QUESTIONS_PER_TICKET.min).toBe(4);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c'] }, qr)).toThrow(RangeError);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd', 'e', 'f'] }, qr)).toThrow(RangeError);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd'] }, qr)).not.toThrow();
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd', 'e'] }, qr)).not.toThrow();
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
  expect(svg.match(/<text data-zone="box-label" x="[\d.]+" y="67"[^>]*>\d<\/text>/g)).toHaveLength(4);
  // Zona de silencio de 3 mm y módulos de 18 / 3 = 6 mm; la diagonal son 3 módulos.
  expect(svg).toContain('<rect x="-3" y="-3" width="24" height="24" fill="#fff"/>');
  expect(svg).toContain('transform="scale(6)" d="M0 0h1v1h-1zM1 1h1v1h-1zM2 2h1v1h-1z"');
});
it('un QR con tramos de más de un módulo da un solo subtrazo por tramo', () => {
  // Fila 0: un tramo de 4. Fila 1: tramos de 2 y de 1. Fila 2: nada. Fila 3: un tramo de 3 que llega al borde.
  const rows = ['####', '##.#', '....', '.###'];
  const runs: QrMatrixFn = () => ({ size: 4, get: (r, c) => rows[r][c] === '#' });
  const svg = renderSlipSvg(LAYOUT_T1, base, runs);
  const paths = [...svg.matchAll(/<path transform="scale\(4\.5\)" d="([^"]*)"/g)].map((m) => m[1]);
  expect(paths).toEqual(Array(2).fill('M0 0h4v1h-4zM0 1h2v1h-2zM3 1h1v1h-1zM1 3h3v1h-3z'));
});
it('numera los enunciados según su casillero y salta los vacíos', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', '', 'c', ' '] }, qr);
  expect(svg.match(/data-zone="question"/g)).toHaveLength(2);
  expect(svg).toContain('>1) a</text>');
  expect(svg).toContain('>3) c</text>');
  expect(svg).not.toContain('>2) ');
});
it('ningún texto, rectángulo o trazo cae en la banda que va a los modelos, salvo los casilleros y sus rótulos', () => {
  const long = { ...base, title: 'Título '.repeat(40), className: 'C'.repeat(300), studentLabel: 'S'.repeat(300) };
  for (const count of [QUESTIONS_PER_TICKET.min, LAYOUT_T1.maxBoxes]) {
    const band = boxesViewRect(LAYOUT_T1, count);
    const questions = Array.from({ length: count }, (_, i) => `Q${i} `.repeat(60));
    const things = drawn(renderSlipSvg(LAYOUT_T1, { ...long, questions }, qr));
    // QR (fondo y trazo) x2, textos del encabezado, enunciados, casilleros y rótulos.
    expect(things.length).toBeGreaterThan(2 * 2 + 2 * count);
    const inBand = things.filter((t) => intersect(t.box, band) !== null);
    for (const t of inBand) expect(['box', 'box-label'], t.tag).toContain(t.zone);
    expect(inBand.filter((t) => t.zone === 'box')).toHaveLength(count);
    expect(inBand.filter((t) => t.zone === 'box-label')).toHaveLength(count);
  }
});

it('recorta cada zona de texto a su rectángulo del diseño', () => {
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  for (const zone of [LEFT, RIGHT, QUESTIONS]) expect(svg).toContain(zone);
  expect(svg).toMatch(/<g data-zone="header"><svg x="32" [^>]*>.*<\/svg><svg x="132" [^>]*>.*<\/svg><\/g>/);
});
it('los recortes anidados llevan overflow="hidden" y no llevan viewBox', () => {
  const tags = [...renderSlipSvg(LAYOUT_T1, base, qr).matchAll(/<svg\b[^>]*>/g)].map((m) => m[0]);
  expect(tags[0]).toContain('viewBox="0 0 210 99"');
  const nested = tags.slice(1);
  expect(nested.map((t) => [LEFT, RIGHT, QUESTIONS].findIndex((z) => t.startsWith(z)))).toEqual([0, 1, 2]);
  for (const t of nested) {
    expect(t, t).toMatch(/ overflow="hidden"/);
    expect(t, t).not.toMatch(/viewBox/i);
  }
});
it('con textos de 300 caracteres, todo texto del docente queda dentro de su zona', () => {
  const content = { ...base, title: 'T'.repeat(300), className: 'C'.repeat(300), studentLabel: 'S'.repeat(300),
    questions: ['Q'.repeat(300), 'Q'.repeat(300), 'Q'.repeat(300), 'Q'.repeat(300)] };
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

it('el número dice "No." en inglés y "N.º" en español, en negrita de 8 mm con línea base a 7,5 mm', () => {
  const en = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, language: 'en' }, qr), 'seat');
  const es = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, language: 'es' }, qr), 'seat');
  expect(en.map((n) => n.text)).toEqual(['No. 17']);
  expect(es.map((n) => n.text)).toEqual(['N.º 17']);
  for (const n of [...en, ...es]) {
    expect(n.tag).toContain('font-weight="bold"');
    expect(n.tag).toContain('text-anchor="end"');
    expect(n.size).toBe(8);
    expect(n.y).toBe(LAYOUT_T1.header.y + 7.5);
  }
});
it('un título de 120 caracteres da dos líneas de 40 como mucho, cortadas en un espacio, y la segunda termina en …', () => {
  const title = `${Array.from({ length: 17 }, (_, i) => `line${String(i).padStart(2, '0')}`).join(' ')}xx`;
  expect(chars(title)).toBe(120);
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, title }, qr);
  const lines = textsOf(svg, 'title');
  expect(lines.map((n) => n.y)).toEqual([4.8, 9.6].map((y) => LAYOUT_T1.header.y + y));
  expect(lines.every((n) => n.size === 4.5)).toBe(true);
  const [first, second] = lines.map((n) => n.text);
  expect(chars(first)).toBeLessThanOrEqual(40);
  expect(chars(second)).toBeLessThanOrEqual(40);
  expect(title.startsWith(`${first} `)).toBe(true); // corta en un espacio
  expect(first).toBe('line00 line01 line02 line03 line04');
  expect(second).toBe('line05 line06 line07 line08 line09 line…');
  expect(second.endsWith('…')).toBe(true);
  expect(title.startsWith(`${first} ${second.slice(0, -1)}`)).toBe(true);
  // Con dos líneas de título, el curso baja a 13,4 mm, con letra de 3,2 mm.
  expect(textsOf(svg, 'class').map((n) => [n.text, n.y, n.size])).toEqual([['5.º B', LAYOUT_T1.header.y + 13.4, 3.2]]);
});
it('un título que entra en una línea va entero, y el curso queda a 9,6 mm', () => {
  const title = 'Adding and comparing fractions with five';
  expect(chars(title)).toBe(40);
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, title }, qr);
  expect(textsOf(svg, 'title').map((n) => [n.text, n.y])).toEqual([[title, LAYOUT_T1.header.y + 4.8]]);
  expect(textsOf(svg, 'class').map((n) => n.y)).toEqual([LAYOUT_T1.header.y + 9.6]);
});
it('un título de 41 a 80 caracteres va entero en dos líneas, sin …', () => {
  const title = 'Adding and comparing fractions with unlike denominators';
  const lines = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, title }, qr), 'title').map((n) => n.text);
  expect(lines).toEqual(['Adding and comparing fractions with', 'unlike denominators']);
});
it('una palabra de más de 40 caracteres se corta en el carácter 40', () => {
  // Letras angostas: la segunda línea entra en los 100 mm con sus 40 caracteres.
  const lines = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, title: 'l'.repeat(300) }, qr), 'title').map((n) => n.text);
  expect(lines).toEqual(['l'.repeat(40), `${'l'.repeat(39)}…`]);
  // Con letras anchas, la primera se corta igual en el carácter 40 y la segunda se acorta hasta entrar.
  const [first, second] = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, title: 'T'.repeat(300) }, qr), 'title').map((n) => n.text);
  expect(first).toBe('T'.repeat(40));
  expect(second).toMatch(/^T+…$/);
  expect(arialMm(second, 4.5, true)).toBeLessThanOrEqual(100);
});
it('un nombre de 60 caracteres conserva su comienzo y termina en …, con 36 caracteres como mucho', () => {
  const name = 'Maximiliano Alejandro Fernández Rodríguez de la Santa Trinid';
  expect(chars(name)).toBe(60);
  const [label] = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: name }, qr), 'student');
  expect(chars(label.text)).toBeLessThanOrEqual(36);
  expect(label.text.endsWith('…')).toBe(true);
  expect(name.startsWith(label.text.slice(0, -1))).toBe(true);
  expect(label.text).toBe('Maximiliano Alejandro Fernández Rod…');
  expect([label.size, label.y]).toEqual([3.5, LAYOUT_T1.header.y + 12.5]);
  // Uno común de 36 entra entero: mide unos 60 mm.
  const fits = 'Maximiliano Alejandro Fernández Rodr';
  expect(chars(fits)).toBe(36);
  expect(textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: fits }, qr), 'student').map((n) => n.text)).toEqual([fits]);
});
it('un enunciado que pasa de 84 caracteres con su "1) " termina en …', () => {
  const fits = 'q'.repeat(81); // "1) " + 81 = 84
  const long = 'q'.repeat(82);
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, questions: [fits, long, 'c', 'd'] }, qr);
  const [one, two] = textsOf(svg, 'question').map((n) => n.text);
  expect(one).toBe(`1) ${fits}`);
  expect(chars(two)).toBe(84);
  expect(two).toBe(`2) ${'q'.repeat(80)}…`);
});
it('un nombre en mayúsculas que no entra en 70 mm se recorta hasta entrar, alineado a la derecha y con su comienzo', () => {
  const names = [
    'MAXIMILIANO ALEJANDRO FERNÁNDEZ RODRÍGUEZ', // 41: pasa de 36 y, con 36, mide unos 79 mm
    'FERNÁNDEZ RODRÍGUEZ, MAXIMILIANO ALEJANDRO', // el apellido primero, como en muchas listas
    'MARÍA FERNANDA GONZÁLEZ RUIZ WWW', // 32: entra en 36 caracteres pero no en 70 mm
  ];
  for (const name of names) {
    const [label] = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: name }, qr), 'student');
    expect(label.tag, name).toContain('text-anchor="end"');
    expect(label.text.endsWith('…'), label.text).toBe(true);
    expect(name.startsWith(label.text.slice(0, -1)), label.text).toBe(true);
    expect(chars(label.text)).toBeLessThanOrEqual(36);
    expect(arialMm(label.text, 3.5), label.text).toBeLessThanOrEqual(70);
    expect(arialMm(label.text, 3.5), label.text).toBeGreaterThan(62); // recorta lo justo: no más de 2 letras de sobra
  }
});
it('un nombre corto o uno común de 36 caracteres salen igual que antes', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: 'Ava M.' }, qr);
  expect(svg).toContain('<text data-zone="student" text-anchor="end" x="70" y="12.5" font-size="3.5">Ava M.</text>');
  const caps = 'SOFÍA GONZÁLEZ'; // en mayúsculas, pero corto
  expect(textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: caps }, qr), 'student').map((n) => n.text)).toEqual([caps]);
});
it('la segunda línea de un título ancho y un curso largo terminan en … dentro de los 100 mm de la columna', () => {
  const title = 'MULTIPLICATION AND DIVISION WORD PROBLEMS WITH REMAINDERS AND MONEY FOR GRADE FIVE';
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, title, className: 'C'.repeat(300) }, qr);
  const [, second] = textsOf(svg, 'title').map((n) => n.text);
  expect(second.endsWith('…'), second).toBe(true);
  expect(title.includes(second.slice(0, -1)), second).toBe(true);
  expect(arialMm(second, 4.5, true), second).toBeLessThanOrEqual(100);
  const [course] = textsOf(svg, 'class').map((n) => n.text);
  expect(course).toMatch(/^C+…$/);
  expect(arialMm(course, 3.2)).toBeLessThanOrEqual(100);
  // Un curso común no cambia.
  expect(textsOf(renderSlipSvg(LAYOUT_T1, base, qr), 'class').map((n) => n.text)).toEqual(['5.º B']);
});
