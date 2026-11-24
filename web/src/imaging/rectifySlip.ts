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

/** Minimum scale of the photo over the boxes view, in pixels per mm. */
const MIN_SCALE_PX_PER_MM = 5;

/**
 * `boxes`: the crop of each box, `cropInset` mm per side inward from its edge, at PX_PER_MM; `boxFit` says where it
 * came from (see `cropBoxes`). `boxesView`: the boxes view at PX_PER_MM, in order 1..n.
 * `boxesViewReversed`: the label-less montage of `boxes` in order n..1 (`composeMontage`).
 * `residualPx`: `matchSlip`'s. `scalePxPerMm`: `photoScaleAt` of `slipToImage` over the boxes view.
 * `slipToImage`: slip mm → photo pixels, the matrix the crops and the view come from (`measureBoxEdges` uses it): the
 * refined one if `refinement.refined`; otherwise, `matchSlip`'s.
 * `refinement`: what `refineFromBoxEdges` gave; null with `{ refine: false }`.
 * `cropFlags`: per box, true if its crop goes to review: the slip was not refined, or the crop has a printed edge
 * inside on some side (`cropBorderIntrusion`).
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
 * `refine`: refine the QR homography with the boxes' printed edges. By default, yes: it is what the owner decided on
 * 20 Nov (spec §6.2, §6.3). `{ refine: false }` keeps the QR one, like the `raw` version of /lab/slip's batch mode.
 */
export interface RectifyOptions { refine?: boolean }

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/** Throws RangeError if `boxCount` is not an integer from 1 to `maxBoxes`. */
function checkBoxCount(boxCount: number): void {
  if (!Number.isInteger(boxCount) || boxCount < 1 || boxCount > LAYOUT_T1.maxBoxes) {
    throw new RangeError(`boxCount outside 1..${LAYOUT_T1.maxBoxes}: ${boxCount}`);
  }
}

/**
 * Rectifies the slip from the already detected QRs. It does not touch the browser. It throws RangeError, before
 * looking at the QRs, if `boxCount` is not from 1 to `maxBoxes`.
 * The final matrix is the QR homography refined with the printed edges (see `refineFromBoxEdges`), or the QRs' one if
 * it could not be refined or with `{ refine: false }`. The crops and the view come from it, and the checks are made
 * with it, in this order: `matchSlip` failure, then `out_of_frame` (a corner of the boxes view falls outside the
 * photo: a cut-off box would come out blank), then `too_small`.
 * When refining (even if it cannot be done), the edges are measured once more with the final matrix and each box is
 * cropped by its edges when possible (`cropBoxes`). With `{ refine: false }` they are not measured: all the crops come
 * from the QRs' matrix, as in the `raw` version of /lab/slip, and all go to review.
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

/** `detectQrs` + `rectifyFromDetections`, with the same options. Browser only. It validates `boxCount` before detecting. */
export async function rectifySlip(photo: PixelBuffer, boxCount: number, options: RectifyOptions = {}): Promise<RectifyResult> {
  checkBoxCount(boxCount);
  return rectifyFromDetections(photo, await detectQrs(photo), boxCount, options);
}
