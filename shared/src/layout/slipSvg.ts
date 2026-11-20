import { QUESTIONS_PER_TICKET } from '../tickets/types';
import { boxRects, type Rect, type SlipLayout } from './layout';
import { encodeQr } from './qrPayload';

export interface SlipContent {
  ticketId: string; seat: number;
  title: string; className: string;
  studentLabel: string | null;     // nombre impreso localmente; null = solo número
  questions: string[];             // de QUESTIONS_PER_TICKET.min a maxBoxes; cadenas vacías para imprimir sin enunciados
  language: 'es' | 'en';           // el de la etiqueta del número: "N.º 17" o "No. 17"
}
export interface QrMatrix { size: number; get(row: number, col: number): boolean }
export type QrMatrixFn = (text: string) => QrMatrix;

const MIN_QUESTIONS = QUESTIONS_PER_TICKET.min;
const QUIET_ZONE = 3;              // mm de blanco alrededor de cada QR
const GRAY = '#8a98a8';
const BOX_STROKE = 0.4;            // mm
const CUT_STROKE = 0.2;            // mm
const LABEL_SIZE = 3.5;            // mm; entra en los 4 mm sobre labelY

/*
 * El encabezado, en mm desde el borde de arriba de `layout.header`. Los presupuestos van en puntos de código. En Arial,
 * 40 letras de un título común en negrita de 4,5 mm miden unos 90 mm de los 100 de la columna, y 36 de un nombre común
 * de 3,5 mm, unos 63 de los 70; en mayúsculas pasan (un nombre de 36 mide unos 79 mm). Por eso la segunda línea del
 * título, el curso y el nombre, además, se recortan hasta que su ancho estimado entra en la columna (`fit`).
 */
const SEAT_COLUMN = 70;            // columna derecha: N.º y nombre; la izquierda es el resto
const TITLE = { size: 4.5, baselines: [4.8, 9.6], maxChars: 40 } as const;
const COURSE = { size: 3.2, baseline: 13.4, baselineUnderOneLine: 9.6 } as const;
const SEAT = { size: 8, baseline: 7.5 } as const;
const NAME = { size: 3.5, baseline: 12.5, maxChars: 36 } as const;
const QUESTION_MAX_CHARS = 84;     // con su "1) "; el enunciado de un ticket tiene hasta 80 (PROMPT_MAX_CHARS)
const ELLIPSIS = '…';

/*
 * Avances de Arial (los mismos de Helvetica y Liberation Sans) en milésimas de em, normal y negrita, de las letras,
 * los dígitos y la puntuación de nombres y títulos. Una letra con acento cuenta como su base. Cualquier otro carácter
 * (`…` incluido) cuenta 1 em, que es el ancho de `…` y más que cualquier otro de la tabla.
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

/** Redondea a milésimas de mm para no imprimir ruido de coma flotante. */
function mm(v: number): string {
  return String(Math.round(v * 1000) / 1000);
}

function present(s: string | null): s is string {
  return s !== null && s.trim() !== '';
}

/** Los espacios seguidos (saltos de línea incluidos) en uno solo, como los dibuja el SVG; sin espacios en las puntas. */
function oneLine(s: string): string {
  return s.trim().replace(/\s+/g, ' ');
}

/** Los primeros `n` puntos de código en total: el texto entero si entra, si no su comienzo terminado en `…`. */
function cut(cps: readonly string[], n: number): string {
  return n >= cps.length ? cps.join('') : cps.slice(0, n - 1).join('').trimEnd() + ELLIPSIS;
}

/** Hasta `max` puntos de código; si pasa, conserva el comienzo y termina en `…`. */
function clamp(s: string, max: number): string {
  return cut(Array.from(s), max);
}

/** Ancho estimado en mm de una línea en Arial, con los avances de la tabla. */
function widthMm(s: string, size: number, bold: boolean): number {
  let em = 0;
  for (const ch of s) {
    const advance = ADVANCES.get(ch) ?? ADVANCES.get(ch.normalize('NFD')[0]);
    em += advance ? advance[bold ? 1 : 0] : 1000;
  }
  return (em / 1000) * size;
}

/**
 * Como `clamp`, y si su ancho estimado pasa de `maxMm`, sigue recortando, siempre con `…`, hasta que entre: un texto
 * alineado a la derecha conserva su comienzo y uno alineado a la izquierda no pierde su `…` en el recorte.
 */
