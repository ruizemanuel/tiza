import { LAYOUT_T1, applyHomography, boxRects, qrCorners, solveHomography, type Mat3, type Point, type QrDetection, type Rect } from '@tiza/shared';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';

// Synthetic slips with the real printed stroke, for the tests of the edges (boxEdges) and of the refinement (refine).

export type RGB = [number, number, number];
export type Side = 'left' | 'right' | 'top' | 'bottom';

// Identity homography at 10 px per mm: pixel (i, j) of the photo covers [i, i + 1) x [j, j + 1) tenths of a mm.
export const PX = 10;
export const H: Mat3 = [PX, 0, 0, 0, PX, 0, 0, 0, 1];
export const BACKGROUND: RGB = [246, 244, 238];
export const BOX_GRAY: RGB = [0x8a, 0x98, 0xa8]; // the stroke of slipSvg
export const INK: RGB = [35, 40, 70]; // dark pen, darker than the printed stroke
export const STROKE_MM = 0.4;

/** A buffer of `widthMm` x `heightMm` at 10 px per mm, with a light background. */
export function blankBuffer(widthMm: number, heightMm: number): PixelBuffer {
  const width = Math.round(widthMm * PX);
  const height = Math.round(heightMm * PX);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let o = 0; o < data.length; o += 4) data.set([...BACKGROUND, 255], o);
  return { width, height, data };
}

/** Photo of the whole slip, 210 x 99 mm (or `heightMm`) at 10 px per mm, with a light background. */
export function blankPhoto(heightMm: number = LAYOUT_T1.slip.h): PixelBuffer {
  return blankBuffer(LAYOUT_T1.slip.w, heightMm);
}

/** Paints a rectangle in mm, with the exact fraction of each pixel it covers (antialiasing). */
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
 * The 5 boxes of T1 shifted in x (`dx` mm, or `dx(x)` for each vertical edge at x) and `dy` mm in y: the gray 0.4 mm
 * outline centered on the edge, as slipSvg draws it, and a short gray bar on the baseline of the label, like the
 * horizontal stroke of a number. `skip`: boxes not drawn (from 0). `omit(k, side)`: sides not drawn.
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

/** Rotates `p` `deg` degrees around the center of the QR that starts at `q`. */
function rotateAboutQr(q: Point, deg: number): (p: Point) => Point {
  const t = (deg * Math.PI) / 180;
  const c = { x: q.x + LAYOUT_T1.qrSize / 2, y: q.y + LAYOUT_T1.qrSize / 2 };
  return (p) => ({
    x: c.x + (p.x - c.x) * Math.cos(t) - (p.y - c.y) * Math.sin(t),
    y: c.y + (p.x - c.x) * Math.sin(t) + (p.y - c.y) * Math.cos(t),
  });
}

/** The homography matchSlip solves with one exact QR and the other (`which`) rotated `deg` degrees about its center. */
export function tilted(truth: Mat3, which: 'A' | 'B', deg: number): Mat3 {
  const rot = rotateAboutQr(which === 'A' ? LAYOUT_T1.qrA : LAYOUT_T1.qrB, deg);
  return solveHomography((['A', 'B'] as const).flatMap((k) =>
    qrCorners(LAYOUT_T1, k).map((from) => ({ from, to: applyHomography(truth, k === which ? rot(from) : from) }))));
}

/**
 * The detections of the two QR codes of slip `TEST0001` seat `seat` photographed with `truth`, with QR A detected
 * rotated `degA` degrees around its center (like the tilted QR of the E6 photos). With them, matchSlip gives
 * `tilted(truth, 'A', degA)`.
 */
export function tiltedDetections(truth: Mat3, degA: number, seat = 1): QrDetection[] {
  const rot = rotateAboutQr(LAYOUT_T1.qrA, degA);
  return [
    { text: `T1:TEST0001:${seat}:A`, corners: qrCorners(LAYOUT_T1, 'A').map((p) => applyHomography(truth, rot(p))) },
    { text: `T1:TEST0001:${seat}:B`, corners: qrCorners(LAYOUT_T1, 'B').map((p) => applyHomography(truth, p)) },
  ];
}
