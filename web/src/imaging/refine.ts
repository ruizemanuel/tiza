import { LAYOUT_T1, applyHomography, boxRects, solveHomography, type Correspondence, type Mat3, type Point } from '@tiza/shared';
import { measureBoxEdges, type BoxEdges } from './boxEdges';
import type { PixelBuffer } from './pixelBuffer';

/** So that the fit does not extrapolate: at least this many vertices, in at least this many boxes. */
const MIN_VERTICES = 8;
const MIN_BOXES = 3;
/**
 * In the second pass a vertex is rejected if its residual exceeds max(REJECT_FLOOR_MM, REJECT_FACTOR × the median of
 * the residuals), and it is fitted once more without it: handwriting touching an edge can shift its measurement by up
 * to ~0.6 mm. In the first pass nothing is rejected: the residuals come mostly from the skewed rectification (an
 * edge's displacement is measured at its midpoint and carried to the vertex), not from false measurements. In the tests
 * with QR A rotated up to 6°, the good vertices end up at up to 0.37 mm in the second pass (those of box 1: the
 * shear that the edges do not see) and those of an edge shifted 0.5 mm by handwriting, between 0.34 and 0.52 mm.
 */
const REJECT_FLOOR_MM = 0.4;
const REJECT_FACTOR = 3;

/**
 * Why it was not refined: fewer than MIN_VERTICES vertices, vertices in fewer than MIN_BOXES boxes, none in the first
 * two boxes or none in the last two (with 5 boxes: 1 or 2, and 4 or 5), or a fit with no solution.
 */
export type RefineFailure = 'too_few_vertices' | 'too_few_boxes' | 'no_first_boxes' | 'no_last_boxes' | 'degenerate';

/**
 * Refined: `slipToImage`, the new homography; `residualMm`, the RMS in slip mm of the vertices used after the final
 * fit; `boxesUsed`, the boxes (from 1) with some vertex used; `vertices`, the vertices used; `rejected`, those
 * rejected in the second pass.
 * Not refined: the reason, the pass in which vertices were missing and what there was in that pass.
 */
export type Refinement =
  | { refined: true; slipToImage: Mat3; residualMm: number; boxesUsed: number[]; vertices: number; rejected: number }
  | { refined: false; reason: RefineFailure; pass: 1 | 2; vertices: number; boxesUsed: number[] };

/** A box vertex: its place in LAYOUT_T1 (mm) and where it is in the photo (pixels), with its box from 1. */
interface Vertex extends Correspondence { box: number }

function invert(m: Mat3): Mat3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A / det, (c * h - b * i) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det];
}

