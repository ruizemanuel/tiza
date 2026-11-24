import { QUESTIONS_PER_TICKET } from '../tickets/types';
import { boxRects, type Rect, type SlipLayout } from './layout';
import { encodeQr } from './qrPayload';

export interface SlipContent {
  ticketId: string; seat: number;
  title: string; className: string;
  studentLabel: string | null;     // name printed locally; null = number only
  questions: string[];             // from QUESTIONS_PER_TICKET.min to maxBoxes; empty strings to print without statements
  language: 'es' | 'en';           // that of the number label: "N.º 17" or "No. 17"
}
export interface QrMatrix { size: number; get(row: number, col: number): boolean }
export type QrMatrixFn = (text: string) => QrMatrix;

const MIN_QUESTIONS = QUESTIONS_PER_TICKET.min;
const QUIET_ZONE = 3;              // mm of white around each QR
const GRAY = '#8a98a8';
const BOX_STROKE = 0.4;            // mm
const CUT_STROKE = 0.2;            // mm
const LABEL_SIZE = 3.5;            // mm; fits in the 4 mm above labelY

/*
 * The header, in mm from the top edge of `layout.header`. The budgets are in code points. In Arial, 40 letters of a
 * common 4.5 mm bold title measure about 90 mm of the column's 100, and 36 of a common 3.5 mm name, about 63 of the
 * 70; in capitals they still fit (a 36-letter name measures about 79 mm). So the second line of the title, the class
 * and the name are also cut until their estimated width fits in the column (`fit`).
 */
const SEAT_COLUMN = 70;            // right column: N.º and name; the left one is the rest
const TITLE = { size: 4.5, baselines: [4.8, 9.6], maxChars: 40 } as const;
const COURSE = { size: 3.2, baseline: 13.4, baselineUnderOneLine: 9.6 } as const;
const SEAT = { size: 8, baseline: 7.5 } as const;
const NAME = { size: 3.5, baseline: 12.5, maxChars: 36 } as const;
const QUESTION_MAX_CHARS = 84;     // with its "1) "; a ticket's statement has up to 80 (PROMPT_MAX_CHARS)
const ELLIPSIS = '…';

/*
 * Advances of Arial (the same as Helvetica and Liberation Sans) in thousandths of an em, regular and bold, of the
 * letters, digits and punctuation of names and titles. An accented letter counts as its base. Any other character
 * (`…` included) counts 1 em, which is the width of `…` and more than any other in the table.
 */
