import { LAYOUT_T1, PX_PER_MM, boxRects, type Mat3, type Rect } from '@tiza/shared';
import type { BoxEdgeOffsets, BoxEdges } from './boxEdges';
import type { PixelBuffer } from './pixelBuffer';
import { warpRegion } from './warp';

/**
 * How much the measured box's width or height may differ, in mm, from LAYOUT_T1's in order to crop it by its edges:
 * the printed boxes measure what the design says, so a larger difference is a badly measured edge.
 */
export const BOX_SIZE_TOL_MM = 0.6;

/**
 * How a box's crop came out: `'box'`, by its four measured edges (`perBoxCropRect`); `'slip'`, by the slip's fit, the
 * design's box shrunk by `cropInset` with the slip's matrix.
 */
export type BoxFit = 'box' | 'slip';

/** A value in mm rounded to 0.1 mm: one pixel at PX_PER_MM. */
function snap(mm: number): number {
  return Math.round(mm * PX_PER_MM) / PX_PER_MM;
}

function inset(r: Rect, mm: number): Rect {
  return { x: r.x + mm, y: r.y + mm, w: r.w - 2 * mm, h: r.h - 2 * mm };
}

/**
 * The crop of box `box` (slip mm, from LAYOUT_T1) by its measured edges (`offsets`, in the rectified slip with the
 * matrix it will be cropped with): the measured box, `x + left`, `w + right − left`, `y + top`,
 * `h + bottom − top`, shrunk `insetMm` per side, with each value rounded to 0.1 mm. null if any edge was left
 * unmeasured or if the measured width or height differ from the design by more than BOX_SIZE_TOL_MM.
 */
export function perBoxCropRect(box: Rect, offsets: BoxEdgeOffsets, insetMm: number): Rect | null {
  const { left, right, top, bottom } = offsets;
  if (left === null || right === null || top === null || bottom === null) return null;
  // |w' − w| and |h' − h|, without going through w' and h': 32 + 0.6 − 32 does not give exactly 0.6.
  if (Math.abs(right - left) > BOX_SIZE_TOL_MM || Math.abs(bottom - top) > BOX_SIZE_TOL_MM) return null;
  const measured: Rect = { x: box.x + left, y: box.y + top, w: box.w + right - left, h: box.h + bottom - top };
  const r = inset(measured, insetMm);
  return { x: snap(r.x), y: snap(r.y), w: snap(r.w), h: snap(r.h) };
}

/**
 * The crops of the `boxCount` boxes, at PX_PER_MM, with the matrix `slipToImage`: each by its edges measured with
 * that matrix (`edges`, from `measureBoxEdges`) if `perBoxCropRect` allows it (`'box'`), and otherwise the design's
 * box shrunk by `cropInset` (`'slip'`). Throws RangeError if `edges` does not have one box for each.
 */
export function cropBoxes(
  photo: PixelBuffer,
  slipToImage: Mat3,
  boxCount: number,
  edges: BoxEdges,
): { boxes: PixelBuffer[]; boxFit: BoxFit[] } {
  const rects = boxRects(LAYOUT_T1, boxCount);
  if (edges.boxes.length !== boxCount) {
    throw new RangeError(`cropBoxes: ${edges.boxes.length} measured boxes for ${boxCount}`);
  }
  const boxes: PixelBuffer[] = [];
  const boxFit: BoxFit[] = [];
  rects.forEach((b, k) => {
    const own = perBoxCropRect(b, edges.boxes[k], LAYOUT_T1.cropInset);
    boxes.push(warpRegion(photo, slipToImage, own ?? inset(b, LAYOUT_T1.cropInset), PX_PER_MM));
    boxFit.push(own ? 'box' : 'slip');
  });
  return { boxes, boxFit };
}
