import { applyHomography, solveHomography, type Mat3 } from './homography';
import { qrCorners, type Point, type SlipLayout } from './layout';
import { decodeQr, type QrPayload } from './qrPayload';

export interface QrDetection { text: string; corners: Point[] }   // esquinas en píxeles de la foto, TL, TR, BR, BL del símbolo
export type MatchFailure = 'no_qr' | 'bad_payload' | 'one_qr' | 'multiple_slips' | 'bad_geometry';
/** Un par del ajuste: un punto de la tira en mm y dónde está en la foto, en píxeles. */
export type Correspondence = { from: Point; to: Point };
/**
 * `residualPx`: mayor distancia, en píxeles de la foto, entre una esquina detectada y su esquina del diseño proyectada.
 * `correspondences`: los 8 pares que se ajustaron, las 4 esquinas de A y después las de B (TL, TR, BR, BL); el refinado
 * con los bordes impresos los vuelve a usar.
 */
export interface SlipMatch { ticketId: string; seat: number; slipToImage: Mat3; residualPx: number; correspondences: Correspondence[] }

/** Tope grueso de `residualPx / escala`, en mm de la tira: igual a `cropInset`; con más, el recorte pisa el borde impreso. */
export const MAX_RESIDUAL_MM = 1.5;

function isFinitePoint(p: unknown): boolean {
  return typeof p === 'object' && p !== null && Number.isFinite((p as Point).x) && Number.isFinite((p as Point).y);
}

/** Pares mm → píxeles de las cuatro esquinas de un QR; null si no son 4 esquinas finitas. */
function cornerPairs(layout: SlipLayout, d: QrDetection, corner: 'A' | 'B'): Correspondence[] | null {
  const corners: unknown = d.corners;
  if (!Array.isArray(corners) || corners.length !== 4) return null;
  // Por índice y no con `every`, que saltea los huecos de un arreglo disperso.
  for (let i = 0; i < 4; i++) if (!isFinitePoint(corners[i])) return null;
  return qrCorners(layout, corner).map((from, i) => ({ from, to: d.corners[i] }));
}

/** Suma de los 4 lados TL→TR→BR→BL→TL, en píxeles. */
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
  // Escala de la foto, en píxeles por mm, medida con los 8 lados detectados.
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
  // Tope grueso: esquinas en otro orden o colapsadas, no ruido.
  if (!Number.isFinite(residualPx) || residualPx / scale > MAX_RESIDUAL_MM) return { ok: false, reason: 'bad_geometry' };
  return { ok: true, slip: { ticketId, seat, slipToImage, residualPx, correspondences: pairs } };
}