/** Distance in slip mm between the vertex's place in the design and where `slipToImage` takes its photo point. */
function residualsMm(slipToImage: Mat3, vs: Vertex[]): number[] {
  const back = invert(slipToImage);
  return vs.map((v) => {
    const p: Point = applyHomography(back, v.to);
    return Math.hypot(p.x - v.from.x, p.y - v.from.y);
  });
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The box vertices with both their edges measured: in mm of the slip rectified with `slipToImage`, each one shifted
 * by the measured displacement of its two edges, and carried to the photo with `slipToImage`.
 */
function measuredVertices(edges: BoxEdges, slipToImage: Mat3, boxCount: number): Vertex[] {
  return boxRects(LAYOUT_T1, boxCount).flatMap((b, k) => {
    const e = edges.boxes[k];
    const corners: [number, number, number | null, number | null][] = [
      [b.x, b.y, e.left, e.top],
      [b.x + b.w, b.y, e.right, e.top],
      [b.x + b.w, b.y + b.h, e.right, e.bottom],
      [b.x, b.y + b.h, e.left, e.bottom],
    ];
    return corners.flatMap(([x, y, dx, dy]) =>
      dx === null || dy === null ? [] : [{ box: k + 1, from: { x, y }, to: applyHomography(slipToImage, { x: x + dx, y: y + dy }) }]);
  });
}

function boxesOf(vs: Vertex[]): number[] {
  return [...new Set(vs.map((v) => v.box))].sort((a, b) => a - b);
}

/** Why these vertices are not enough to refine, or null if they are enough. */
function shortfall(vs: Vertex[], boxCount: number): RefineFailure | null {
  const boxes = boxesOf(vs);
  if (vs.length < MIN_VERTICES) return 'too_few_vertices';
  if (boxes.length < MIN_BOXES) return 'too_few_boxes';
  if (!boxes.some((b) => b <= 2)) return 'no_first_boxes';
  if (!boxes.some((b) => b >= boxCount - 1)) return 'no_last_boxes';
  return null;
}

/** The same fit as matchSlip (solveHomography); null if it has no solution. */
function fit(vs: Vertex[], qr: Correspondence[]): Mat3 | null {
  try {
    return solveHomography([...vs.map(({ from, to }) => ({ from, to })), ...qr]);
  } catch {
    return null;
  }
}

type Pass =
  | { ok: true; slipToImage: Mat3; used: Vertex[]; rejected: number }
  | { ok: false; reason: RefineFailure; vertices: Vertex[] };

/** Measures the edges with `slipToImage` and fits with the vertices and the QR corners; with `reject`, one rejection round. */
function runPass(photo: PixelBuffer, slipToImage: Mat3, boxCount: number, qr: Correspondence[], reject: boolean): Pass {
  const vs = measuredVertices(measureBoxEdges(photo, slipToImage, boxCount), slipToImage, boxCount);
  const short = shortfall(vs, boxCount);
  if (short) return { ok: false, reason: short, vertices: vs };
  const all = fit(vs, qr);
  if (!all) return { ok: false, reason: 'degenerate', vertices: vs };
  if (!reject) return { ok: true, slipToImage: all, used: vs, rejected: 0 };

  const res = residualsMm(all, vs);
  const limit = Math.max(REJECT_FLOOR_MM, REJECT_FACTOR * median(res));
  const kept = vs.filter((_, i) => res[i] <= limit);
  if (kept.length === vs.length) return { ok: true, slipToImage: all, used: vs, rejected: 0 };
  const keptShort = shortfall(kept, boxCount);
  if (keptShort) return { ok: false, reason: keptShort, vertices: kept };
  const again = fit(kept, qr);
  if (!again) return { ok: false, reason: 'degenerate', vertices: kept };
  return { ok: true, slipToImage: again, used: kept, rejected: vs.length - kept.length };
}

/**
 * Refines the QR homography (`slipToImage`, slip mm → photo pixels) with the vertices of the printed boxes that
 * `measureBoxEdges` measures.
 * 1. Measures the edges with `slipToImage`. It takes each vertex whose two edges are measured (the whole box is not
 *    needed), in slip mm and shifted by what was measured, and carries it to the photo with `slipToImage`.
 * 2. Fits, with matchSlip's same method, those vertices against their place in LAYOUT_T1 plus the 8 QR corners
 *    (`qrCorrespondences`). The QR corners are the only ones that fix the shear across the row: an edge's displacement
 *    is measured averaged over its central span, so a tilted vertical edge gives the same as a straight one.
 * 3. Second pass: measures with the new homography, fits, rejects the vertices with a large residual
 *    (REJECT_FLOOR_MM, REJECT_FACTOR) and fits again without them.
 * In each pass it requires MIN_VERTICES vertices in MIN_BOXES boxes, with some in the first two and some in the last
 * two; otherwise, it returns `refined: false` with the reason, and the homography that holds is the QRs'.
 */
export function refineFromBoxEdges(
  photo: PixelBuffer,
  slipToImage: Mat3,
  boxCount: number,
  qrCorrespondences: Correspondence[],
): Refinement {
  const first = runPass(photo, slipToImage, boxCount, qrCorrespondences, false);
  if (!first.ok) return { refined: false, reason: first.reason, pass: 1, vertices: first.vertices.length, boxesUsed: boxesOf(first.vertices) };
  const second = runPass(photo, first.slipToImage, boxCount, qrCorrespondences, true);
  if (!second.ok) return { refined: false, reason: second.reason, pass: 2, vertices: second.vertices.length, boxesUsed: boxesOf(second.vertices) };
  const res = residualsMm(second.slipToImage, second.used);
  return {
    refined: true,
    slipToImage: second.slipToImage,
    residualMm: Math.sqrt(res.reduce((s, r) => s + r * r, 0) / res.length),
    boxesUsed: boxesOf(second.used),
    vertices: second.used.length,
    rejected: second.rejected,
  };
}
