import { solveHomography, type Mat3 } from './homography';
import { qrCorners, type Point, type SlipLayout } from './layout';
import { decodeQr, type QrPayload } from './qrPayload';

export interface QrDetection { text: string; corners: Point[] }   // esquinas en píxeles de la foto, TL, TR, BR, BL del símbolo
export type MatchFailure = 'no_qr' | 'bad_payload' | 'one_qr' | 'multiple_slips';
export interface SlipMatch { ticketId: string; seat: number; slipToImage: Mat3 }

/** Pares mm → píxeles de las cuatro esquinas de un QR. */
function cornerPairs(layout: SlipLayout, d: QrDetection, corner: 'A' | 'B'): { from: Point; to: Point }[] {
  if (d.corners.length !== 4) throw new RangeError(`la detección trae ${d.corners.length} esquinas, no 4`);
  return qrCorners(layout, corner).map((from, i) => ({ from, to: d.corners[i] }));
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

  const pairs = [...cornerPairs(layout, a[0].d, 'A'), ...cornerPairs(layout, b[0].d, 'B')];
  return { ok: true, slip: { ticketId, seat, slipToImage: solveHomography(pairs) } };
}