const ADVANCE_GROUPS: readonly (readonly [string, number, number])[] = [
  ['ijl', 222, 278], ['ft', 278, 333], ['r', 333, 389], ['cksvxy', 500, 556], ['z', 500, 500], ['ae', 556, 556],
  ['bdghnopqu', 556, 611], ['w', 722, 778], ['m', 833, 889],
  ['I', 278, 278], ['J', 500, 556], ['L', 556, 611], ['FTZ', 611, 611], ['EPSVXY', 667, 667], ['ABK', 667, 722],
  ['CDHNRU', 722, 722], ['GOQ', 778, 778], ['M', 833, 833], ['W', 944, 944],
  ['0123456789', 556, 556], [" .,/·'", 278, 278], [':;!', 278, 333], ['-()', 333, 333], ['º', 365, 365],
  ['?', 556, 611], ['&', 667, 722],
];
const ADVANCES = new Map(ADVANCE_GROUPS.flatMap(([chars, regular, bold]) => Array.from(chars, (ch) => [ch, [regular, bold]] as const)));
const SEAT_LABEL: Record<SlipContent['language'], string> = { es: 'N.º', en: 'No.' };
const SVG_NS = 'http://www.w3.org/2000/svg';
const FONT = 'Arial, Helvetica, sans-serif';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** Rounds to thousandths of a mm so floating-point noise is not printed. */
function mm(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

function present(s: string | null): s is string {
  return s !== null && s.trim() !== '';
}

/** Consecutive spaces (line breaks included) into a single one, as the SVG draws them; no spaces at the ends. */
function oneLine(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

/** The first `n` code points in total: the whole text if it fits, otherwise its beginning ending in `…`. */
function cut(cps: readonly string[], n: number): string {
  return n >= cps.length ? cps.join('') : cps.slice(0, n - 1).join('').trimEnd() + ELLIPSIS;
}

/** Up to `max` code points; if it goes over, it keeps the beginning and ends in `…`. */
function clamp(s: string, max: number): string {
  return cut(Array.from(s), max);
}

/** Estimated width in mm of a line in Arial, with the advances of the table. */
function widthMm(s: string, size: number, bold: boolean): number {
  let em = 0;
  for (const ch of s) {
    const advance = ADVANCES.get(ch) ?? ADVANCES.get(ch.normalize('NFD')[0]);
    em += advance ? advance[bold ? 1 : 0] : 1000;
  }
  return (em / 1000) * size;
}

/**
 * Like `clamp`, and if its estimated width exceeds `maxMm`, it keeps cutting, always with `…`, until it fits: a text
 * aligned to the right keeps its beginning and one aligned to the left does not lose its `…` in the cut.
 */
function fit(s: string, maxChars: number, font: { size: number; bold?: boolean }, maxMm: number): string {
  const cps = Array.from(s);
  let n = Math.min(cps.length, maxChars);
  while (n > 1 && widthMm(cut(cps, n), font.size, font.bold === true) > maxMm) n--;
  return cut(cps, n);
}

/**
 * The title in one line or in two, each up to `TITLE.maxChars`. The first is cut at the last space that fits (a longer
 * word is cut where it reaches); if the rest does not fit in the second, in characters or in `maxMm`, that one ends
 * in `…`.
 */
function titleLines(title: string, maxMm: number): string[] {
  const t = oneLine(title);
  if (t === '') return [];
  const cps = Array.from(t);
  if (cps.length <= TITLE.maxChars) return [t];
  const space = cps.lastIndexOf(' ', TITLE.maxChars);
  const at = space > 0 ? space : TITLE.maxChars;
  const rest = cps.slice(at).join('').trim();
  return [cps.slice(0, at).join(''), fit(rest, TITLE.maxChars, { size: TITLE.size, bold: true }, maxMm)];
}

function text(x: number, y: number, size: number, value: string, attrs = ''): string {
  return `<text${attrs} x="${mm(x)}" y="${mm(y)}" font-size="${mm(size)}">${esc(value)}</text>`;
}

/**
 * Nested `<svg>` without viewBox: it does not scale, it only moves the origin to `r` and clips what sticks out, so a
 * text wider than expected does not overlap another zone or the quiet zone of a QR.
 */
function clip(r: Rect, body: string): string {
  return `<svg x="${mm(r.x)}" y="${mm(r.y)}" width="${mm(r.w)}" height="${mm(r.h)}" overflow="hidden">${body}</svg>`;
}

function qrGroup(layout: SlipLayout, content: SlipContent, corner: 'A' | 'B', qr: QrMatrixFn): string {
  const m = qr(encodeQr({ layoutId: layout.id, ticketId: content.ticketId, seat: content.seat, corner }));
  // One subpath per horizontal run of black modules, in module units.
  let d = '';
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (!m.get(r, c)) continue;
      const start = c;
      while (c + 1 < m.size && m.get(r, c + 1)) c++;
      const run = c - start + 1;
      d += `M${start} ${r}h${run}v1h-${run}z`;
    }
  }
  const { x, y } = corner === 'A' ? layout.qrA : layout.qrB;
  const side = layout.qrSize + 2 * QUIET_ZONE;
  return `<g data-zone="qr-${corner}" transform="translate(${x} ${y})">`
    + `<rect x="${-QUIET_ZONE}" y="${-QUIET_ZONE}" width="${side}" height="${side}" fill="#fff"/>`
    + `<path transform="scale(${layout.qrSize / m.size})" d="${d}" fill="#000" shape-rendering="crispEdges"/>`
    + '</g>';
}

/**
 * Two clipped columns inside `layout.header`. On the left, the title in bold on one or two lines and the class below
 * it. On the right, aligned to the edge, the big N.º in the language of the slip and the name.
 */
