import { LAYOUT_T1, applyHomography, boxRects, qrCorners, solveHomography, type Mat3, type Point, type QrDetection, type Rect } from '@tiza/shared';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';

// Tiras sintéticas con el trazo impreso real, para las pruebas de los bordes (boxEdges) y del refinado (refine).

export type RGB = [number, number, number];
export type Side = 'left' | 'right' | 'top' | 'bottom';

// Homografía identidad a 10 px por mm: el píxel (i, j) de la foto cubre [i, i + 1) x [j, j + 1) décimas de mm.
export const PX = 10;
export const H: Mat3 = [PX, 0, 0, 0, PX, 0, 0, 0, 1];
export const BACKGROUND: RGB = [246, 244, 238];
export const BOX_GRAY: RGB = [0x8a, 0x98, 0xa8]; // el trazo de slipSvg
export const INK: RGB = [35, 40, 70]; // lapicera oscura, más oscura que el trazo impreso
export const STROKE_MM = 0.4;

/** Búfer de `widthMm` x `heightMm` a 10 px por mm, de fondo claro. */
export function blankBuffer(widthMm: number, heightMm: number): PixelBuffer {
  const width = Math.round(widthMm * PX);
  const height = Math.round(heightMm * PX);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let o = 0; o < data.length; o += 4) data.set([...BACKGROUND, 255], o);
  return { width, height, data };
}

/** Foto de la tira entera, 210 x 99 mm (o `heightMm`) a 10 px por mm, de fondo claro. */
export function blankPhoto(heightMm: number = LAYOUT_T1.slip.h): PixelBuffer {
  return blankBuffer(LAYOUT_T1.slip.w, heightMm);
}

/** Pinta un rectángulo en mm, con la fracción exacta de cada píxel que cubre (antialias). */
export function fillRect(buf: PixelBuffer, r: Rect, color: RGB): void {
  const [x0, x1, y0, y1] = [Math.max(0, r.x * PX), Math.min(buf.width, (r.x + r.w) * PX), Math.max(0, r.y * PX), Math.min(buf.height, (r.y + r.h) * PX)];
  for (let py = Math.floor(y0); py < Math.ceil(y1); py++) {
    for (let px = Math.floor(x0); px < Math.ceil(x1); px++) {
      const cover = (Math.min(px + 1, x1) - Math.max(px, x0)) * (Math.min(py + 1, y1) - Math.max(py, y0));
      const o = (py * buf.width + px) * 4;
      for (let c = 0; c < 3; c++) buf.data[o + c] = buf.data[o + c] + cover * (color[c] - buf.data[o + c]);
    }
  }
}

/**
 * Los 5 casilleros de T1 corridos en x (`dx` mm, o `dx(x)` para cada borde vertical en x) y `dy` mm en y: el contorno
 * gris de 0,4 mm centrado en el borde, como lo dibuja slipSvg, y una barra gris corta en la línea base del rótulo,
 * como el trazo horizontal de un número. `skip`: casilleros sin dibujar (desde 0). `omit(k, side)`: lados sin dibujar.
 */
export function drawBoxes(
  buf: PixelBuffer,
  dx: number | ((x: number) => number) = 0,
  dy = 0,
  skip: number[] = [],
  omit: (box: number, side: Side) => boolean = () => false,
): void {
  const s = STROKE_MM / 2;
  const shift = typeof dx === 'number' ? () => dx : dx;
  boxRects(LAYOUT_T1, 5).forEach((b, i) => {
    if (skip.includes(i)) return;
    const left = b.x + shift(b.x);
    const right = b.x + b.w + shift(b.x + b.w);
    const y = b.y + dy;
    if (!omit(i, 'top')) fillRect(buf, { x: left - s, y: y - s, w: right - left + STROKE_MM, h: STROKE_MM }, BOX_GRAY);
    if (!omit(i, 'bottom')) fillRect(buf, { x: left - s, y: y + b.h - s, w: right - left + STROKE_MM, h: STROKE_MM }, BOX_GRAY);
    if (!omit(i, 'left')) fillRect(buf, { x: left - s, y: y - s, w: STROKE_MM, h: b.h + STROKE_MM }, BOX_GRAY);
    if (!omit(i, 'right')) fillRect(buf, { x: right - s, y: y - s, w: STROKE_MM, h: b.h + STROKE_MM }, BOX_GRAY);
    fillRect(buf, { x: (left + right) / 2 - 1, y: LAYOUT_T1.box.labelY + dy - 0.35, w: 2, h: 0.35 }, BOX_GRAY);
  });
}

export function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det];
}

/** Gira `p` `deg` grados sobre el centro del QR que empieza en `q`. */
function rotateAboutQr(q: Point, deg: number): (p: Point) => Point {
  const t = (deg * Math.PI) / 180;
  const c = { x: q.x + LAYOUT_T1.qrSize / 2, y: q.y + LAYOUT_T1.qrSize / 2 };
  return (p) => ({
    x: c.x + (p.x - c.x) * Math.cos(t) - (p.y - c.y) * Math.sin(t),
    y: c.y + (p.x - c.x) * Math.sin(t) + (p.y - c.y) * Math.cos(t),
  });
}

/** La homografía que resuelve matchSlip con un QR exacto y el otro (`which`) girado `deg` grados sobre su centro. */
export function tilted(truth: Mat3, which: 'A' | 'B', deg: number): Mat3 {
  const rot = rotateAboutQr(which === 'A' ? LAYOUT_T1.qrA : LAYOUT_T1.qrB, deg);
  return solveHomography((['A', 'B'] as const).flatMap((k) =>
    qrCorners(LAYOUT_T1, k).map((from) => ({ from, to: applyHomography(truth, k === which ? rot(from) : from) }))));
}

/**
 * Las detecciones de los dos QR de la tira `TEST0001` N.º `seat` fotografiada con `truth`, con el QR A detectado
 * girado `degA` grados sobre su centro (como el QR inclinado de las fotos de E6). Con ellas, matchSlip da
 * `tilted(truth, 'A', degA)`.
 */
export function tiltedDetections(truth: Mat3, degA: number, seat = 1): QrDetection[] {
  const rot = rotateAboutQr(LAYOUT_T1.qrA, degA);
  return [
    { text: `T1:TEST0001:${seat}:A`, corners: qrCorners(LAYOUT_T1, 'A').map((p) => applyHomography(truth, rot(p))) },
    { text: `T1:TEST0001:${seat}:B`, corners: qrCorners(LAYOUT_T1, 'B').map((p) => applyHomography(truth, p)) },
  ];
}
