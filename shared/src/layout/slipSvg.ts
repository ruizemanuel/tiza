import { boxRects, type Rect, type SlipLayout } from './layout';
import { encodeQr } from './qrPayload';

export interface SlipContent {
  ticketId: string; seat: number;
  title: string; className: string;
  studentLabel: string | null;     // nombre impreso localmente; null = solo número
  questions: string[];             // de 3 a 5; cadenas vacías para imprimir sin enunciados
}
export interface QrMatrix { size: number; get(row: number, col: number): boolean }
export type QrMatrixFn = (text: string) => QrMatrix;

const MIN_QUESTIONS = 3;
const QUIET_ZONE = 3;              // mm de blanco alrededor de cada QR
const GRAY = '#8a98a8';
const BOX_STROKE = 0.4;            // mm
const CUT_STROKE = 0.2;            // mm
const LABEL_SIZE = 3.5;            // mm; entra en los 4 mm sobre labelY
const HEADER_SEAT_COLUMN_MM = 70;  // columna derecha del encabezado: N.º y nombre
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

function text(x: number, y: number, size: number, value: string, attrs = ''): string {
  return `<text${attrs} x="${mm(x)}" y="${mm(y)}" font-size="${mm(size)}">${esc(value)}</text>`;
}

/**
 * `<svg>` anidado sin viewBox: no escala, solo lleva el origen a `r` y recorta lo que se sale.
 * Sin ajuste de línea (plan 2), así un texto largo no pisa otra zona ni la zona de silencio de un QR.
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

/** Dos columnas recortadas dentro de `layout.header`: título y curso a la izquierda; N.º grande y nombre a la derecha. */
function header(layout: SlipLayout, content: SlipContent): string {
  const { x, y, w, h } = layout.header;
  const leftW = w - HEADER_SEAT_COLUMN_MM;
  const end = ' text-anchor="end"';
  let left = '';
  if (present(content.title)) left += text(0, 5.5, 5, content.title, ' font-weight="bold"');
  if (present(content.className)) left += text(0, 12.5, 3.5, content.className);
  let right = text(HEADER_SEAT_COLUMN_MM, 7.5, 8, `N.º ${content.seat}`, `${end} font-weight="bold"`);
  if (present(content.studentLabel)) right += text(HEADER_SEAT_COLUMN_MM, 12.5, 3.5, content.studentLabel, ` data-zone="student"${end}`);
  return '<g data-zone="header">'
    + clip({ x, y, w: leftW, h }, left)
    + clip({ x: x + leftW, y, w: HEADER_SEAT_COLUMN_MM, h }, right)
    + '</g>';
}

/** Un enunciado por línea, sin ajuste; el alto alcanza para `maxBoxes` líneas. */
function questions(layout: SlipLayout, content: SlipContent): string {
  const pitch = layout.questions.h / layout.maxBoxes;
  return clip(layout.questions, content.questions
    .map((q, i) => (present(q) ? text(0, (i + 0.75) * pitch, 0.7 * pitch, `${i + 1}) ${q}`, ' data-zone="question"') : ''))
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