function header(layout: SlipLayout, content: SlipContent): string {
  const { x, y, w, h } = layout.header;
  const leftW = w - SEAT_COLUMN;
  const end = ' text-anchor="end"';
  const lines = titleLines(content.title, leftW);
  let left = lines.map((line, i) => text(0, TITLE.baselines[i], TITLE.size, line, ' data-zone="title" font-weight="bold"')).join('');
  if (present(content.className)) {
    const baseline = lines.length > 1 ? COURSE.baseline : COURSE.baselineUnderOneLine;
    left += text(0, baseline, COURSE.size, fit(oneLine(content.className), Infinity, COURSE, leftW), ' data-zone="class"');
  }
  const seat = `${SEAT_LABEL[content.language] ?? SEAT_LABEL.es} ${content.seat}`;
  let right = text(SEAT_COLUMN, SEAT.baseline, SEAT.size, seat, ` data-zone="seat"${end} font-weight="bold"`);
  if (present(content.studentLabel)) {
    const name = fit(oneLine(content.studentLabel), NAME.maxChars, NAME, SEAT_COLUMN);
    right += text(SEAT_COLUMN, NAME.baseline, NAME.size, name, ` data-zone="student"${end}`);
  }
  return '<g data-zone="header">'
    + clip({ x, y, w: leftW, h }, left)
    + clip({ x: x + leftW, y, w: SEAT_COLUMN, h }, right)
    + '</g>';
}

/** One statement per line, without wrapping and up to QUESTION_MAX_CHARS with its number; the height is enough for `maxBoxes`. */
function questions(layout: SlipLayout, content: SlipContent): string {
  const pitch = layout.questions.h / layout.maxBoxes;
  return clip(layout.questions, content.questions
    .map((q, i) => (present(q)
      ? text(0, (i + 0.75) * pitch, 0.7 * pitch, clamp(`${i + 1}) ${oneLine(q)}`, QUESTION_MAX_CHARS), ' data-zone="question"')
      : ''))
    .join(''));
}

/** Rectangles of the boxes and their number above, at `labelY`. */
function boxes(layout: SlipLayout, count: number): string {
  return boxRects(layout, count)
    .map((b, i) =>
      `<rect data-zone="box" x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="none" stroke="${GRAY}" stroke-width="${BOX_STROKE}"/>`
      + `<text data-zone="box-label" x="${mm(b.x + b.w / 2)}" y="${layout.box.labelY}" font-size="${LABEL_SIZE}" text-anchor="middle" fill="${GRAY}">${i + 1}</text>`)
    .join('');
}

function slipBody(layout: SlipLayout, content: SlipContent, qr: QrMatrixFn): string {
  const n = content.questions.length;
  if (n < MIN_QUESTIONS || n > layout.maxBoxes) {
    throw new RangeError(`number of questions outside ${MIN_QUESTIONS}..${layout.maxBoxes}: ${n}`);
  }
  return qrGroup(layout, content, 'A', qr) + qrGroup(layout, content, 'B', qr)
    + header(layout, content) + questions(layout, content) + boxes(layout, n);
}

function svg(w: number, h: number, body: string): string {
  return `<svg xmlns="${SVG_NS}" viewBox="0 0 ${w} ${h}" width="${w}mm" height="${h}mm" font-family="${FONT}">${body}</svg>`;
}

/** One slip. viewBox "0 0 210 99", units in mm. */
export function renderSlipSvg(layout: SlipLayout, content: SlipContent, qr: QrMatrixFn): string {
  return svg(layout.slip.w, layout.slip.h, slipBody(layout, content, qr));
}

/** Up to 3 slips on a sheet. viewBox "0 0 210 297", with dotted cut lines. */
export function renderPageSvg(layout: SlipLayout, slips: SlipContent[], qr: QrMatrixFn): string {
  if (slips.length < 1 || slips.length > layout.slipsPerPage) {
    throw new RangeError(`number of slips outside 1..${layout.slipsPerPage}: ${slips.length}`);
  }
  const { w, h } = layout.page;
  const step = layout.slip.h;
  let body = slips.map((s, i) => `<g transform="translate(0 ${i * step})">${slipBody(layout, s, qr)}</g>`).join('');
  // A cut under each slip, except at the edge of the sheet.
  for (let i = 1; i <= slips.length && i * step < h; i++) {
    body += `<line data-zone="cut" x1="0" y1="${i * step}" x2="${w}" y2="${i * step}" stroke="${GRAY}" stroke-width="${CUT_STROKE}" stroke-dasharray="1 1.5"/>`;
  }
  return svg(w, h, body);
}
