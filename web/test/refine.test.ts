import { describe, expect, it } from 'vitest';
import { LAYOUT_T1, applyHomography, boxRects, boxesViewRect, matchSlip, type Mat3, type QrDetection } from '@tiza/shared';
import { cropBorderIntrusion, measureBoxEdges } from '../src/imaging/boxEdges';
import type { PixelBuffer } from '../src/imaging/pixelBuffer';
import { refineFromBoxEdges } from '../src/imaging/refine';
import { rectifyFromDetections, type RectifiedSlip } from '../src/imaging/rectifySlip';
import { photoScaleAt } from '../src/imaging/warp';
import { INK, PX, blankBuffer, drawBoxes, fillRect, tiltedDetections, type Side } from './slipPhoto';

// The synthetic slip of boxEdges.test.ts (boxes with the real printed stroke, 10 px per mm), with writing inside each
// box to compare the crops, and the matchSlip homography with QR A detected rotated, as in the E6 photos and in the
// review tests.

const EDGES = ['left', 'right', 'top', 'bottom'] as const;
/**
 * The slip, at 10 px per mm, with MARGIN_MM of background around it: with QR A rotated 6°, the view falls near the
 * edge.
 */
const MARGIN_MM = 10;
const TRUTH: Mat3 = [PX, 0, MARGIN_MM * PX, 0, PX, MARGIN_MM * PX, 0, 0, 1];

/**
 * Writing far from the edges: a short vertical stroke (it does not cross the span that measureBoxEdges averages) and
 * one horizontal in the middle of the height (outside the search for the top and bottom edges).
 */
function drawWriting(buf: PixelBuffer): void {
  for (const b of boxRects(LAYOUT_T1, 5)) {
    const x = b.x + MARGIN_MM;
    const y = b.y + MARGIN_MM;
    fillRect(buf, { x: x + 9, y: y + 7, w: 0.6, h: 8 }, INK);
    fillRect(buf, { x: x + 13, y: y + 10.7, w: 10, h: 0.6 }, INK);
    fillRect(buf, { x: x + 23, y: y + 8, w: 0.5, h: 6 }, INK);
  }
}

function slipPhoto(omit?: (box: number, side: Side) => boolean, skip: number[] = []): PixelBuffer {
  const photo = blankBuffer(LAYOUT_T1.slip.w + 2 * MARGIN_MM, LAYOUT_T1.slip.h + 2 * MARGIN_MM);
  drawBoxes(photo, MARGIN_MM, MARGIN_MM, skip, omit);
  drawWriting(photo);
  return photo;
}

function rectified(photo: PixelBuffer, detections: QrDetection[], refine: boolean): RectifiedSlip {
  const r = rectifyFromDetections(photo, detections, 5, { refine });
  if (!r.ok) throw new Error(`not straightened: ${r.reason}`);
  return r.slip;
}

function qrFit(detections: QrDetection[]) {
  const m = matchSlip(LAYOUT_T1, detections);
  if (!m.ok) throw new Error(`matchSlip: ${m.reason}`);
  return m.slip;
}

/**
 * Mean absolute difference, in levels from 0 to 255, between the crops of two straightened slips (RGB), over the common
 * part from the top-left corner. One crop per box measures what the measured box does (see perBoxCropRect): with the
 * refined homography, up to one pixel more or less than the design's.
 */
