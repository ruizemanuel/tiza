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
import { cropBorderIntrusion, measureBoxEdges } from './boxEdges';
import { cropBoxes, type BoxFit } from './boxFit';
import { detectQrs } from './detectQr';
import { composeMontage } from './montage';
import type { PixelBuffer } from './pixelBuffer';
import { refineFromBoxEdges, type Refinement } from './refine';
import { photoScaleAt, warpRegion } from './warp';

/** Escala mínima de la foto sobre la vista de casilleros, en píxeles por mm. */
const MIN_SCALE_PX_PER_MM = 5;

/**
 * `boxes`: el recorte de cada casillero, `cropInset` mm por lado hacia adentro de su borde, a PX_PER_MM; `boxFit` dice
 * de dónde salió (ver `cropBoxes`). `boxesView`: la vista de casilleros a PX_PER_MM, en orden 1..n.
 * `boxesViewReversed`: el montaje sin rótulos de `boxes` en orden n..1 (`composeMontage`).
 * `residualPx`: el de `matchSlip`. `scalePxPerMm`: `photoScaleAt` de `slipToImage` sobre la vista de casilleros.
 * `slipToImage`: mm de la tira → píxeles de la foto, la matriz de la que salen los recortes y la vista (la usa
 * `measureBoxEdges`): la refinada si `refinement.refined`; si no, la de `matchSlip`.
 * `refinement`: lo que dio `refineFromBoxEdges`; null con `{ refine: false }`.
 * `cropFlags`: por casillero, true si su recorte va a revisión: la tira no se refinó, o el recorte tiene un borde
 * impreso adentro en algún lado (`cropBorderIntrusion`).
 */
export interface RectifiedSlip {
  ticketId: string;
  seat: number;
  boxes: PixelBuffer[];
  boxesView: PixelBuffer;
  boxesViewReversed: PixelBuffer;
  residualPx: number;
  scalePxPerMm: number;
  slipToImage: Mat3;
  refinement: Refinement | null;
  boxFit: BoxFit[];
  cropFlags: boolean[];
}
export type RectifyFailure = MatchFailure | 'too_small' | 'out_of_frame';
export type RectifyResult = { ok: true; slip: RectifiedSlip } | { ok: false; reason: RectifyFailure };
/**
 * `refine`: refinar la homografía de los QR con los bordes impresos de los casilleros. Por defecto, sí: es lo que
 * decidió el dueño el 20 nov (spec §6.2, §6.3). `{ refine: false }` deja la de los QR, como la versión `raw` del modo
 * lote de /lab/slip.
 */
export interface RectifyOptions { refine?: boolean }

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/** Lanza RangeError si `boxCount` no es un entero de 1 a `maxBoxes`. */
function checkBoxCount(boxCount: number): void {
  if (!Number.isInteger(boxCount) || boxCount < 1 || boxCount > LAYOUT_T1.maxBoxes) {
    throw new RangeError(`boxCount fuera de 1..${LAYOUT_T1.maxBoxes}: ${boxCount}`);
  }
}

/**
 * Endereza la tira a partir de los QR ya detectados. No toca el navegador. Lanza RangeError, antes de mirar los QR, si
 * `boxCount` no va de 1 a `maxBoxes`.
 * La matriz final es la homografía de los QR refinada con los bordes impresos (ver `refineFromBoxEdges`), o la de los
 * QR si no se pudo refinar o con `{ refine: false }`. De ella salen los recortes y la vista, y con ella se hacen las
 * comprobaciones, en este orden: falla de `matchSlip`, después `out_of_frame` (una esquina de la vista de casilleros
 * cae fuera de la foto: un casillero cortado saldría en blanco), después `too_small`.
 * Al refinar (aunque no se pueda), los bordes se miden una vez más con la matriz final y cada casillero se recorta por
 * sus bordes cuando se puede (`cropBoxes`). Con `{ refine: false }` no se miden: todos los recortes salen de la matriz
 * de los QR, como en la versión `raw` de /lab/slip, y todos van a revisión.
 */
export function rectifyFromDetections(
  photo: PixelBuffer,
  detections: QrDetection[],
  boxCount: number,
  { refine = true }: RectifyOptions = {},
): RectifyResult {
  checkBoxCount(boxCount);
  const match = matchSlip(LAYOUT_T1, detections);
  if (!match.ok) return match;
  const { ticketId, seat, residualPx, correspondences } = match.slip;
  const qrFit = match.slip.slipToImage;
  const refinement = refine ? refineFromBoxEdges(photo, qrFit, boxCount, correspondences) : null;
  const slipToImage = refinement?.refined ? refinement.slipToImage : qrFit;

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

  const { boxes, boxFit } = refinement
    ? cropBoxes(photo, slipToImage, boxCount, measureBoxEdges(photo, slipToImage, boxCount))
    : {
      boxes: boxRects(LAYOUT_T1, boxCount).map((b) => warpRegion(photo, slipToImage, inset(b, LAYOUT_T1.cropInset), PX_PER_MM)),
      boxFit: Array.from({ length: boxCount }, (): BoxFit => 'slip'),
    };
  const refined = refinement?.refined === true;
  const cropFlags = boxes.map((b) => {
    if (!refined) return true;
    const c = cropBorderIntrusion(b);
    return c.left || c.right || c.top || c.bottom;
  });
  const boxesView = warpRegion(photo, slipToImage, view, PX_PER_MM);
  const boxesViewReversed = composeMontage(boxes, boxes.map((_, k) => boxes.length - 1 - k));
  return {
    ok: true,
    slip: { ticketId, seat, boxes, boxesView, boxesViewReversed, residualPx, scalePxPerMm, slipToImage, refinement, boxFit, cropFlags },
  };
}

/** `detectQrs` + `rectifyFromDetections`, con las mismas opciones. Solo navegador. Valida `boxCount` antes de detectar. */
export async function rectifySlip(photo: PixelBuffer, boxCount: number, options: RectifyOptions = {}): Promise<RectifyResult> {
  checkBoxCount(boxCount);
  return rectifyFromDetections(photo, await detectQrs(photo), boxCount, options);
}
