import {
  LAYOUT_T1,
  PX_PER_MM,
  applyHomography,
  boxRects,
  boxesViewRect,
  matchSlip,
  type Mat3,
  type MatchFailure,
  type QrDetection,
  type Rect,
} from '@tiza/shared';
import { detectQrs } from './detectQr';
import type { PixelBuffer } from './pixelBuffer';
import { photoScaleAt, warpRegion } from './warp';

/** Escala mínima de la foto sobre la vista de casilleros, en píxeles por mm. */
const MIN_SCALE_PX_PER_MM = 5;

/**
 * `boxes`: cada casillero reducido `cropInset` mm por lado, a PX_PER_MM. `boxesView`: la vista de casilleros a PX_PER_MM.
 * `residualPx`: el de `matchSlip`. `scalePxPerMm`: `photoScaleAt` sobre la vista de casilleros.
 * `slipToImage`: la matriz de `matchSlip`, mm de la tira → píxeles de la foto (la usa `measureBoxEdges`).
 */
export interface RectifiedSlip {
  ticketId: string;
  seat: number;
  boxes: PixelBuffer[];
  boxesView: PixelBuffer;
  residualPx: number;
  scalePxPerMm: number;
  slipToImage: Mat3;
}
export type RectifyFailure = MatchFailure | 'too_small' | 'out_of_frame';
export type RectifyResult = { ok: true; slip: RectifiedSlip } | { ok: false; reason: RectifyFailure };

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/**
 * Endereza la tira a partir de los QR ya detectados. No toca el navegador.
 * Orden de las comprobaciones: falla de `matchSlip`, después `out_of_frame` (una esquina de la vista
 * de casilleros cae fuera de la foto: un casillero cortado saldría en blanco), después `too_small`.
 */
export function rectifyFromDetections(photo: PixelBuffer, detections: QrDetection[], boxCount: number): RectifyResult {
  const match = matchSlip(LAYOUT_T1, detections);
  if (!match.ok) return match;
  const { ticketId, seat, slipToImage, residualPx } = match.slip;

  const view = boxesViewRect(LAYOUT_T1, boxCount);
  const viewCorners = [
    { x: view.x, y: view.y },
    { x: view.x + view.w, y: view.y },
    { x: view.x + view.w, y: view.y + view.h },
    { x: view.x, y: view.y + view.h },
  ].map((p) => applyHomography(slipToImage, p));
  const inFrame = viewCorners.every(({ x, y }) => x >= 0 && x <= photo.width && y >= 0 && y <= photo.height);
  if (!inFrame) return { ok: false, reason: 'out_of_frame' };

  const scalePxPerMm = photoScaleAt(slipToImage, view);
  if (scalePxPerMm < MIN_SCALE_PX_PER_MM) return { ok: false, reason: 'too_small' };

  const boxes = boxRects(LAYOUT_T1, boxCount).map((b) =>
    warpRegion(photo, slipToImage, inset(b, LAYOUT_T1.cropInset), PX_PER_MM));
  const boxesView = warpRegion(photo, slipToImage, view, PX_PER_MM);
  return { ok: true, slip: { ticketId, seat, boxes, boxesView, residualPx, scalePxPerMm, slipToImage } };
}

/** `detectQrs` + `rectifyFromDetections`. Solo navegador. */
export async function rectifySlip(photo: PixelBuffer, boxCount: number): Promise<RectifyResult> {
  return rectifyFromDetections(photo, await detectQrs(photo), boxCount);
}