function meanAbsDiff(a: PixelBuffer[], b: PixelBuffer[]): number {
  let sum = 0;
  let n = 0;
  a.forEach((crop, k) => {
    const other = b[k];
    expect(Math.abs(crop.width - other.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(crop.height - other.height)).toBeLessThanOrEqual(1);
    for (let y = 0; y < Math.min(crop.height, other.height); y++) {
      for (let x = 0; x < Math.min(crop.width, other.width); x++) {
        const [o, p] = [(y * crop.width + x) * 4, (y * other.width + x) * 4];
        for (let c = 0; c < 3; c++) sum += Math.abs(crop.data[o + c] - other.data[p + c]);
        n += 3;
      }
    }
  });
  return sum / n;
}

const intruded = (crop: PixelBuffer) => EDGES.filter((side) => cropBorderIntrusion(crop)[side]);

/** The photo rotated 180°: pixel (i, j) becomes (width - 1 - i, height - 1 - j). */
function rotate180(photo: PixelBuffer): PixelBuffer {
  const n = photo.width * photo.height;
  const data = new Uint8ClampedArray(photo.data.length);
  for (let k = 0; k < n; k++) data.set(photo.data.subarray(4 * k, 4 * k + 4), 4 * (n - 1 - k));
  return { width: photo.width, height: photo.height, data };
}

describe('with QR A detected rotated', () => {
  const photo = slipPhoto();
  const truthCrops = rectified(photo, tiltedDetections(TRUTH, 0), false).boxes;

  it.each([-3, -6])('%d°: in raw the edges give about 3 mm or more and the crop of box 1 has an edge', (deg) => {
    const raw = rectified(photo, tiltedDetections(TRUTH, deg), false);
    expect(raw.refinement).toBeNull();
    const edges = measureBoxEdges(photo, raw.slipToImage, 5);
    expect(edges.maxMeasuredAbsMm!).toBeGreaterThan(2.5);
    // The right edge of box 1 (-3°) or the left of box 2 (-6°) enters from the right side of the crop.
    expect(intruded(raw.boxes[0])).toEqual(['right']);
    expect(meanAbsDiff(raw.boxes, truthCrops)).toBeGreaterThan(4);
  });

  it.each([3, -3, 6, -6])('%d°: refined, edges within ±0.3 mm, no edges in the crops and the crops of the truth', (deg) => {
    const detections = tiltedDetections(TRUTH, deg);
    const slip = rectified(photo, detections, true);
    expect(slip.refinement).toMatchObject({ refined: true, boxesUsed: [1, 2, 3, 4, 5], vertices: 20, rejected: 0 });
    if (!slip.refinement?.refined) throw new Error('not refined');
    expect(slip.slipToImage).toEqual(slip.refinement.slipToImage);
    expect(slip.slipToImage).not.toEqual(qrFit(detections).slipToImage);
    expect(slip.refinement.residualMm).toBeLessThan(0.3);

    const again = measureBoxEdges(photo, slip.slipToImage, 5);
    expect(again.missing).toBe(0);
    expect(again.maxAbsMm!).toBeLessThanOrEqual(0.3);
    slip.boxes.forEach((crop, k) => expect(intruded(crop), `box ${k + 1}`).toEqual([]));
    // Each box is cropped by its edges, and none goes to review.
    expect(slip.boxFit).toEqual(Array(5).fill('box'));
    expect(slip.cropFlags).toEqual(Array(5).fill(false));
    // About 10 times less than that of the QR crops (from 4.9 to 7.6 levels in these tests).
    const mad = meanAbsDiff(slip.boxes, truthCrops);
    expect(mad).toBeLessThan(1);
    expect(mad).toBeLessThan(meanAbsDiff(rectified(photo, detections, false).boxes, truthCrops) / 5);
  });

  it('refineFromBoxEdges gives the same homography as rectifyFromDetections with refine', () => {
    const detections = tiltedDetections(TRUTH, -3);
    const qr = qrFit(detections);
    const r = refineFromBoxEdges(photo, qr.slipToImage, 5, qr.correspondences);
    expect(r.refined && r.slipToImage).toEqual(rectified(photo, detections, true).slipToImage);
  });

  it('by default, rectifyFromDetections refines', () => {
    const detections = tiltedDetections(TRUTH, -3);
    const r = rectifyFromDetections(photo, detections, 5);
    expect(r.ok && r.slip.refinement?.refined).toBe(true);
    expect(r).toEqual(rectifyFromDetections(photo, detections, 5, { refine: true }));
  });

  it.each([-3, 6])('%d°, with the upside-down photo: it refines anyway and gives the same crops and the same view', (deg) => {
    // TRUTH followed by the 180° rotation of the photo.
    const truthUpsideDown: Mat3 = [-PX, 0, photo.width - MARGIN_MM * PX, 0, -PX, photo.height - MARGIN_MM * PX, 0, 0, 1];
    const upright = rectified(photo, tiltedDetections(TRUTH, deg), true);
    const upsideDown = rectified(rotate180(photo), tiltedDetections(truthUpsideDown, deg), true);
    expect(upsideDown.refinement).toMatchObject({ refined: true, vertices: 20 });
    expect(upsideDown.boxes).toEqual(upright.boxes);
    expect(upsideDown.boxesView).toEqual(upright.boxesView);
  });
});

describe('out_of_frame, too_small and the scale use the homography the crops come from', () => {
  const view = boxesViewRect(LAYOUT_T1, 5);
  /** The x in the photo, in pixels, of the left side of the boxes view: the smaller of its two corners. */
  const viewLeftPx = (h: Mat3) =>
    Math.min(applyHomography(h, { x: view.x, y: view.y }).x, applyHomography(h, { x: view.x, y: view.y + view.h }).x);
  /**
   * The slip with the left edge of the photo `leftMm` mm before that of the slip; negative, the photo cuts the slip.
   */
  function framed(leftMm: number) {
    const photo = blankBuffer(LAYOUT_T1.slip.w + leftMm + MARGIN_MM, LAYOUT_T1.slip.h + 2 * MARGIN_MM);
    drawBoxes(photo, leftMm, MARGIN_MM);
    const truth: Mat3 = [PX, 0, leftMm * PX, 0, PX, MARGIN_MM * PX, 0, 0, 1];
    return { photo, truth };
  }

  it('6°, the photo starts 1 mm before the slip: the QR one takes the view out of the photo, the refined one does not; it is straightened', () => {
    const { photo, truth } = framed(1);
    const detections = tiltedDetections(truth, 6);
    expect(viewLeftPx(qrFit(detections).slipToImage)).toBeLessThan(0);
    expect(rectifyFromDetections(photo, detections, 5, { refine: false })).toEqual({ ok: false, reason: 'out_of_frame' });
    const slip = rectified(photo, detections, true);
    expect(slip.refinement?.refined).toBe(true);
    expect(viewLeftPx(slip.slipToImage)).toBeGreaterThan(0);
  });

  it('-6°, the photo cuts 6.5 mm of the slip: the QR one leaves the view inside, the refined one does not; out_of_frame', () => {
    const { photo, truth } = framed(-6.5);
    const detections = tiltedDetections(truth, -6);
    const qr = qrFit(detections);
    expect(viewLeftPx(qr.slipToImage)).toBeGreaterThan(0);
    expect(rectifyFromDetections(photo, detections, 5, { refine: false }).ok).toBe(true);
    const refinement = refineFromBoxEdges(photo, qr.slipToImage, 5, qr.correspondences);
    if (!refinement.refined) throw new Error('not refined');
    expect(viewLeftPx(refinement.slipToImage)).toBeLessThan(0);
    expect(rectifyFromDetections(photo, detections, 5)).toEqual({ ok: false, reason: 'out_of_frame' });
  });

  it('the reported scale, the one too_small looks at, is that of the refined homography', () => {
    const detections = tiltedDetections(TRUTH, -6);
    const slip = rectified(slipPhoto(), detections, true);
    expect(slip.refinement?.refined).toBe(true);
    expect(slip.scalePxPerMm).toBe(photoScaleAt(slip.slipToImage, view));
    // The truth is 10 px per mm: the QR one gives about 9.64 and the refined one about 9.98.
    expect(slip.scalePxPerMm).not.toBeCloseTo(photoScaleAt(qrFit(detections).slipToImage, view), 1);
  });
});

describe('if there are not enough vertices, it does not refine and keeps the QR homography', () => {
  /**
   * The refinement is not done, with its reason, and the crops come from the matchSlip homography: by their edges the
   * boxes that `boxFit` says, and the rest, the same as those of `{ refine: false }`. All go to review.
   */
  function expectNotRefined(photo: PixelBuffer, reason: string, vertices: number, boxesUsed: number[], boxFit: string[]) {
    const detections = tiltedDetections(TRUTH, -3);
    const qr = qrFit(detections);
    const direct = refineFromBoxEdges(photo, qr.slipToImage, 5, qr.correspondences);
    expect(direct).toEqual({ refined: false, reason, pass: 1, vertices, boxesUsed });
    const slip = rectified(photo, detections, true);
    expect(slip.refinement).toEqual(direct);
    expect(slip.slipToImage).toEqual(qr.slipToImage);
    expect(slip.boxFit).toEqual(boxFit);
    const raw = rectified(photo, detections, false).boxes;
    slip.boxes.forEach((crop, k) => {
      if (boxFit[k] === 'slip') expect(crop, `box ${k + 1}`).toEqual(raw[k]);
      else expect(crop, `box ${k + 1}`).not.toEqual(raw[k]);
    });
    expect(slip.cropFlags).toEqual(Array(5).fill(true));
  }

  it('6 vertices (only the top one of boxes 1, 3 and 5, no bottom ones): fewer than 8', () => {
    const photo = slipPhoto((k, side) => side === 'bottom' || (side === 'top' && k % 2 === 1));
    // No box has its four edges.
    expectNotRefined(photo, 'too_few_vertices', 6, [1, 3, 5], Array(5).fill('slip'));
  });

  // The vertical edges are in all the boxes: with two gaps only, measureBoxEdges does not confirm the line.
  const horizontalOnly = (boxes: number[]) => (k: number, side: Side) => (side === 'top' || side === 'bottom') && !boxes.includes(k);
  // With the homography of QR A rotated -3°, boxes 1, 2 and 3 look 1.09, 0.85 and 0.63 mm wider: more than
  // BOX_SIZE_TOL_MM, they are not cropped by their edges. 4 and 5 (0.40 and 0.19 mm) are, if they have all four.

  it('no vertices in boxes 1 and 2 (top and bottom only in 3, 4 and 5)', () => {
    expectNotRefined(slipPhoto(horizontalOnly([2, 3, 4])), 'no_first_boxes', 12, [3, 4, 5], ['slip', 'slip', 'slip', 'box', 'box']);
  });

  it('no vertices in boxes 4 and 5 (top and bottom only in 1, 2 and 3)', () => {
    expectNotRefined(slipPhoto(horizontalOnly([0, 1, 2])), 'no_last_boxes', 12, [1, 2, 3], Array(5).fill('slip'));
  });

  it('8 vertices in 2 boxes (top and bottom only in 1 and 5): fewer than 3 boxes', () => {
    const photo = slipPhoto(horizontalOnly([0, 4]));
    expectNotRefined(photo, 'too_few_boxes', 8, [1, 5], ['slip', 'slip', 'slip', 'slip', 'box']);
  });
});

it('with the left one of box 1 and the top one of 3 without stroke, it refines with the 16 vertices that remain', () => {
  const photo = slipPhoto((k, side) => (k === 0 && side === 'left') || (k === 2 && side === 'top'));
  const detections = tiltedDetections(TRUTH, -3);
  const raw = measureBoxEdges(photo, qrFit(detections).slipToImage, 5);
  expect([raw.boxes[0].left, raw.boxes[2].top]).toEqual([null, null]);
  expect(raw.missing).toBe(2);

  const slip = rectified(photo, detections, true);
  expect(slip.refinement).toMatchObject({ refined: true, vertices: 16, rejected: 0, boxesUsed: [1, 2, 3, 4, 5] });
  const again = measureBoxEdges(photo, slip.slipToImage, 5);
  expect(again.missing).toBe(2);
  expect(again.maxMeasuredAbsMm!).toBeLessThanOrEqual(0.3);
  slip.boxes.forEach((crop, k) => expect(intruded(crop), `box ${k + 1}`).toEqual([]));
});

it('writing stuck to the left and top edges of box 3 shifts them 0.5 mm: it rejects those vertices', () => {
  const photo = slipPhoto();
  const b = boxRects(LAYOUT_T1, 5)[2];
  const [x, y] = [b.x + MARGIN_MM, b.y + MARGIN_MM];
  fillRect(photo, { x: x + 0.2, y: y + 2, w: 0.6, h: 18 }, INK);
  fillRect(photo, { x: x + 2, y: y + 0.2, w: 26, h: 0.6 }, INK);
  const truthEdges = measureBoxEdges(photo, TRUTH, 5);
  expect(truthEdges.boxes[2].left!).toBeCloseTo(0.5, 1);
  expect(truthEdges.boxes[2].top!).toBeCloseTo(0.5, 1);

  const slip = rectified(photo, tiltedDetections(TRUTH, -3), true);
  if (!slip.refinement?.refined) throw new Error('not refined');
  // The three vertices with a shifted edge: top left, top right and bottom left.
  expect([slip.refinement.vertices, slip.refinement.rejected]).toEqual([17, 3]);
  const again = measureBoxEdges(photo, slip.slipToImage, 5);
  again.boxes.forEach((box, k) => {
    for (const side of EDGES) {
      if (k === 2 && (side === 'left' || side === 'top')) continue; // the writing keeps shifting them
      expect(Math.abs(box[side]!), `box ${k + 1} ${side}`).toBeLessThanOrEqual(0.3);
    }
  });
  slip.boxes.forEach((crop, k) => expect(intruded(crop), `box ${k + 1}`).toEqual([]));
});
