import { applyHomography, solveHomography, type Mat3 } from './homography';
import { qrCorners, type Point, type SlipLayout } from './layout';
import { decodeQr, type QrPayload } from './qrPayload';

export interface QrDetection { text: string; corners: Point[] }   // corners in pixels of the photo, TL, TR, BR, BL of the symbol
export type MatchFailure = 'no_qr' | 'bad_payload' | 'one_qr' | 'multiple_slips' | 'bad_geometry';
/** One pair of the fit: a point of the slip in mm and where it is in the photo, in pixels. */
export type Correspondence = { from: Point; to: Point };
/**
 * `residualPx`: largest distance, in pixels of the photo, between a detected corner and its projected layout corner.
 * `correspondences`: the 8 pairs that were fitted, the 4 corners of A and then those of B (TL, TR, BR, BL); the
 * refinement with the printed edges uses them again.
 */
export interface SlipMatch { ticketId: string; seat: number; slipToImage: Mat3; residualPx: number; correspondences: Correspondence[] }

/** Coarse cap on `residualPx / scale`, in mm of the slip: equal to `cropInset`; above it, the crop overlaps the printed edge. */
export const MAX_RESIDUAL_MM = 1.5;

function isFinitePoint(p: unknown): boolean {
  return typeof p === 'object' && p !== null && Number.isFinite((p as Point).x) && Number.isFinite((p as Point).y);
}

/** mm → pixel pairs of the four corners of a QR; null if they are not 4 finite corners. */
function cornerPairs(layout: SlipLayout, d: QrDetection, corner: 'A' | 'B'): Correspondence[] | null {
  const corners: unknown = d.corners;
  if (!Array.isArray(corners) || corners.length !== 4) return null;
  // By index and not with `every`, which skips the holes of a sparse array.
  for (let i = 0; i < 4; i++) if (!isFinitePoint(corners[i])) return null;
  return qrCorners(layout, corner).map((from, i) => ({ from, to: d.corners[i] }));
}

/** Sum of the 4 sides TL→TR→BR→BL→TL, in pixels. */
function perimeter(c: Point[]): number {
  let s = 0;
  for (let i = 0; i < 4; i++) s += Math.hypot(c[(i + 1) % 4].x - c[i].x, c[(i + 1) % 4].y - c[i].y);
  return s;
}

function solve(pairs: Correspondence[]): Mat3 | null {
  try {
    return solveHomography(pairs);
  } catch {
    return null;
  }
}

export function matchSlip(layout: SlipLayout, detections: QrDetection[]):
  { ok: true; slip: SlipMatch } | { ok: false; reason: MatchFailure } {
  if (detections.length === 0) return { ok: false, reason: 'no_qr' };
  // Invalid payloads (foreign QRs) are ignored.
  const read: { p: QrPayload; d: QrDetection }[] = [];
  for (const d of detections) {
    const p = decodeQr(d.text);
    if (p) read.push({ p, d });
  }
  if (read.length === 0) return { ok: false, reason: 'bad_payload' };

  // A single group (ticketId, seat); otherwise there is more than one slip.
  const { ticketId, seat } = read[0].p;
  if (read.some(({ p }) => p.ticketId !== ticketId || p.seat !== seat)) return { ok: false, reason: 'multiple_slips' };

  const a = read.filter(({ p }) => p.corner === 'A');
  const b = read.filter(({ p }) => p.corner === 'B');
  if (a.length === 0 || b.length === 0) return { ok: false, reason: 'one_qr' };
  // A repeated corner means two copies of the same slip: neither is chosen.
  if (a.length > 1 || b.length > 1) return { ok: false, reason: 'multiple_slips' };

  // The detection data never makes it throw: it is rejected.
  const pairsA = cornerPairs(layout, a[0].d, 'A');
  const pairsB = cornerPairs(layout, b[0].d, 'B');
  if (!pairsA || !pairsB) return { ok: false, reason: 'bad_geometry' };
  // Scale of the photo, in pixels per mm, measured with the 8 detected sides.
  const scale = (perimeter(a[0].d.corners) + perimeter(b[0].d.corners)) / (8 * layout.qrSize);
  if (!(Number.isFinite(scale) && scale > 0)) return { ok: false, reason: 'bad_geometry' };
  const pairs = [...pairsA, ...pairsB];
  const slipToImage = solve(pairs);
  if (!slipToImage) return { ok: false, reason: 'bad_geometry' };

  let residualPx = 0;
  for (const { from, to } of pairs) {
    const p = applyHomography(slipToImage, from);
    residualPx = Math.max(residualPx, Math.hypot(p.x - to.x, p.y - to.y));
  }
  // Coarse cap: corners in another order or collapsed, not noise.
  if (!Number.isFinite(residualPx) || residualPx / scale > MAX_RESIDUAL_MM) return { ok: false, reason: 'bad_geometry' };
  return { ok: true, slip: { ticketId, seat, slipToImage, residualPx, correspondences: pairs } };
}
