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

// Clipped text zones: left and right column of the header, and statements.
const LEFT = '<svg x="32" y="8" width="100" height="14"';
const RIGHT = '<svg x="132" y="8" width="70" height="14"';
const QUESTIONS = '<svg x="8" y="30" width="194" height="30"';

interface TextNode { tag: string; text: string; zone: string | undefined; y: number; size: number; viewport: string | null }

const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]+)"`).exec(tag)?.[1];
/** Counts in code points, like the cut. */
const chars = (s: string) => Array.from(s).length;

/** Each <text> with its absolute y in the slip and the nested <svg> that clips it (null if there is none). */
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

/** Advances of Arial (those of Helvetica) in thousandths of an em, from A to Z and from a to z, regular and bold. */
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

/** Width in mm in Arial: letters by their unaccented base, digits 0.556 em, space, period and comma 0.278 em, other 1 em. */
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

/** Box of a stroke of modules with absolute M and relative h, v, in the units of the stroke. */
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
 * Everything that is drawn, in mm of the slip: rectangles, strokes, lines and text boxes, each one clipped by the
 * nested <svg> elements that contain it. The box of a text goes from y - size to y + 0.3 size, and in width it gives 1 em per
 * character from its anchor: more than any letter of Arial.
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

it('draws two QRs with the right payload and one box per question', () => {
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
it('escapes the text of the teacher', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: '"><script>x</script>', title: 'a < b & c',
    className: "5.º 'B'", questions: ['<i>1</i> & "2"', 'b', 'c', 'd'] }, qr);
  expect(svg).not.toContain('<script>');
  expect(svg).not.toContain('<i>');
  expect(svg).toContain('a &lt; b &amp; c');
  expect(svg).toContain('&quot;&gt;&lt;script&gt;x&lt;/script&gt;');
  expect(svg).toContain('5.º &#39;B&#39;');
  expect(svg).toContain('1) &lt;i&gt;1&lt;/i&gt; &amp; &quot;2&quot;');
});
it('without a name and without statements it leaves no text nodes of those zones', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: null, questions: ['', '', '', ''] }, qr);
  expect(svg).not.toContain('data-zone="student"');
  expect(svg).not.toContain('data-zone="question"');
  expect(svg.match(/data-zone="box"/g)).toHaveLength(4);
});
it('rejects fewer than QUESTIONS_PER_TICKET.min (4) or more than 5 questions', () => {
  expect(QUESTIONS_PER_TICKET.min).toBe(4);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c'] }, qr)).toThrow(RangeError);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd', 'e', 'f'] }, qr)).toThrow(RangeError);
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd'] }, qr)).not.toThrow();
  expect(() => renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', 'b', 'c', 'd', 'e'] }, qr)).not.toThrow();
});
it('builds an A4 sheet with up to 3 slips', () => {
  const page = renderPageSvg(LAYOUT_T1, [base, { ...base, seat: 18 }, { ...base, seat: 19 }], qr);
  expect(page).toContain('viewBox="0 0 210 297"');
  expect(page).toContain('translate(0 99)');
  expect(page).toContain('translate(0 198)');
  expect(() => renderPageSvg(LAYOUT_T1, [base, base, base, base], qr)).toThrow(RangeError);
  expect(() => renderPageSvg(LAYOUT_T1, [], qr)).toThrow(RangeError);
});

it('paints boxes, labels and QRs with the geometry of the layout', () => {
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  expect(svg).toContain('<rect data-zone="box" x="42" y="69" width="32" height="22" fill="none" stroke="#8a98a8" stroke-width="0.4"/>');
  expect(svg.match(/<text data-zone="box-label" x="[\d.]+" y="67"[^>]*>\d<\/text>/g)).toHaveLength(4);
  // Quiet zone of 3 mm and modules of 18 / 3 = 6 mm; the diagonal is 3 modules.
  expect(svg).toContain('<rect x="-3" y="-3" width="24" height="24" fill="#fff"/>');
  expect(svg).toContain('transform="scale(6)" d="M0 0h1v1h-1zM1 1h1v1h-1zM2 2h1v1h-1z"');
});
it('a QR with runs of more than one module gives a single subpath per run', () => {
  // Row 0: a run of 4. Row 1: runs of 2 and of 1. Row 2: nothing. Row 3: a run of 3 that reaches the edge.
  const rows = ['####', '##.#', '....', '.###'];
  const runs: QrMatrixFn = () => ({ size: 4, get: (r, c) => rows[r][c] === '#' });
  const svg = renderSlipSvg(LAYOUT_T1, base, runs);
  const paths = [...svg.matchAll(/<path transform="scale\(4\.5\)" d="([^"]*)"/g)].map((m) => m[1]);
  expect(paths).toEqual(Array(2).fill('M0 0h4v1h-4zM0 1h2v1h-2zM3 1h1v1h-1zM1 3h3v1h-3z'));
});
it('numbers the statements by their box and skips the empty ones', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, questions: ['a', '', 'c', ' '] }, qr);
  expect(svg.match(/data-zone="question"/g)).toHaveLength(2);
  expect(svg).toContain('>1) a</text>');
  expect(svg).toContain('>3) c</text>');
  expect(svg).not.toContain('>2) ');
});
it('no text, rectangle or stroke falls in the band that goes to the models, except the boxes and their labels', () => {
  const long = { ...base, title: 'Título '.repeat(40), className: 'C'.repeat(300), studentLabel: 'S'.repeat(300) };
  for (const count of [QUESTIONS_PER_TICKET.min, LAYOUT_T1.maxBoxes]) {
    const band = boxesViewRect(LAYOUT_T1, count);
    const questions = Array.from({ length: count }, (_, i) => `Q${i} `.repeat(60));
    const things = drawn(renderSlipSvg(LAYOUT_T1, { ...long, questions }, qr));
    // QR (background and stroke) x2, header texts, statements, boxes and labels.
    expect(things.length).toBeGreaterThan(2 * 2 + 2 * count);
    const inBand = things.filter((t) => intersect(t.box, band) !== null);
    for (const t of inBand) expect(['box', 'box-label'], t.tag).toContain(t.zone);
    expect(inBand.filter((t) => t.zone === 'box')).toHaveLength(count);
    expect(inBand.filter((t) => t.zone === 'box-label')).toHaveLength(count);
  }
});

