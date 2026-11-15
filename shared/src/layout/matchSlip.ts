import { applyHomography, solveHomography, type Mat3 } from './homography';
import { qrCorners, type Point, type SlipLayout } from './layout';
import { decodeQr, type QrPayload } from './qrPayload';

export interface QrDetection { text: string; corners: Point[] }   // esquinas en píxeles de la foto, TL, TR, BR, BL del símbolo
export type MatchFailure = 'no_qr' | 'bad_payload' | 'one_qr' | 'multiple_slips' | 'bad_geometry';
/** `residualPx`: mayor distancia, en píxeles de la foto, entre una esquina detectada y su esquina del diseño proyectada. */
export interface SlipMatch { ticketId: string; seat: number; slipToImage: Mat3; residualPx: number }

type Pair = { from: Point; to: Point };

/** Pares mm → píxeles de las cuatro esquinas de un QR; null si no son 4 esquinas finitas. */
function cornerPairs(layout: SlipLayout, d: QrDetection, corner: 'A' | 'B'): Pair[] | null {
  if (d.corners.length !== 4) return null;
  if (!d.corners.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  return qrCorners(layout, corner).map((from, i) => ({ from, to: d.corners[i] }));
}

function solve(pairs: Pair[]): Mat3 | null {
  try {
    return solveHomography(pairs);
  } catch {
    return null;
  }
}

export function matchSlip(layout: SlipLayout, detections: QrDetection[]):
  { ok: true; slip: SlipMatch } | { ok: false; reason: MatchFailure } {
  if (detections.length === 0) return { ok: false, reason: 'no_qr' };
  // Las cargas inválidas (QR ajenos) se ignoran.
  const read: { p: QrPayload; d: QrDetection }[] = [];
  for (const d of detections) {
    const p = decodeQr(d.text);
    if (p) read.push({ p, d });
  }
  if (read.length === 0) return { ok: false, reason: 'bad_payload' };

  // Un solo grupo (ticketId, seat); si no, hay más de una tira.
  const { ticketId, seat } = read[0].p;
  if (read.some(({ p }) => p.ticketId !== ticketId || p.seat !== seat)) return { ok: false, reason: 'multiple_slips' };

  const a = read.filter(({ p }) => p.corner === 'A');
  const b = read.filter(({ p }) => p.corner === 'B');
  if (a.length === 0 || b.length === 0) return { ok: false, reason: 'one_qr' };
  // Una esquina repetida son dos copias de la misma tira: no se elige una.
  if (a.length > 1 || b.length > 1) return { ok: false, reason: 'multiple_slips' };

  // Los datos de la detección nunca hacen lanzar: se rechazan.
  const pairsA = cornerPairs(layout, a[0].d, 'A');
  const pairsB = cornerPairs(layout, b[0].d, 'B');
  if (!pairsA || !pairsB) return { ok: false, reason: 'bad_geometry' };
  const pairs = [...pairsA, ...pairsB];
  const slipToImage = solve(pairs);
  if (!slipToImage) return { ok: false, reason: 'bad_geometry' };

  let residualPx = 0;
  for (const { from, to } of pairs) {
    const p = applyHomography(slipToImage, from);
    residualPx = Math.max(residualPx, Math.hypot(p.x - to.x, p.y - to.y));
  }
  return { ok: true, slip: { ticketId, seat, slipToImage, residualPx } };
}