function fit(s: string, maxChars: number, font: { size: number; bold?: boolean }, maxMm: number): string {
  const cps = Array.from(s);
  let n = Math.min(cps.length, maxChars);
  while (n > 1 && widthMm(cut(cps, n), font.size, font.bold === true) > maxMm) n--;
  return cut(cps, n);
}

/**
 * El título en una línea o en dos, cada una de hasta `TITLE.maxChars`. La primera se corta en el último espacio que
 * entra (una palabra más larga se corta donde llega); si el resto no entra en la segunda, en caracteres o en `maxMm`,
 * esta termina en `…`.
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
 * `<svg>` anidado sin viewBox: no escala, solo lleva el origen a `r` y recorta lo que se sale, así un texto más ancho
 * de lo previsto no pisa otra zona ni la zona de silencio de un QR.
 */
function clip(r: Rect, body: string): string {
  return `<svg x="${mm(r.x)}" y="${mm(r.y)}" width="${mm(r.w)}" height="${mm(r.h)}" overflow="hidden">${body}</svg>`;
}

function qrGroup(layout: SlipLayout, content: SlipContent, corner: 'A' | 'B', qr: QrMatrixFn): string {
  const m = qr(encodeQr({ layoutId: layout.id, ticketId: content.ticketId, seat: content.seat, corner }));
  // Un subtrazo por tramo horizontal de módulos negros, en unidades de módulo.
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
 * Dos columnas recortadas dentro de `layout.header`. A la izquierda, el título en negrita en una o dos líneas y el
 * curso debajo. A la derecha, alineados al borde, el N.º grande en el idioma de la tira y el nombre.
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

/** Un enunciado por línea, sin ajuste y de hasta QUESTION_MAX_CHARS con su número; el alto alcanza para `maxBoxes`. */
function questions(layout: SlipLayout, content: SlipContent): string {
  const pitch = layout.questions.h / layout.maxBoxes;
  return clip(layout.questions, content.questions
    .map((q, i) => (present(q)
      ? text(0, (i + 0.75) * pitch, 0.7 * pitch, clamp(`${i + 1}) ${oneLine(q)}`, QUESTION_MAX_CHARS), ' data-zone="question"')
      : ''))
    .join(''));
}

/** Rectángulos de los casilleros y su número arriba, en `labelY`. */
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
    throw new RangeError(`cantidad de preguntas fuera de ${MIN_QUESTIONS}..${layout.maxBoxes}: ${n}`);
  }
  return qrGroup(layout, content, 'A', qr) + qrGroup(layout, content, 'B', qr)
    + header(layout, content) + questions(layout, content) + boxes(layout, n);
}

function svg(w: number, h: number, body: string): string {
  return `<svg xmlns="${SVG_NS}" viewBox="0 0 ${w} ${h}" width="${w}mm" height="${h}mm" font-family="${FONT}">${body}</svg>`;
}

/** Una tira. viewBox "0 0 210 99", unidades en mm. */
export function renderSlipSvg(layout: SlipLayout, content: SlipContent, qr: QrMatrixFn): string {
  return svg(layout.slip.w, layout.slip.h, slipBody(layout, content, qr));
}

/** Hasta 3 tiras en una hoja. viewBox "0 0 210 297", con líneas de corte punteadas. */
export function renderPageSvg(layout: SlipLayout, slips: SlipContent[], qr: QrMatrixFn): string {
  if (slips.length < 1 || slips.length > layout.slipsPerPage) {
    throw new RangeError(`cantidad de tiras fuera de 1..${layout.slipsPerPage}: ${slips.length}`);
  }
  const { w, h } = layout.page;
  const step = layout.slip.h;
  let body = slips.map((s, i) => `<g transform="translate(0 ${i * step})">${slipBody(layout, s, qr)}</g>`).join('');
  // Corte bajo cada tira, salvo en el borde de la hoja.
  for (let i = 1; i <= slips.length && i * step < h; i++) {
    body += `<line data-zone="cut" x1="0" y1="${i * step}" x2="${w}" y2="${i * step}" stroke="${GRAY}" stroke-width="${CUT_STROKE}" stroke-dasharray="1 1.5"/>`;
  }
  return svg(w, h, body);
}