it('clips each text zone to its rectangle of the layout', () => {
  const svg = renderSlipSvg(LAYOUT_T1, base, qr);
  for (const zone of [LEFT, RIGHT, QUESTIONS]) expect(svg).toContain(zone);
  expect(svg).toMatch(/<g data-zone="header"><svg x="32" [^>]*>.*<\/svg><svg x="132" [^>]*>.*<\/svg><\/g>/);
});
it('the nested clips carry overflow="hidden" and carry no viewBox', () => {
  const tags = [...renderSlipSvg(LAYOUT_T1, base, qr).matchAll(/<svg\b[^>]*>/g)].map((m) => m[0]);
  expect(tags[0]).toContain('viewBox="0 0 210 99"');
  const nested = tags.slice(1);
  expect(nested.map((t) => [LEFT, RIGHT, QUESTIONS].findIndex((z) => t.startsWith(z)))).toEqual([0, 1, 2]);
  for (const t of nested) {
    expect(t, t).toMatch(/ overflow="hidden"/);
    expect(t, t).not.toMatch(/viewBox/i);
  }
});
it('with texts of 300 characters, every teacher text stays inside its zone', () => {
  const content = { ...base, title: 'T'.repeat(300), className: 'C'.repeat(300), studentLabel: 'S'.repeat(300),
    questions: ['Q'.repeat(300), 'Q'.repeat(300), 'Q'.repeat(300), 'Q'.repeat(300)] };
  const nodes = textNodes(renderSlipSvg(LAYOUT_T1, content, qr));
  const viewportOf = (prefix: string) => nodes.find((n) => n.text.startsWith(prefix))?.viewport ?? 'no zone';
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

it('the number says "No." in English and "N.º" in Spanish, in bold of 8 mm with baseline at 7.5 mm', () => {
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
it('a title of 120 characters gives two lines of 40 at most, cut at a space, and the second ends in …', () => {
  const title = `${Array.from({ length: 17 }, (_, i) => `line${String(i).padStart(2, '0')}`).join(' ')}xx`;
  expect(chars(title)).toBe(120);
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, title }, qr);
  const lines = textsOf(svg, 'title');
  expect(lines.map((n) => n.y)).toEqual([4.8, 9.6].map((y) => LAYOUT_T1.header.y + y));
  expect(lines.every((n) => n.size === 4.5)).toBe(true);
  const [first, second] = lines.map((n) => n.text);
  expect(chars(first)).toBeLessThanOrEqual(40);
  expect(chars(second)).toBeLessThanOrEqual(40);
  expect(title.startsWith(`${first} `)).toBe(true); // cuts at a space
  expect(first).toBe('line00 line01 line02 line03 line04');
  expect(second).toBe('line05 line06 line07 line08 line09 line…');
  expect(second.endsWith('…')).toBe(true);
  expect(title.startsWith(`${first} ${second.slice(0, -1)}`)).toBe(true);
  // With two title lines, the class drops to 13.4 mm, with 3.2 mm letters.
  expect(textsOf(svg, 'class').map((n) => [n.text, n.y, n.size])).toEqual([['5.º B', LAYOUT_T1.header.y + 13.4, 3.2]]);
});
it('a title that fits on one line goes whole, and the class stays at 9.6 mm', () => {
  const title = 'Adding and comparing fractions with five';
  expect(chars(title)).toBe(40);
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, title }, qr);
  expect(textsOf(svg, 'title').map((n) => [n.text, n.y])).toEqual([[title, LAYOUT_T1.header.y + 4.8]]);
  expect(textsOf(svg, 'class').map((n) => n.y)).toEqual([LAYOUT_T1.header.y + 9.6]);
});
it('a title of 41 to 80 characters goes whole on two lines, without …', () => {
  const title = 'Adding and comparing fractions with unlike denominators';
  const lines = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, title }, qr), 'title').map((n) => n.text);
  expect(lines).toEqual(['Adding and comparing fractions with', 'unlike denominators']);
});
it('a word of more than 40 characters is cut at character 40', () => {
  // Narrow letters: the second line fits in the 100 mm with its 40 characters.
  const lines = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, title: 'l'.repeat(300) }, qr), 'title').map((n) => n.text);
  expect(lines).toEqual(['l'.repeat(40), `${'l'.repeat(39)}…`]);
  // With wide letters, the first is still cut at character 40 and the second is shortened until it fits.
  const [first, second] = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, title: 'T'.repeat(300) }, qr), 'title').map((n) => n.text);
  expect(first).toBe('T'.repeat(40));
  expect(second).toMatch(/^T+…$/);
  expect(arialMm(second, 4.5, true)).toBeLessThanOrEqual(100);
});
it('a name of 60 characters keeps its beginning and ends in …, with 36 characters at most', () => {
  const name = 'Maximiliano Alejandro Fernández Rodríguez de la Santa Trinid';
  expect(chars(name)).toBe(60);
  const [label] = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: name }, qr), 'student');
  expect(chars(label.text)).toBeLessThanOrEqual(36);
  expect(label.text.endsWith('…')).toBe(true);
  expect(name.startsWith(label.text.slice(0, -1))).toBe(true);
  expect(label.text).toBe('Maximiliano Alejandro Fernández Rod…');
  expect([label.size, label.y]).toEqual([3.5, LAYOUT_T1.header.y + 12.5]);
  // A common one of 36 fits whole: it measures about 60 mm.
  const fits = 'Maximiliano Alejandro Fernández Rodr';
  expect(chars(fits)).toBe(36);
  expect(textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: fits }, qr), 'student').map((n) => n.text)).toEqual([fits]);
});
it('a statement that goes over 84 characters with its "1) " ends in …', () => {
  const fits = 'q'.repeat(81); // "1) " + 81 = 84
  const long = 'q'.repeat(82);
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, questions: [fits, long, 'c', 'd'] }, qr);
  const [one, two] = textsOf(svg, 'question').map((n) => n.text);
  expect(one).toBe(`1) ${fits}`);
  expect(chars(two)).toBe(84);
  expect(two).toBe(`2) ${'q'.repeat(80)}…`);
});
it('a name in capitals that does not fit in 70 mm is cut until it fits, aligned to the right and with its beginning', () => {
  const names = [
    'MAXIMILIANO ALEJANDRO FERNÁNDEZ RODRÍGUEZ', // 41: goes over 36 and, with 36, measures about 79 mm
    'FERNÁNDEZ RODRÍGUEZ, MAXIMILIANO ALEJANDRO', // the surname first, as in many lists
    'MARÍA FERNANDA GONZÁLEZ RUIZ WWW', // 32: fits in 36 characters but not in 70 mm
  ];
  for (const name of names) {
    const [label] = textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: name }, qr), 'student');
    expect(label.tag, name).toContain('text-anchor="end"');
    expect(label.text.endsWith('…'), label.text).toBe(true);
    expect(name.startsWith(label.text.slice(0, -1)), label.text).toBe(true);
    expect(chars(label.text)).toBeLessThanOrEqual(36);
    expect(arialMm(label.text, 3.5), label.text).toBeLessThanOrEqual(70);
    expect(arialMm(label.text, 3.5), label.text).toBeGreaterThan(62); // cuts just enough: no more than 2 letters too many
  }
});
it('a short name or a common one of 36 characters come out as before', () => {
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: 'Ava M.' }, qr);
  expect(svg).toContain('<text data-zone="student" text-anchor="end" x="70" y="12.5" font-size="3.5">Ava M.</text>');
  const caps = 'SOFÍA GONZÁLEZ'; // in capitals, but short
  expect(textsOf(renderSlipSvg(LAYOUT_T1, { ...base, studentLabel: caps }, qr), 'student').map((n) => n.text)).toEqual([caps]);
});
it('the second line of a wide title and a long class end in … within the 100 mm of the column', () => {
  const title = 'MULTIPLICATION AND DIVISION WORD PROBLEMS WITH REMAINDERS AND MONEY FOR GRADE FIVE';
  const svg = renderSlipSvg(LAYOUT_T1, { ...base, title, className: 'C'.repeat(300) }, qr);
  const [, second] = textsOf(svg, 'title').map((n) => n.text);
  expect(second.endsWith('…'), second).toBe(true);
  expect(title.includes(second.slice(0, -1)), second).toBe(true);
  expect(arialMm(second, 4.5, true), second).toBeLessThanOrEqual(100);
  const [course] = textsOf(svg, 'class').map((n) => n.text);
  expect(course).toMatch(/^C+…$/);
  expect(arialMm(course, 3.2)).toBeLessThanOrEqual(100);
  // A common class does not change.
  expect(textsOf(renderSlipSvg(LAYOUT_T1, base, qr), 'class').map((n) => n.text)).toEqual(['5.º B']);
});
